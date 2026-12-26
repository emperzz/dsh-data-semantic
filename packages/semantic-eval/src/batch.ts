import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { publishText, snapshotIdentity, sqliteDiscoveryId, type ValidatedPrediction } from 'dsh-semantic-core';
import { completeCandidates, datasetInput, datasetKind, kaggleTotal, readDataset } from './dataset.ts';
import { isRecord, parseJson, readText, scoringQuestions, submission, type ScoringQuestion, type Submission } from './inputs.ts';
import { canonicalModel, strategyPrompt, type DshModelDescriptor } from './model-gateway.ts';
import { isStrategy, needsMaterial, usesSemantic, usesTextMaterials, type Strategy } from './strategies.ts';
import { validConcurrency } from './concurrency.ts';
import { temporaryMaterial } from './material.ts';
import { scoreRun, scorer, scorerFor, ScoreDirectoryChanged, writeJson, type ScoreResult } from './run.ts';
import { captureAnswer, scoreAnswer, type Answerer, type PublishedAnswer } from './single.ts';
import { candidateDatabases, fingerprintSnapshot, publishSharedSnapshot, readSharedSnapshot, snapshotVersion,
  validSnapshotVersion, type SnapshotFingerprint } from './snapshot.ts';

type Question = ScoringQuestion & { question: string };
type Image = { tag: string; id: string };
const batchFormat = 3;
type BatchInputs = {
  format_version: typeof batchFormat;
  snapshot_id: string;
  created_at: string;
  model: DshModelDescriptor;
  source: { dataset: string; databases: string; kind?: 'kaggledbqa'; digest?: string };
  snapshot: SnapshotFingerprint;
  questions: Question[];
  dataset_total: number;
  sampled?: true;
};
type RunPlan = BatchInputs & {
  kind?: never;
  image: Image;
  prompt: { version: string; text: string };
  scorer: typeof scorer;
  execution: { batch_id: string; id: string; original_run: string; source_digest: string; strategy: Strategy };
};
type Plan = RunPlan | (BatchInputs & { kind: 'batch'; execution?: never });
type SourceOptions = { dataset: string; dbRoot: string; ids?: number[] };
type CreateOptions = SourceOptions & { ids: number[];
  run: string; model: DshModelDescriptor; expectedSource?: BatchSource; beforePublish?: (plan: Plan) => void;
  sharedRunRoot: string; sampled?: true;
};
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
  const { questions, prompts, text, kind } = readDataset(dataset);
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
  const original = await candidateDatabases(options.dbRoot, selected.map(({ db_id }) => db_id), kind);
  return { dataset, kind, digest: datasetDigest(text), total: questions.length, selected, original };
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
      datasetDigest(datasetInput(binding.dataset).text) !== binding.digest ||
      binding.files.some(({ path, identity }) => snapshotIdentity(join(binding.dbRoot, path)) !== identity)) {
    throw new Error('题集或候选库已发生变化。请重新预检。');
  }
}

export async function verifySourceInventory(options: Pick<SourceOptions, 'dataset' | 'dbRoot'>, binding: BatchSource) {
  const current = await candidateDatabases(options.dbRoot, [], datasetKind(options.dataset));
  if (current.databases.length !== binding.files.length || current.databases.some(({ path }, index) => path !== binding.files[index]?.path)) {
    throw new Error('候选库清单已发生变化。请重新预检。');
  }
  verifyBatchSource(options, binding);
}

export async function createBatch(options: CreateOptions) {
  const source = await inspectSource(options);
  const { dataset, selected, original } = source;
  const expected = options.expectedSource;
  const model = canonicalModel(options.model);
  const run = resolve(options.run);
  const root = options.sharedRunRoot;
  const binding = sourceBinding(source);
  if (expected && JSON.stringify(binding) !== JSON.stringify({ ...expected, snapshotId: undefined })) {
    throw new Error('预检源数据已发生变化。');
  }
  const parent = dirname(run);
  if (parent !== join(root, 'batches') || realpathSync.native(parent) !== parent) {
    throw new Error('管理批次须位于评测运行目录的 batches 下。');
  }
  const { manifest } = await fingerprintSnapshot(original);
  if (expected?.snapshotId && snapshotVersion(manifest) !== expected.snapshotId) throw new Error('预检源数据已发生变化。');
  const snapshot = await publishSharedSnapshot(root, original, manifest, () => verifySourceInventory(options, binding));
  const plan: Plan = {
    format_version: batchFormat, snapshot_id: snapshot.id, created_at: new Date().toISOString(), model,
    source: { dataset, digest: source.digest, databases: original.db_root, ...(source.kind === 'kaggledbqa' && { kind: source.kind }) },
    questions: selected, snapshot: snapshot.manifest, dataset_total: source.total,
    ...(options.sampled && { sampled: true }), kind: 'batch',
  };
  const staging = mkdtempSync(join(parent, '.prepare-'));
  try {
    await verifySourceInventory(options, binding);
    snapshot.verifyStable();
    options.beforePublish?.(plan);
    writeJson(join(staging, 'batch.json'), plan);
    if (existsSync(run)) throw new Error('管理批次目录已存在。');
    renameSync(staging, run);
  } finally {
    rmSync(staging, { recursive: true, force: true });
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
  const { strategy } = plan.execution;
  if (!isStrategy(strategy)) return '策略无效。';
  const expected = strategyPrompt(strategy);
  if (plan.prompt.version !== expected.version || plan.prompt.text !== expected.text) return '无法核实策略 ' + strategy + ' 的答题指令。';
  if (JSON.stringify(plan.scorer) !== JSON.stringify(scorerFor(plan.source.kind === 'kaggledbqa'))) return '评分契约缺失或版本不受支持。';
}

export async function createExecution({ run, original, batchId, sourceDigest, model, image, files, beforePublish, strategy }: {
  run: string; original: string; batchId: string; sourceDigest: string; model: DshModelDescriptor; image: Image;
  files?: BatchFiles; beforePublish?: (plan: Plan) => void | Promise<void>; strategy: Strategy;
}) {
  if (!isStrategy(strategy)) throw new BatchExecutionError('runtime_mismatch', '策略无效。');
  original = realpathSync.native(original);
  const source = readPlan(original, files);
  if (source.kind !== 'batch' || basename(original) !== batchId || dirname(original) !== dirname(run) ||
      planDigest(source) !== sourceDigest || executionIssue(source)) {
    throw new BatchExecutionError('runtime_mismatch', '无法验证批次的冻结输入和运行契约。');
  }
  if (source.sampled && JSON.stringify(source.model) !== JSON.stringify(canonicalModel(model))) {
    throw new BatchExecutionError('round_model_mismatch', '执行模型与抽样轮次的模型配置不符。');
  }
  const { verifyStable } = await checkedSnapshot(original, source);
  const { kind: _kind, ...inputs } = source;
  const plan: RunPlan = {
    ...inputs, created_at: new Date().toISOString(), model: canonicalModel(model), image,
    prompt: strategyPrompt(strategy), scorer: scorerFor(source.source.kind === 'kaggledbqa'),
    execution: { batch_id: batchId, id: basename(run), original_run: original, source_digest: sourceDigest, strategy },
  };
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
  if (!isRecord(value) || value.format_version !== batchFormat || typeof value.created_at !== 'string' ||
      !isRecord(value.model) || !isRecord(value.source) || typeof value.source.dataset !== 'string' || !value.source.dataset ||
      typeof value.source.databases !== 'string' || !value.source.databases ||
      !Array.isArray(value.snapshot) || (value.source.kind !== undefined && value.source.kind !== 'kaggledbqa') || !Array.isArray(value.questions) ||
      !value.questions.length || !value.questions.every((q: unknown) => isRecord(q) && typeof q.question === 'string')) {
    throw new Error('批次计划无效或版本不受支持。');
  }
  if (!validSnapshotVersion(value.snapshot_id) ||
      !value.snapshot.every((row: unknown) => isRecord(row) && validDatabaseMapping(row) &&
        typeof row.sha256 === 'string' && validSnapshotVersion(row.sha256) &&
        typeof row.bytes === 'number' && Number.isSafeInteger(row.bytes) && row.bytes > 0) ||
      new Set(value.snapshot.map(({ path }) => path)).size !== value.snapshot.length) {
    throw new BatchExecutionError('snapshot_mismatch', '批次 SQLite 共享快照引用或指纹无效。');
  }
  if (value.kind === 'batch') {
    if (['execution', 'image', 'prompt', 'scorer'].some(key => key in value)) throw new Error('冻结题单格式无效。');
  } else {
    const execution = value.execution;
    if (value.kind !== undefined || !isRecord(value.image) || !isRecord(value.prompt) || !isRecord(value.scorer) ||
        !isRecord(execution) || execution.id !== basename(run) || typeof execution.batch_id !== 'string' ||
        typeof execution.original_run !== 'string' || basename(execution.original_run) !== execution.batch_id ||
        dirname(execution.original_run) !== dirname(resolve(run)) || !validSnapshotVersion(execution.source_digest) ||
        !isStrategy(execution.strategy)) {
      throw new Error('仅支持冻结批次及其独立策略执行。');
    }
  }
  const questions = scoringQuestions(value.questions);
  const kaggle = value.source.kind === 'kaggledbqa';
  if (!completeCandidates(value.snapshot.map(row => row.db_id), value.source.kind ?? 'bird-dev') ||
      questions.some(q => Boolean(q.origin) !== kaggle) ||
      (kaggle && (value.dataset_total !== kaggleTotal || questions.some(q => q.question_id >= kaggleTotal)))) {
    throw new Error('批次题源或候选库与数据集不符。');
  }
  if (typeof value.dataset_total !== 'number' || !Number.isSafeInteger(value.dataset_total) ||
      value.dataset_total < value.questions.length) throw new Error('批次题集规模无效。');
  return value as unknown as Plan;
}

function runPlan(run: string, files = batchFiles): RunPlan {
  const plan = readPlan(run, files);
  if (plan.kind === 'batch') throw new BatchExecutionError('runtime_mismatch', '请先选择策略执行，批次题单不可直接运行。');
  return plan;
}

export function batchRuntime(run: string, files = batchFiles) {
  const { model, image } = runPlan(run, files);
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
  // CLI callers infer the store from the canonical managed batch layout. The plan supplies only the content ID.
  const batches = dirname(run);
  if (basename(batches) !== 'batches') throw new Error('共享快照批次须位于原评测运行目录的 batches 下。');
  return join(dirname(batches), 'snapshots', plan.snapshot_id, 'databases');
}

export function matchesSnapshotMapping(directory: string, plan: Plan) {
  return plan.snapshot.every((row) => isRecord(row) && validDatabaseMapping(row) &&
    row.database_id === sqliteDiscoveryId({ kind: 'directory', path: directory }, row.path));
}

function checkFrozenSource(plan: RunPlan) {
  const original = readPlan(plan.execution.original_run);
  if (original.kind !== 'batch' || planDigest(original) !== plan.execution.source_digest ||
      JSON.stringify(original.questions) !== JSON.stringify(plan.questions) ||
      JSON.stringify(original.snapshot) !== JSON.stringify(plan.snapshot)) {
    throw new BatchExecutionError('runtime_mismatch', '独立执行的题单或快照绑定与所属批次不一致。');
  }
}

async function checkedSnapshot(run: string, plan: Plan) {
  if (plan.execution) checkFrozenSource(plan);
  try {
    const directory = batchSnapshotDirectory(realpathSync.native(run), plan);
    if (!matchesSnapshotMapping(directory, plan)) throw new Error('共享快照数据库映射与批次位置不符。');
    return await readSharedSnapshot(directory, plan.snapshot);
  } catch (error) {
    throw new BatchExecutionError('snapshot_mismatch', '批次 SQLite 快照内容或数据库映射与计划不符。', error);
  }
}

export async function verifyBatchSnapshot(run: string) {
  const plan = readPlan(run);
  await checkedSnapshot(run, plan);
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
  guardDirectory?: (path: string) => () => void;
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

// A partial restore of questions/<id> must not remove the publication boundary.
function predictionReceipt(directory: string, id: number) {
  return join(dirname(dirname(directory)), 'predictions', id + '.json');
}

function readAnswer(directory: string, id: number, files = batchFiles, verifyReceipt = true) {
  const answer = optionalJson<PublishedAnswer & { attempt: number; format_version: number; question_id: number }>(join(directory, 'answer.json'), files);
  if (!answer || verifyReceipt) {
    const receipt = optionalJson<Record<string, unknown>>(predictionReceipt(directory, id), files);
    if (receipt !== undefined) {
      if (!answer) throw new Error('缺少原预测，请恢复原 answer.json 后继续评分。');
      const original = 'digest' in receipt ? receipt.digest : datasetDigest(JSON.stringify(receipt));
      if (receipt.question_id !== id || receipt.attempt !== answer.attempt ||
          datasetDigest(JSON.stringify(answer)) !== original) throw new Error('预测与原记录不一致。');
    }
  }
  if (answer && (answer.format_version !== 1 || answer.question_id !== id ||
      (answer.scoring_submission !== null && !submission(answer.scoring_submission)))) {
    throw new Error(`批次题号 ${id} 的预测记录无效。`);
  }
  return answer;
}

// Save the recoverable payload before publishing answer.json. A crash between
// the two creates leaves the original bytes available for repair. After publish
// only a small receipt is needed, even if the first scorer never returns.
function publishAnswer(directory: string, prediction: NonNullable<ReturnType<typeof readAnswer>>) {
  const checkpoint = predictionReceipt(directory, prediction.question_id);
  writeJson(checkpoint, prediction);
  writeJson(join(directory, 'answer.json'), prediction);
  const receipt = { question_id: prediction.question_id, attempt: prediction.attempt,
    digest: datasetDigest(JSON.stringify(prediction)) };
  publishText(checkpoint, JSON.stringify(receipt) + '\n', 'replace');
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
  const answer = readAnswer(directory, question.question_id, files, !result);
  if (!answer && (result || attempts.some(({ start, end }) => start.kind === 'score' || end?.stage === 'score'))) {
    throw new Error('已进入评分的题目缺少原预测，请恢复原记录。');
  }
  if (!result && attempts.some(({ end }) => end?.status === 'scored')) {
    throw new Error('已发布的评分不可用，请恢复原评分。');
  }
  const last = attempts.findLast(({ end }) => end);
  const failed = last?.end && (last.end.status === 'model_error' || last.end.status === 'host_error');
  const state = result ? result.ex === null ? 'infrastructure_failure' as const : 'graded' as const :
    failed ? 'infrastructure_failure' as const : answer ? 'awaiting_score' as const : 'pending' as const;
  return { question, directory, next: (numbers.at(-1) ?? 0) + 1, result, answer, attempts, state };
}

// Compare the exact published work, including a pending prediction and failed
// attempts. The digest stays in the private job store.
export function workDigest({ answer, result, attempts }: ReturnType<typeof readItem>, staged?: ScoreResult) {
  return datasetDigest(JSON.stringify([answer, result, attempts, staged]));
}

export function recoverableScore(item: ReturnType<typeof readItem>, files = batchFiles) {
  const last = item.attempts.at(-1);
  if (!last || last.end || item.result) return;
  const staged = readScore(join(attemptDirectory(item.directory, last.number), 'score'), item.question.question_id, files);
  if (staged && !item.answer) throw new Error('暂存评分缺少原预测。');
  return staged;
}

export function readBatch(run: string, files = batchFiles) {
  const plan = runPlan(run, files);
  checkFrozenSource(plan);
  return { plan, items: plan.questions.map((question) => readItem(run, question, files)) };
}

export function publishedGrades(run: string, files = batchFiles) {
  return readPlan(run, files).questions.filter(({ question_id }) => {
    const result = readPublishedScore(run, question_id, files);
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

export function reconcilePublishedAttempts(run: string, files = batchFiles) {
  const lock = withWriterLock(run);
  try {
    const { items } = readBatch(run, files);
    if (items.some(({ result }) => result === undefined)) return undefined;
    for (const { directory, attempts } of items) {
      const attempt = attempts.at(-1);
      if (attempt && !attempt.end) {
        const path = attemptDirectory(directory, attempt.number);
        files.guardDirectory?.(path);
        closeAttempt(path, { status: 'scored', stage: 'score' });
      }
    }
    return { failures: items.some(({ result }) => result?.ex === null) };
  } finally {
    lock.close();
  }
}

export async function runBatch(run: string, answerer: Answerer,
  { limit = Infinity, concurrency = 1, score = scoreAnswer, ordinaryHome, beforeQuestion, afterQuestion, onGrade,
    checkpoints, files = batchFiles, gradedIds, prepareMaterial, canAnswer }: {
    canAnswer?: () => boolean;
    prepareMaterial?: (plan: RunPlan) => Promise<Parameters<typeof temporaryMaterial>[1]>;
    gradedIds?: ReadonlySet<number>;
    files?: BatchFiles;
    limit?: number; score?: typeof scoreAnswer; ordinaryHome?: string;
    concurrency?: number;
    afterQuestion?: (questionId: number) => void;
    beforeQuestion?: (questionId: number) => boolean;
    checkpoints?: Record<number, string>;
    onGrade?: (questionId: number) => void;
  } = {}) {
  if (!validConcurrency(concurrency)) throw new Error('并行题数超出允许范围。');
  if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error('处理上限须为正整数。');
  run = realpathSync.native(run);
  const plan = runPlan(run, files);
  if (executionIssue(plan)) {
    throw new BatchExecutionError('runtime_mismatch', '批次指令或评分版本与当前版本不符，请使用创建时的版本续跑。');
  }
  const lock = withWriterLock(run);
  const { strategy } = plan.execution;
  let materialError: unknown;
  let stagedMaterial: (ReturnType<typeof temporaryMaterial> & { users: number }) | undefined;
  async function questionMaterial() {
    if (!prepareMaterial) throw new BatchExecutionError('material_mismatch', '缺少答题资料来源。');
    const data = stagedMaterial && usesTextMaterials(strategy) ? stagedMaterial.material : await prepareMaterial(plan);
    try {
      if (Array.isArray(data) !== usesSemantic(strategy)) throw new Error('答题资料类型不符。');
      if (stagedMaterial?.material !== data) {
        // A newer catalog may be published while an earlier question still has its file mounted.
        if (stagedMaterial?.users === 0) stagedMaterial.close();
        stagedMaterial = { ...temporaryMaterial(run, data), users: 0 };
      }
      const binding = stagedMaterial.checked();
      return usesSemantic(strategy) ? { semantic: binding } : binding;
    } catch (error) {
      throw new BatchExecutionError('material_mismatch', '无法准备或核验临时答题资料。', error);
    }
  }
  let processed = 0;
  let failures = 0;
  const running = new Set<Promise<void>>();
  let fatal: { error: unknown } | undefined;
  try {
    const { grading, verifyStable: checkSnapshot } = await checkedSnapshot(run, plan);
    function verifyStable() {
      try { checkSnapshot(); }
      catch (error) {
        throw new BatchExecutionError('snapshot_mismatch', '执行期间 SQLite 快照已变化或不可用。', error);
      }
    }
    for (const question of plan.questions) {
      if (processed === limit) break;
      if (running.size >= concurrency) await Promise.race(running);
      if (fatal) break;
      const item = readItem(run, question, files);
      if (gradedIds?.has(question.question_id) && item.state !== 'graded') {
        throw new BatchExecutionError('runtime_mismatch', '原判分已记账，请恢复该题记录。');
      }
      const { directory, attempts, answer, result } = item;
      const pendingScore = recoverableScore(item, files);
      if (checkpoints && (checkpoints[question.question_id] === undefined
        ? !!(answer || result || attempts.length) : checkpoints[question.question_id] !== workDigest(item, pendingScore))) {
        throw new BatchExecutionError('runtime_mismatch', '题目记录与已确认计划不符。');
      }
      if (result && result.ex !== null) onGrade?.(question.question_id);
      const scoreDirectory = join(directory, 'score');
      const last = attempts.at(-1);
      if (result && (!last || last.end)) continue;
      // A failed earlier answer must not strand later saved predictions.
      if (!result && !answer && (materialError || canAnswer?.() === false)) continue;
      const verifyQuestion = files.guardDirectory?.(join(directory, 'attempts'));
      if (beforeQuestion && !beforeQuestion(question.question_id)) break;
      verifyQuestion?.();
      if (last && !last.end) {
        const path = attemptDirectory(directory, last.number);
        files.guardDirectory?.(path);
        const staged = join(path, 'score');
        const stagedResult = result ?? pendingScore;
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
        }
        if (result || recovered) {
          afterQuestion?.(question.question_id);
          continue;
        }
      }
      let material;
      if (!answer && needsMaterial(strategy)) {
        try { material = await questionMaterial(); }
        catch (error) { materialError = error; }
        if (fatal || materialError || canAnswer?.() === false) {
          afterQuestion?.(question.question_id);
          continue;
        }
      }
      verifyQuestion?.();
      verifyStable();
      // Reserve the attempt synchronously so a failed start stops this dispatch loop immediately.
      const started = startAttempt(item);
      processed++;
      const source = material && stagedMaterial;
      if (source) source.users++;
      const task = attempt(item, started, material).then(status => {
        if (status === 'failed') {
          failures++;
          // A failed SQL validation can be the first symptom of a missing shared snapshot.
          verifyStable();
        }
      }).finally(() => {
        if (source) {
          source.users--;
          if (source.users === 0 && source !== stagedMaterial) source.close();
        }
        afterQuestion?.(question.question_id);
      }).catch(error => { fatal ??= { error }; }).finally(() => running.delete(task));
      running.add(task);
    }

    function startAttempt({ directory, next, answer }: ReturnType<typeof readItem>) {
      const path = attemptDirectory(directory, next);
      mkdirSync(path);
      const verifyDirectory = files.guardDirectory?.(path);
      const stage: AttemptStart['kind'] = answer ? 'score' : 'answer';
      const start = performance.now();
      const elapsed = () => Math.round(performance.now() - start);
      const startPath = join(path, 'start.json');
      const started = { kind: stage, at: new Date().toISOString() };
      writeJson(startPath, started);
      const verifyAttempt = () => {
        verifyDirectory?.();
        if (JSON.stringify(files.json(startPath)) !== JSON.stringify(started)) {
          throw new BatchExecutionError('runtime_mismatch', '答题尝试来源已变化。');
        }
      };
      return { path, stage, elapsed, verifyAttempt };
    }

    async function attempt({ question, directory, answer, next }: ReturnType<typeof readItem>,
      started: ReturnType<typeof startAttempt>,
      material?: Awaited<ReturnType<typeof questionMaterial>>): Promise<'failed' | 'scored'> {
      const scoreDirectory = join(directory, 'score');
      const { path, verifyAttempt, elapsed } = started;
      let stage = started.stage;
      let verifyScore: (() => void) | undefined;
      let verifyReceipts: (() => void) | undefined;
      try {
        let prediction = answer;
        let validated: ValidatedPrediction | undefined;
        if (!prediction) {
          const receipts = dirname(predictionReceipt(directory, question.question_id));
          if (!existsSync(receipts)) mkdirSync(receipts);
          verifyReceipts = files.guardDirectory?.(receipts);
          const captured = await captureAnswer(question.question, grading, {
            dataset: plan.source.dataset, source: plan.source.databases, score: directory, batch: run,
            ...(ordinaryHome && { ordinary_home: resolve(ordinaryHome) }),
          }, answerer, plan.snapshot, plan.prompt.version, material,
          usesTextMaterials(strategy) ? (question.origin ? '' : question.evidence) : undefined, plan.source.kind === 'kaggledbqa',
          saved => { validated = saved; });
          verifyAttempt();
          verifyReceipts?.();
          if (!('scoring_submission' in captured)) {
            const { status, code, evidence } = captured;
            const text = 'text' in captured ? captured.text : undefined;
            closeAttempt(path, { status, stage, code, evidence, text, duration_ms: elapsed() });
            return 'failed';
          }
          verifyStable();
          prediction = { ...captured, attempt: next, format_version: 1, question_id: question.question_id };
          publishAnswer(directory, prediction);
        }
        stage = 'score';
        const staged = join(path, 'score');
        const original = JSON.stringify(prediction);
        const verifyPrediction = () => {
          verifyAttempt();
          verifyReceipts?.();
          if (JSON.stringify(readAnswer(directory, question.question_id, files)) !== original) {
            throw new BatchExecutionError('runtime_mismatch', '评分时原预测已变化。');
          }
        };
        await score(staged, grading, question, prediction.scoring_submission, () => {
          verifyScore = files.guardDirectory?.(staged);
          verifyPrediction();
          verifyStable();
        }, validated);
        verifyScore?.();
        verifyPrediction();
        const graded = readScore(staged, question.question_id, files);
        if (!graded) throw new Error('评分器没有发布结果。');
        if (plan.sampled && graded.ex === null) {
          closeAttempt(path, { status: 'host_error', stage, code: graded.status,
            message: 'message' in graded ? graded.message : undefined, duration_ms: elapsed() });
          return 'failed';
        }
        verifyStable();
        renameSync(staged, scoreDirectory);
        closeAttempt(path, { status: 'scored', stage, duration_ms: elapsed() });
        if (graded.ex === null) return 'failed';
      } catch (error) {
        verifyAttempt();
        verifyReceipts?.();
        if (error instanceof ScoreDirectoryChanged || error instanceof BatchExecutionError && error.code !== 'snapshot_mismatch') throw error;
        verifyScore?.();
        if (stage === 'score') readAnswer(directory, question.question_id, files);
        const code = error instanceof BatchExecutionError ? error.code : stage === 'score' ? 'score_failed' : 'answer_failed';
        closeAttempt(path, { status: 'host_error', stage, code,
          message: error instanceof Error ? error.message : String(error), duration_ms: elapsed() });
        if (error instanceof BatchExecutionError) throw error;
        return 'failed';
      }
      onGrade?.(question.question_id);
      return 'scored';
    }
  } finally {
    // Even a synchronous checkpoint failure must not release the writer under another attempt.
    await Promise.all(running);
    try { stagedMaterial?.close(); } finally { lock.close(); }
  }
  if (fatal) throw fatal.error;
  if (materialError) throw materialError;
  return { run, processed, failures };
}

export function isBatch(run: string): boolean {
  if (!existsSync(join(run, 'batch.json'))) return false;
  checkFrozenSource(runPlan(run));
  return true;
}

export function savedPredictionIds(run: string, files = batchFiles) {
  return runPlan(run, files).questions.flatMap(({ question_id }) =>
    readAnswer(itemDirectory(run, question_id), question_id, files) ? [question_id] : []);
}

export async function regradeBatch(from: string, directory: string,
  { questionIds, files = batchFiles }: { questionIds?: number[]; files?: BatchFiles } = {}) {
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
    questions.push({ question_id, db_id, SQL, evidence, difficulty, origin: question.origin });
    predictions[question_id] = answer.scoring_submission;
  }
  if (questionIds && (questions.length !== questionIds.length ||
      questions.some(({ question_id }, index) => question_id !== questionIds[index]))) {
    throw new Error('本次选定的预测记录缺失或与批次计划不符。');
  }
  if (!questions.length) throw new Error('批次中没有可离线重评的预测。');
  const { grading, verifyStable } = await checkedSnapshot(run, plan);
  return await scoreRun(directory, { ...grading, questions }, JSON.stringify(predictions, null, 2) + '\n', run, verifyStable);
}
