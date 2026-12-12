import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { publishText, snapshotIdentity, sqliteDiscoveryId } from 'dsh-semantic-core';
import { isRecord, parseDataset, parseJson, readText, scoringQuestions, submission, type ScoringQuestion, type Submission } from './bird.ts';
import { answerContract, canonicalModel, nativePrompt, nativePromptVersion, prompt, promptVersion, type DshModelDescriptor } from './model-gateway.ts';
import { descriptionBinding } from './descriptions.ts';
import { birdScorer, scoreRun, scorer, discoverDatabases, writeJson, type ScoreResult, type ScoringVersion } from './run.ts';
import { captureAnswer, scoreAnswer, type Answerer, type PublishedAnswer } from './single.ts';
import { birdDatabases, fingerprintSnapshot, publishSharedSnapshot, readSharedSnapshot, snapshotVersion, stageSnapshot,
  validSnapshotVersion, type SnapshotFingerprint } from './snapshot.ts';

type Question = ScoringQuestion & { question: string };
type Image = { tag: string; id: string };
type SnapshotLocation = { format_version: 1 } | { format_version: 2; snapshot_id: string };
type BatchInputs = SnapshotLocation & {
  created_at: string;
  model: DshModelDescriptor;
  source: { dataset: string; databases: string };
  snapshot: SnapshotFingerprint;
  questions: Question[];
  dataset_total?: number;
  sampled?: true;
};
type RunPlan = BatchInputs & {
  kind?: never;
  image: Image;
  prompt: { version: string; text: string };
  scorer: typeof scorer | typeof birdScorer;
  execution?: { batch_id: string; id: string; original_run: string; source_digest: string } &
    ({ strategy: 'A'; material_version: null } | { strategy: 'B'; material_version: string });
};
type Plan = RunPlan | (BatchInputs & { kind: 'batch'; execution?: never });
type SourceOptions = { dataset: string; dbRoot: string; ids?: number[] };
type CreateOptions = SourceOptions & { ids: number[];
  run: string; model: DshModelDescriptor; expectedSource?: BatchSource; beforePublish?: (plan: Plan) => void;
  sharedRunRoot?: string; sampled?: true;
} & ({ kind: 'batch'; sharedRunRoot: string } | { kind?: never; image: Image });
export type BatchSource = { dataset: string; digest: string; dbRoot: string; files: { path: string; identity: string }[];
  snapshotId?: string };
type AttemptStart = { kind: 'answer' | 'score'; at: string };
type AttemptEnd = {
  status: 'scored' | 'interrupted' | 'model_error' | 'host_error';
  stage: 'answer' | 'score';
  at: string;
  duration_ms?: number;
  code?: string;
  message?: string;
  text?: string;
  evidence?: Record<string, unknown>;
};
type Attempt = { number: number; start: AttemptStart; end?: AttemptEnd };

export function datasetDigest(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

async function inspectSource(options: SourceOptions) {
  const dataset = realpathSync.native(options.dataset);
  const text = readText(dataset);
  const { questions, prompts } = parseDataset(text);
  const byId = new Map(questions.map((question, index) => [question.question_id, { ...question, ...prompts[index] }]));
  const ids = options.ids ?? [...byId.keys()];
  if (!ids.length || new Set(ids).size !== ids.length || !ids.every((id) => Number.isSafeInteger(id) && id >= 0)) {
    throw new Error('题号清单须由互不重复的非负整数组成。');
  }
  const selected = ids.map((id) => {
    const question = byId.get(id);
    if (!question) throw new Error(`题集中没有有效的题号 ${id}。`);
    return question;
  });
  const original = await birdDatabases(options.dbRoot, selected.map(({ db_id }) => db_id));
  return { dataset, digest: datasetDigest(text), total: questions.length, selected, original };
}

function sourceBinding(source: Awaited<ReturnType<typeof inspectSource>>): BatchSource {
  const { dataset, digest, original } = source;
  return { dataset, digest, dbRoot: original.db_root, files: original.databases.map(({ path }) => ({
    path, identity: snapshotIdentity(join(original.db_root, path)),
  })) };
}

async function inspectBoundSource(options: SourceOptions) {
  const source = await inspectSource(options);
  const binding = sourceBinding(source);
  const { manifest } = await fingerprintSnapshot(source.original);
  await verifySourceInventory(options, binding);
  return { source: { ...binding, snapshotId: snapshotVersion(manifest) }, selected: source.selected };
}

export async function inspectBatchSource(options: SourceOptions & { ids: number[] }) {
  return (await inspectBoundSource(options)).source;
}

export async function inspectRoundSource(options: Omit<SourceOptions, 'ids'>) {
  const { source, selected } = await inspectBoundSource(options);
  return { source, questionIds: selected.map(({ question_id }) => question_id) };
}

export function verifyBatchSource(options: Pick<SourceOptions, 'dataset' | 'dbRoot'>, binding: BatchSource) {
  if (realpathSync.native(options.dataset) !== binding.dataset || realpathSync.native(options.dbRoot) !== binding.dbRoot ||
      datasetDigest(readText(binding.dataset)) !== binding.digest ||
      binding.files.some(({ path, identity }) => snapshotIdentity(join(binding.dbRoot, path)) !== identity)) {
    throw new Error('题集或候选库已发生变化。请重新预检。');
  }
}

export async function verifySourceInventory(options: Pick<SourceOptions, 'dataset' | 'dbRoot'>, binding: BatchSource) {
  const current = await birdDatabases(options.dbRoot, []);
  if (current.databases.some(({ path }, index) => path !== binding.files[index]?.path)) {
    throw new Error('候选库清单已发生变化。请重新预检。');
  }
  verifyBatchSource(options, binding);
}

export async function createBatch(options: CreateOptions) {
  const source = await inspectSource(options);
  const { dataset, selected, original } = source;
  const expected = options.expectedSource;
  const model = canonicalModel(options.model);
  if (!options.kind && (!options.image.tag || !/^sha256:[a-f0-9]{64}$/u.test(options.image.id))) {
    throw new Error('答题镜像标识无效。');
  }
  const run = resolve(options.run);
  const root = options.sharedRunRoot;
  const binding = root || expected ? sourceBinding(source) : undefined;
  if (expected && JSON.stringify(binding) !== JSON.stringify({ ...expected, snapshotId: undefined })) {
    throw new Error('预检源数据已发生变化。');
  }
  let location: SnapshotLocation = { format_version: 1 };
  let snapshot: Awaited<ReturnType<typeof fingerprintSnapshot>>;
  if (root && binding) {
    const parent = dirname(run);
    if (parent !== join(root, 'batches') || realpathSync.native(parent) !== parent) {
      throw new Error('管理批次须位于评测运行目录的 batches 下。');
    }
    const { manifest } = await fingerprintSnapshot(original);
    if (expected?.snapshotId && snapshotVersion(manifest) !== expected.snapshotId) throw new Error('预检源数据已发生变化。');
    const published = await publishSharedSnapshot(root, original, manifest, () => verifySourceInventory(options, binding));
    snapshot = published;
    location = { format_version: 2, snapshot_id: published.id };
  } else {
    mkdirSync(run, { mode: 0o700 });
    const grading = await stageSnapshot(original, join(realpathSync.native(run), 'snapshot'));
    snapshot = await fingerprintSnapshot(grading);
  }
  const { manifest, verifyStable } = snapshot;
  const inputs: BatchInputs = {
    ...location, created_at: new Date().toISOString(), model,
    source: { dataset, databases: original.db_root }, questions: selected, snapshot: manifest, dataset_total: source.total,
    ...(options.sampled && { sampled: true }),
  };
  const plan: Plan = options.kind === 'batch' ? { ...inputs, kind: 'batch' } : {
    ...inputs, image: { tag: options.image.tag, id: options.image.id },
    prompt: { version: promptVersion, text: prompt }, scorer,
  };
  const staging = root ? mkdtempSync(join(dirname(run), '.prepare-')) : run;
  try {
    if (!plan.kind) initializeQuestions(staging, selected);
    if (root && binding) await verifySourceInventory(options, binding);
    else if (binding) verifyBatchSource(options, binding);
    verifyStable();
    options.beforePublish?.(plan);
    writeJson(join(staging, 'batch.json'), plan);
    if (root) {
      if (existsSync(run)) throw new Error('管理批次目录已存在。');
      renameSync(staging, run);
    }
  } finally {
    if (root) rmSync(staging, { recursive: true, force: true });
  }
  return { run, questions: selected.length, candidate_databases: manifest.length };
}

function initializeQuestions(staging: string, questions: Question[]) {
  mkdirSync(join(staging, 'questions'));
  for (const { question_id } of questions) {
    const directory = itemDirectory(staging, question_id);
    mkdirSync(directory);
    mkdirSync(join(directory, 'attempts'));
  }
}

export function planDigest(plan: Plan) {
  return datasetDigest(JSON.stringify(plan));
}

export function executionIssue(plan: Plan) {
  if (!plan.source.dataset || !plan.source.databases) return '原题集或数据库来源记录缺失。';
  if (!plan.questions.every(q => q.question.trim() && plan.snapshot.some(row => row.db_id === q.db_id))) return '题干或目标库映射缺失。';
  try { canonicalModel(plan.model); } catch { return '无法核实 DSH 模型与调用设置。'; }
  if (plan.kind === 'batch') return;
  if (typeof plan.image.tag !== 'string' || !plan.image.tag || typeof plan.image.id !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(plan.image.id)) return '答题镜像身份缺失。';
  const contract = answerContract(plan.prompt.version);
  const native = plan.execution?.strategy === 'B';
  if (typeof plan.prompt.version !== 'string' || !plan.prompt.version || !contract || contract.prompt !== plan.prompt.text ||
      native !== (plan.prompt.version === nativePromptVersion)) return native ? '无法核实策略 B 的答题指令。' : '无法核实策略 A 的答题指令。';
  const expected = plan.scorer.version === birdScorer.version ? birdScorer : scorer;
  if (JSON.stringify(plan.scorer) !== JSON.stringify(expected)) return '评分契约缺失或版本不受支持。';
}

export async function createExecution({ run, original, batchId, sourceDigest, model, image, files, beforePublish, materialVersion }: {
  run: string; original: string; batchId: string; sourceDigest: string; model: DshModelDescriptor; image: Image;
  files?: BatchFiles; beforePublish?: (plan: Plan) => void | Promise<void>; materialVersion?: string;
}) {
  original = realpathSync.native(original);
  const source = readPlan(original, files);
  if (source.execution || planDigest(source) !== sourceDigest || executionIssue(source)) {
    throw new BatchExecutionError('runtime_mismatch', '无法验证原执行的冻结输入和运行契约。');
  }
  if (source.kind && source.sampled && JSON.stringify(source.model) !== JSON.stringify(canonicalModel(model))) {
    throw new BatchExecutionError('round_model_mismatch', '执行模型与抽样轮次的模型配置不符。');
  }
  const { verifyStable } = await checkedSnapshot(original, source);
  const native = materialVersion !== undefined;
  const { kind: _kind, ...inputs } = source;
  const plan: RunPlan = {
    ...inputs, created_at: new Date().toISOString(), model: canonicalModel(model), image,
    prompt: native ? { version: nativePromptVersion, text: nativePrompt } : { version: promptVersion, text: prompt }, scorer,
    execution: { batch_id: batchId, id: basename(run), original_run: original, source_digest: sourceDigest,
      ...(native ? { strategy: 'B', material_version: materialVersion } : { strategy: 'A', material_version: null }) },
  };
  checkedDescriptions(run, plan);
  if (executionIssue(plan)) throw new BatchExecutionError('runtime_mismatch', '新增执行的运行契约无效。');
  const staging = mkdtempSync(join(dirname(run), '.prepare-'));
  try {
    initializeQuestions(staging, plan.questions);
    writeJson(join(staging, 'batch.json'), plan);
    verifyStable();
    if (planDigest(readPlan(original, files)) !== sourceDigest || existsSync(run)) throw new Error('执行发布条件已变化。');
    await beforePublish?.(plan);
    verifyStable();
    if (planDigest(readPlan(original, files)) !== sourceDigest) throw new Error('执行发布条件已变化。');
    renameSync(staging, run);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export function readPlan(run: string, files = batchFiles): Plan {
  const value = files.json(join(run, 'batch.json'));
  if (!isRecord(value) || (value.format_version !== 1 && value.format_version !== 2) || typeof value.created_at !== 'string' ||
      [value.model, value.image, value.prompt, value.scorer].some(field => field !== undefined && !isRecord(field)) ||
      (value.source !== undefined && (!isRecord(value.source) || [value.source.dataset, value.source.databases]
        .some(field => field !== undefined && typeof field !== 'string'))) ||
      !Array.isArray(value.snapshot) || value.snapshot.length !== 11 || !Array.isArray(value.questions) ||
      !value.questions.length || !value.questions.every((q: unknown) => isRecord(q) && typeof q.question === 'string')) {
    throw new Error('批次计划无效或版本不受支持。');
  }
  if (value.format_version === 2 && (!validSnapshotVersion(value.snapshot_id) ||
      !value.snapshot.every((row: unknown) => isRecord(row) && validDatabaseMapping(row) &&
        typeof row.sha256 === 'string' && validSnapshotVersion(row.sha256) &&
        typeof row.bytes === 'number' && Number.isSafeInteger(row.bytes) && row.bytes > 0) ||
      new Set(value.snapshot.map(({ path }) => path)).size !== value.snapshot.length)) {
    throw new BatchExecutionError('snapshot_mismatch', '批次 SQLite 共享快照引用或指纹无效。');
  }
  // Older reports may lack runtime metadata. Reading them must not rewrite the plan or imply a valid contract.
  if (value.kind !== undefined) {
    if (value.kind !== 'batch' || value.format_version !== 2 || !value.model ||
        ['execution', 'image', 'prompt', 'scorer'].some(key => key in value)) throw new Error('冻结题单格式无效。');
  } else {
    for (const key of ['model', 'image', 'prompt', 'scorer']) value[key] ??= {};
  }
  value.source = { dataset: '', databases: '', ...value.source };
  const execution = value.execution;
  if (execution !== undefined && (!isRecord(execution) || execution.id !== basename(run) ||
      typeof execution.batch_id !== 'string' || typeof execution.original_run !== 'string' ||
      resolve(execution.original_run) !== execution.original_run || !validSnapshotVersion(execution.source_digest) ||
      !(execution.strategy === 'A' && execution.material_version === null ||
        execution.strategy === 'B' && validSnapshotVersion(execution.material_version)))) throw new Error('独立执行绑定无效。');
  scoringQuestions(value.questions);
  if (value.dataset_total !== undefined &&
      (typeof value.dataset_total !== 'number' || !Number.isSafeInteger(value.dataset_total) ||
        value.dataset_total < value.questions.length)) throw new Error('批次题集规模无效。');
  return value as unknown as Plan;
}

function runPlan(run: string, files = batchFiles): RunPlan {
  const plan = readPlan(run, files);
  if (plan.kind === 'batch') throw new BatchExecutionError('runtime_mismatch', '请先选择策略执行，批次题单不可直接运行。');
  return plan;
}

export function batchRuntime(run: string) {
  const { model, image } = runPlan(run);
  if (typeof image.id !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(image.id)) throw new Error('答题镜像标识无效。');
  return { model: canonicalModel(model), image };
}

export class BatchExecutionError extends Error {
  readonly code: 'writer_busy' | 'round_model_mismatch' | 'runtime_mismatch' | 'snapshot_mismatch' | 'material_mismatch';
  constructor(code: BatchExecutionError['code'], message: string, cause?: unknown) {
    super(message, { cause });
    this.code = code;
  }
}

function validDatabaseMapping(row: Record<string, unknown>) {
  return typeof row.db_id === 'string' && /^[^/\\:\0]+$/u.test(row.db_id) && row.db_id !== '.' && row.db_id !== '..' &&
    row.path === `${row.db_id}/${row.db_id}.sqlite` && typeof row.database_id === 'string';
}

export function batchSnapshotDirectory(run: string, plan: Plan) {
  // Discovery IDs include the canonical original directory, including for registered external batches.
  run = plan.execution?.original_run ?? run;
  if (plan.format_version === 1) return join(run, 'snapshot');
  // CLI callers infer the store from the canonical managed batch layout. The plan supplies only the content ID.
  const batches = dirname(run);
  if (basename(batches) !== 'batches') throw new Error('共享快照批次须位于原评测运行目录的 batches 下。');
  return join(dirname(batches), 'snapshots', plan.snapshot_id, 'databases');
}

export function matchesSnapshotMapping(directory: string, plan: Plan) {
  return plan.snapshot.every((row) => isRecord(row) && validDatabaseMapping(row) &&
    row.database_id === sqliteDiscoveryId({ kind: 'directory', path: directory }, row.path));
}

async function checkedSnapshot(run: string, plan: Plan) {
  if (plan.execution) {
    const original = readPlan(plan.execution.original_run);
    if (original.execution || planDigest(original) !== plan.execution.source_digest ||
        JSON.stringify(original.questions) !== JSON.stringify(plan.questions) ||
        JSON.stringify(original.snapshot) !== JSON.stringify(plan.snapshot)) {
      throw new BatchExecutionError('runtime_mismatch', '独立执行的题单或快照绑定与原批次不一致。');
    }
  }
  try {
    const directory = batchSnapshotDirectory(realpathSync.native(run), plan);
    if (plan.format_version === 2) {
      if (!matchesSnapshotMapping(directory, plan)) throw new Error('共享快照数据库映射与批次位置不符。');
      return await readSharedSnapshot(directory, plan.snapshot);
    }
    const grading = await discoverDatabases(directory);
    const { manifest, verifyStable } = await fingerprintSnapshot(grading);
    if (grading.discovery_warning || JSON.stringify(manifest) !== JSON.stringify(plan.snapshot)) throw new Error();
    return { grading, verifyStable };
  } catch (error) {
    throw new BatchExecutionError('snapshot_mismatch', '批次 SQLite 快照内容或数据库映射与计划不符。', error);
  }
}

export function checkedDescriptions(run: string, plan: Plan) {
  if (plan.execution?.strategy !== 'B') return;
  try {
    if (basename(dirname(run)) !== 'batches') throw new Error('B 执行目录无效。');
    return descriptionBinding(dirname(dirname(run)), plan.snapshot, plan.execution.material_version);
  } catch (error) {
    throw new BatchExecutionError('material_mismatch', '执行绑定的原生说明缺失或已损坏。', error);
  }
}

export async function verifyBatchSnapshot(run: string) {
  const plan = readPlan(run);
  await checkedSnapshot(run, plan);
  checkedDescriptions(run, plan);
}

function itemDirectory(run: string, id: number) {
  return join(run, 'questions', String(id));
}

function attemptDirectory(directory: string, number: number) {
  return join(directory, 'attempts', String(number));
}

export type BatchFiles = {
  json: (path: string) => unknown;
  attempts: (path: string) => string[];
};
const batchFiles: BatchFiles = { json: (path) => parseJson(readText(path)), attempts: readdirSync };

function optionalJson<T>(path: string, files: BatchFiles): T | undefined {
  try {
    return files.json(path) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function readScore(directory: string, id: number, files = batchFiles): ScoreResult | undefined {
  const results = optionalJson<ScoreResult[]>(join(directory, 'results.json'), files);
  if (results === undefined) return undefined;
  if (!Array.isArray(results) || results.length !== 1 || results[0]?.question_id !== id) throw new Error(`批次题号 ${id} 的评分记录无效。`);
  return results[0];
}

export function readPublishedScore(run: string, id: number, files = batchFiles) {
  return readScore(join(itemDirectory(run, id), 'score'), id, files);
}

function readAnswer(directory: string, id: number, files = batchFiles) {
  const answer = optionalJson<PublishedAnswer & { attempt: number; format_version: number; question_id: number }>(join(directory, 'answer.json'), files);
  if (answer && (answer.format_version !== 1 || answer.question_id !== id ||
      (answer.scoring_submission !== null && !submission(answer.scoring_submission)))) {
    throw new Error(`批次题号 ${id} 的预测记录无效。`);
  }
  return answer;
}

export function readItem(run: string, question: Question, files = batchFiles) {
  const directory = itemDirectory(run, question.question_id);
  const numbers = files.attempts(join(directory, 'attempts')).filter((name) => /^[1-9][0-9]*$/u.test(name)).map(Number).filter(Number.isSafeInteger).sort((a, b) => a - b);
  const attempts: Attempt[] = [];
  for (const number of numbers) {
    const path = attemptDirectory(directory, number);
    const start = optionalJson<AttemptStart>(join(path, 'start.json'), files);
    if (start) attempts.push({ number, start, end: optionalJson<AttemptEnd>(join(path, 'end.json'), files) });
  }
  const result = readPublishedScore(run, question.question_id, files);
  const answer = readAnswer(directory, question.question_id, files);
  const last = attempts.findLast(({ end }) => end);
  const failed = last?.end && (last.end.status === 'model_error' || last.end.status === 'host_error');
  const state = result ? result.ex === null ? 'infrastructure_failure' as const : 'graded' as const :
    failed ? 'infrastructure_failure' as const : answer ? 'awaiting_score' as const : 'pending' as const;
  return { question, directory, next: (numbers.at(-1) ?? 0) + 1, result, answer, attempts, state };
}

export function readBatch(run: string, files = batchFiles) {
  const plan = runPlan(run, files);
  return { plan, items: plan.questions.map((question) => readItem(run, question, files)) };
}

export function publishedGrades(run: string) {
  return readPlan(run).questions.filter(({ question_id }) => {
    const result = readPublishedScore(run, question_id);
    return result?.ex === 0 || result?.ex === 1;
  }).map(({ question_id }) => question_id);
}

function closeAttempt(directory: string, status: Omit<AttemptEnd, 'at'>) {
  writeJson(join(directory, 'end.json'), { at: new Date().toISOString(), ...status });
}

function withWriterLock(run: string) {
  const lock = new DatabaseSync(join(run, '.writer.sqlite'));
  try {
    lock.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    lock.close();
    if (isRecord(error) && (error.errcode === 5 || error.errcode === 6)) {
      throw new BatchExecutionError('writer_busy', '此批次正在执行。', error);
    }
    throw error;
  }
  return lock;
}

export function reconcilePublishedAttempts(run: string) {
  const lock = withWriterLock(run);
  try {
    const { items } = readBatch(run);
    if (items.some(({ result }) => result === undefined)) return undefined;
    for (const { directory, attempts } of items) {
      const attempt = attempts.at(-1);
      if (attempt && !attempt.end) closeAttempt(attemptDirectory(directory, attempt.number), { status: 'scored', stage: 'score' });
    }
    return { failures: items.some(({ result }) => result?.ex === null) };
  } finally {
    lock.close();
  }
}

export async function runBatch(run: string, answerer: Answerer,
  { limit = Infinity, score = scoreAnswer, ordinaryHome, beforeQuestion, onGrade }: {
    limit?: number; score?: typeof scoreAnswer; ordinaryHome?: string;
    beforeQuestion?: (questionId: number) => boolean;
    onGrade?: (questionId: number) => void;
  } = {}) {
  if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error('处理上限须为正整数。');
  run = realpathSync.native(run);
  const plan = runPlan(run);
  if (executionIssue(plan)) {
    throw new BatchExecutionError('runtime_mismatch', '批次指令或评分版本与当前版本不符，请使用创建时的版本续跑。');
  }
  const lock = withWriterLock(run);
  let processed = 0;
  let failures = 0;
  try {
    const { grading, verifyStable } = await checkedSnapshot(run, plan);
    for (const question of plan.questions) {
      if (processed === limit) break;
      const { directory, attempts, answer, result, next } = readItem(run, question);
      if (result && result.ex !== null) onGrade?.(question.question_id);
      const scoreDirectory = join(directory, 'score');
      const last = attempts.at(-1);
      if (result && (!last || last.end)) continue;
      if (beforeQuestion && !beforeQuestion(question.question_id)) break;
      if (last && !last.end) {
        const path = attemptDirectory(directory, last.number);
        const staged = join(path, 'score');
        const stagedResult = result ?? readScore(staged, question.question_id);
        const recovered = !plan.sampled || stagedResult?.ex !== null ? stagedResult : undefined;
        if (recovered && !result) {
          verifyStable();
          renameSync(staged, scoreDirectory);
        }
        const stage = last.start.kind === 'score' || answer?.attempt === last.number ? 'score' : 'answer';
        closeAttempt(path, recovered ? { status: 'scored', stage: 'score' } :
          { status: 'interrupted', stage, code: 'process_interrupted' });
        if (recovered && !result) {
          processed++;
          if (recovered.ex === null) failures++;
          else onGrade?.(question.question_id);
          continue;
        }
      }
      if (result) continue;
      const descriptions = answer ? undefined : checkedDescriptions(run, plan);
      processed++;
      const path = attemptDirectory(directory, next);
      mkdirSync(path);
      let stage: AttemptStart['kind'] = answer ? 'score' : 'answer';
      const start = performance.now();
      const elapsed = () => Math.round(performance.now() - start);
      writeJson(join(path, 'start.json'), { kind: stage, at: new Date().toISOString() });
      let published = false;
      try {
        verifyStable();
        let prediction = answer;
        if (!prediction) {
          const captured = await captureAnswer(question.question, grading, {
            dataset: plan.source.dataset, source: plan.source.databases, score: directory, batch: run,
            ...(ordinaryHome && { ordinary_home: resolve(ordinaryHome) }),
          }, answerer, plan.snapshot, plan.prompt.version, descriptions);
          if (!('scoring_submission' in captured)) {
            const { status, code, evidence } = captured;
            const text = 'text' in captured ? captured.text : undefined;
            closeAttempt(path, { status, stage, code, evidence, text, duration_ms: elapsed() });
            failures++;
            continue;
          }
          verifyStable();
          prediction = { ...captured, attempt: next, format_version: 1, question_id: question.question_id };
          writeJson(join(directory, 'answer.json'), prediction);
        }
        stage = 'score';
        const staged = join(path, 'score');
        await score(staged, grading, question, prediction.scoring_submission, verifyStable);
        const graded = readScore(staged, question.question_id);
        if (!graded) throw new Error('评分器没有发布结果。');
        if (plan.sampled && graded.ex === null) {
          closeAttempt(path, { status: 'host_error', stage, code: graded.status,
            message: 'message' in graded ? graded.message : undefined, duration_ms: elapsed() });
          failures++;
          continue;
        }
        verifyStable();
        renameSync(staged, scoreDirectory);
        published = graded.ex !== null;
        closeAttempt(path, { status: 'scored', stage, duration_ms: elapsed() });
        if (graded.ex === null) failures++;
      } catch (error) {
        closeAttempt(path, { status: 'host_error', stage, code: stage === 'score' ? 'score_failed' : 'answer_failed',
          message: error instanceof Error ? error.message : String(error), duration_ms: elapsed() });
        failures++;
      }
      if (published) onGrade?.(question.question_id);
    }
  } finally {
    lock.close();
  }
  return { run, processed, failures };
}

export function isBatch(run: string): boolean {
  return existsSync(join(run, 'batch.json'));
}

export function savedPredictionIds(run: string, files = batchFiles) {
  return runPlan(run, files).questions.flatMap(({ question_id }) =>
    readAnswer(itemDirectory(run, question_id), question_id, files) ? [question_id] : []);
}

export async function regradeBatch(from: string, directory: string,
  { questionIds, files = batchFiles, scoring }: { questionIds?: number[]; files?: BatchFiles; scoring?: ScoringVersion } = {}) {
  const run = realpathSync.native(from);
  const plan = runPlan(run, files);
  const fixed = questionIds && new Set(questionIds);
  const questions: ScoringQuestion[] = [];
  const predictions: Record<string, Submission | null> = {};
  for (const question of plan.questions) {
    if (fixed && !fixed.has(question.question_id)) continue;
    const answer = readAnswer(itemDirectory(run, question.question_id), question.question_id, files);
    if (!answer) continue;
    const { question_id, db_id, SQL, evidence, difficulty } = question;
    questions.push({ question_id, db_id, SQL, evidence, difficulty });
    predictions[question_id] = answer.scoring_submission;
  }
  if (questionIds && (questions.length !== questionIds.length ||
      questions.some(({ question_id }, index) => question_id !== questionIds[index]))) {
    throw new Error('本次选定的预测记录缺失或与批次计划不符。');
  }
  if (!questions.length) throw new Error('批次中没有可离线重评的预测。');
  const { grading, verifyStable } = await checkedSnapshot(run, plan);
  return await scoreRun(directory, { ...grading, questions }, JSON.stringify(predictions, null, 2) + '\n', run, verifyStable, scoring);
}

function canonicalEntry(path: string, directory: boolean) {
  const stat = lstatSync(path, { bigint: true });
  if ((directory ? !stat.isDirectory() : !stat.isFile()) || relative(path, realpathSync.native(path))) {
    throw new Error('修正目标已移动或不是规范路径。');
  }
  return stat;
}

function correctionSourceIdentity(run: string) {
  const { dev, ino } = canonicalEntry(run, true);
  return `${dev}:${ino}`;
}

function scoreFingerprint(path: string) {
  canonicalEntry(path, false);
  return createHash('sha256').update(readText(path)).digest('hex');
}

export function correctionBaseline(run: string, ids: number[]) {
  const sourceIdentity = correctionSourceIdentity(run);
  const scores = Object.fromEntries(ids.map((id) => [id, scoreFingerprint(join(itemDirectory(run, id), 'score', 'results.json'))]));
  return { sourceIdentity, scores };
}

export function publishRegradeCorrections(run: string, results: ScoreResult[],
  originalScores: ReturnType<typeof correctionBaseline>, jobId: string) {
  const checkRun = () => {
    if (correctionSourceIdentity(run) !== originalScores.sourceIdentity) throw new Error('待修正批次已替换。');
  };
  checkRun();
  const lockPath = join(run, '.writer.sqlite');
  if (existsSync(lockPath)) canonicalEntry(lockPath, false);
  const lock = withWriterLock(run);
  try {
    const updates = results.flatMap((result) => {
      if (result.scorer_version !== scorer.version || result.ex === null) return [];
      checkRun();
      const directory = join(itemDirectory(run, result.question_id), 'score');
      const path = join(directory, 'results.json');
      const archive = join(directory, 'results.bird.json');
      const currentFingerprint = scoreFingerprint(path);
      const current = readScore(directory, result.question_id);
      if (current?.correction_job_id === jobId) return [];
      if (!current || current.ex !== 0 || current.scorer_version === scorer.version ||
          currentFingerprint !== originalScores.scores[result.question_id] ||
          current.target_database_id !== result.target_database_id || current.selected_database_id !== result.selected_database_id) {
        throw new Error('重评结果与受理时的原版判分或数据库映射不符。');
      }
      if (existsSync(archive) && scoreFingerprint(archive) !== currentFingerprint) {
        throw new Error('原版判分副本与当前记录不符。');
      }
      return [{ path, archive, fingerprint: currentFingerprint, result: {
        ...result, bird_ex: current.bird_ex ?? current.ex, correction_job_id: jobId,
      } }];
    });
    for (const { path, archive, fingerprint, result } of updates) {
      checkRun();
      if (scoreFingerprint(path) !== fingerprint) throw new Error('原版判分在修正期间发生变化。');
      if (!existsSync(archive)) publishText(archive, readText(path), 'create');
      if (scoreFingerprint(archive) !== fingerprint) throw new Error('原版判分副本与当前记录不符。');
      publishText(path, JSON.stringify([result], null, 2) + '\n', 'replace');
    }
  } finally {
    lock.close();
  }
}
