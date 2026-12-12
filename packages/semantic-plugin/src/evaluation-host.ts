import { closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, type Stats } from 'node:fs';
import { dirname, isAbsolute, parse, relative, sep } from 'node:path';
import { scheduler } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { batchSnapshotDirectory, checkedDescriptions, datasetDigest, executionIssue, planDigest, matchesSnapshotMapping, readItem, readPlan, readPublishedScore, savedPredictionIds,
  type BatchFiles } from '../../semantic-eval/src/batch.ts';
import { isRecord, parseJson } from '../../semantic-eval/src/bird.ts';
import { answerContract, canonicalModel, nativePrompt, nativePromptVersion } from '../../semantic-eval/src/model-gateway.ts';
import { scorer } from '../../semantic-eval/src/run.ts';
import { compareReports, type ComparisonBasis, descriptionTrace, projectAttempts, projectEvidence, projectReport, publicStageLabels, reportReason,
  summarizeBatch } from '../../semantic-eval/src/report.ts';
import type { EvaluationAllocations, EvaluationOverview, EvaluationComparison, EvaluationExecutions, ExecutionConditions, EvaluationBatch, EvaluationBatches, EvaluationEvidence, EvaluationOptions, EvaluationQuestion, EvaluationReport,
  EvaluationResult, EvaluationResultRegrade, EvaluationResultReport, EvaluationResults } from './evaluation-api.ts';
import { readEvaluationConfig, type Dataset } from './evaluation-config.ts';
import { EvaluationError, executionPattern, managedBatchPattern, messages, uuidPattern, type Strategy, type BatchRecord, type ExecutionLink } from './evaluation-control.ts';
import type { EvaluationJobs } from './evaluation-jobs.ts';

const stamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u;
const discoveryId = /^[0-9a-f]{32}:[^/\\:\0]+\/[^/\\:\0]+\.sqlite$/u;
const unavailable = '批次缺失、尚未发布，或记录格式不受支持。';
const moved = '批次位置与原快照映射不匹配。';
const secretKey = /(?:authorization|credential|api[_-]?key|password|secret|access[_-]?token|private[_-]?paths?|upstream[_-]?response)/iu;

type Plan = ReturnType<typeof readPlan>;
type Item = ReturnType<typeof readItem>;
type FileIdentity = Pick<Stats, 'dev' | 'ino'>;
type BatchLocation = { path: string; managed?: BatchRecord; link?: ExecutionLink; identity?: FileIdentity };
type Entry = BatchLocation & { id: string; label: string; roundId?: string };
type ExecutionEntry = Entry & { parent: Entry; link: ExecutionLink };
type View = { kind: 'batches' } | { kind: 'results' } | { kind: 'executions'; id: string } | { kind: 'overview'; id: string } |
  { kind: 'compare'; id: string; left: string; right: string; basis: ComparisonBasis } |
  { kind: 'report'; id: string; executionId: string } | { kind: 'result'; id: string; strategy?: Strategy } |
  { kind: 'result-regrade'; id: string; strategy?: Strategy } |
  { kind: 'question'; id: string; executionId: string; questionId: number };
class LocationMismatch extends Error {}

function response(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

function query(request: Request): View | undefined {
  if (request.method !== 'GET') return undefined;
  const params = new URL(request.url).searchParams;
  const kind = params.get('view');
  if ((kind === 'batches' || kind === 'results') && params.size === 1) return { kind };
  if (kind === 'result' || kind === 'result-regrade') {
    const id = params.get('resultId');
    const strategy = params.get('strategy') ?? undefined;
    if (strategy !== undefined && strategy !== 'A' && strategy !== 'B') return;
    if (id && params.size === (strategy ? 3 : 2) && (uuidPattern.test(id) || executionPattern.test(id))) {
      return { kind, id, strategy };
    }
    return;
  }
  const id = params.get('batchId');
  if (!id || !managedBatchPattern.test(id)) return undefined;
  if ((kind === 'executions' || kind === 'overview') && params.size === 2) return { kind, id };
  const validExecution = (value: string | null): value is string => !!value && executionPattern.test(value);
  if (kind === 'compare' && params.size === 5) {
    const left = params.get('left'), right = params.get('right'), basis = params.get('basis');
    if (validExecution(left) && validExecution(right) && left !== right && (basis === 'current' || basis === 'bird')) {
      return { kind, id, left, right, basis };
    }
  }
  const executionId = params.get('executionId');
  if (!validExecution(executionId)) return;
  if (kind === 'report' && params.size === 3) return { kind, id, executionId };
  const questionId = params.get('questionId');
  if (kind === 'question' && params.size === 4 && questionId && /^(0|[1-9][0-9]*)$/u.test(questionId) &&
      Number.isSafeInteger(Number(questionId))) return { kind, id, executionId, questionId: Number(questionId) };
}

function pathType(path: string, directory: boolean) {
  const info = lstatSync(path);
  if (info.isSymbolicLink() || !(directory ? info.isDirectory() : info.isFile()) ||
      relative(path, realpathSync.native(path)) !== '') throw new Error('Invalid record location');
  return info;
}

function checkParents(path: string, boundary: string) {
  for (let parent = dirname(path); relative(parent, boundary) !== ''; parent = dirname(parent)) {
    pathType(parent, true);
  }
}

function sameFile(left: FileIdentity, right: FileIdentity) {
  return left.dev === right.dev && left.ino === right.ino;
}

function readJson(path: string, boundary: string, onRead?: (file: Stats) => void) {
  checkParents(path, boundary);
  const before = pathType(path, false);
  const fd = openSync(path, 'r');
  try {
    const file = fstatSync(fd);
    if (!sameFile(before, file) || !sameFile(before, pathType(path, false))) throw new Error('Record replaced');
    const value = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(fd)));
    onRead?.(file);
    return value;
  } finally {
    closeSync(fd);
  }
}

function checkBatchRoot(entry: BatchLocation) {
  const root = entry.path;
  checkParents(root, parse(root).root);
  const identity = pathType(root, true);
  if (entry.identity && !sameFile(identity, entry.identity)) throw new Error('Batch replaced');
  entry.identity ??= identity;
}

export function registeredFiles(entry: BatchLocation, onRead?: (file: Stats) => void): BatchFiles {
  const root = entry.path;
  const check = (path: string) => {
    const inside = relative(root, path);
    if (!inside || inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)) throw new Error('Invalid record boundary');
    checkBatchRoot(entry);
  };
  return {
    json: (path) => {
      check(path);
      const value = readJson(path, root, onRead);
      if (path.endsWith('results.json') ? !Array.isArray(value) : !isRecord(value)) throw new Error('Invalid published record');
      checkBatchRoot(entry);
      return value;
    },
    attempts: (path) => {
      check(path);
      checkParents(path, root);
      pathType(path, true);
      const names = readdirSync(path);
      checkBatchRoot(entry);
      return names;
    },
  };
}

export function checkedPlan(entry: BatchLocation, files: BatchFiles): Plan {
  const plan = readPlan(entry.path, files);
  const { link } = entry;
  if (link ? !plan.execution || planDigest(plan) !== link.plan_digest || plan.execution.id !== link.execution_id ||
      plan.execution.strategy !== link.strategy || plan.execution.batch_id !== link.batch_id ||
      plan.execution.original_run !== link.original || plan.execution.source_digest !== link.source_digest :
      plan.kind !== 'batch' || entry.managed?.frozen_digest !== planDigest(plan)) throw new EvaluationError('unverified_execution');
  if (!stamp.test(plan.created_at)) throw new Error('Invalid plan timestamp');
  const snapshot = batchSnapshotDirectory(realpathSync.native(entry.path), plan);
  // The frozen mapping binds the original location even when the databases are offline.
  if (!matchesSnapshotMapping(snapshot, plan)) throw new LocationMismatch();
  return plan;
}

// The links table binds the execution to a digest. A report also needs the actual
// frozen plan at that location, even if its completion time was already cached.
function frozenPlan(parent: Entry) {
  try {
    return checkedPlan(parent, registeredFiles(parent));
  } catch {
    throw new EvaluationError('frozen_batch_unavailable');
  }
}

const resultStatuses = new Set([
  'correct', 'missing_submission', 'invalid_submission', 'abstained', 'unknown_database', 'wrong_database', 'result_mismatch',
  'prediction_sql_error', 'reference_sql_error', 'timeout', 'resource_limit', 'infrastructure_error',
]);
function checkResult(result: Item['result'], question: Plan['questions'][number]) {
  if (result && (!resultStatuses.has(result.status) || ![0, 1, null].includes(result.ex) ||
      (result.bird_ex !== undefined && ![0, 1, null].includes(result.bird_ex)) ||
      result.target_db_id !== question.db_id || ('stage' in result && !Object.hasOwn(publicStageLabels, result.stage)))) {
    throw new Error('Invalid result');
  }
}

function checkedItem(root: string, question: Plan['questions'][number], files: BatchFiles) {
  const item = readItem(root, question, files);
  const { result, attempts } = item;
  checkResult(result, question);
  for (const { start, end } of attempts) {
    if (!['answer', 'score'].includes(start.kind) || typeof start.at !== 'string' || !stamp.test(start.at) ||
        (end && (!['scored', 'interrupted', 'model_error', 'host_error'].includes(end.status) ||
        !['answer', 'score'].includes(end.stage) || typeof end.at !== 'string' || !stamp.test(end.at)))) throw new Error('Invalid attempt');
  }
  return item;
}

function matchingDataset(plan: Plan, datasets: Iterable<Dataset>) {
  for (const dataset of datasets) {
    if (!plan.source.dataset) return;
    if (relative(dataset.datasetFile, plan.source.dataset) === '') return dataset;
    try {
      if (relative(realpathSync.native(dataset.datasetFile), plan.source.dataset) === '') return dataset;
    } catch { /* A recorded result can outlive its registered dataset file. */ }
  }
}

async function officialScores(entry: Entry, plan: Plan) {
  let lastPublished = 0;
  const files = registeredFiles(entry, ({ mtimeMs }) => { lastPublished = Math.max(lastPublished, mtimeMs); });
  const items: Pick<Item, 'result' | 'state'>[] = [];
  for (const [index, question] of plan.questions.entries()) {
    if (index > 0 && index % 64 === 0) await scheduler.yield();
    const result = readPublishedScore(entry.path, question.question_id, files);
    checkResult(result, question);
    if (result?.ex !== 0 && result?.ex !== 1) throw new Error('Official grade unavailable');
    items.push({ state: 'graded', result });
  }
  return { items, completedAt: new Date(lastPublished).toISOString() };
}

function textProjection(paths: string[], records: unknown[]) {
  const privateValues = new Set(paths.flatMap((path) => [path, path.replaceAll('\\', '/')]));
  function collect(value: unknown) {
    if (Array.isArray(value)) value.forEach(collect);
    if (!isRecord(value)) return;
    for (const [key, field] of Object.entries(value)) {
      if (secretKey.test(key)) {
        if (typeof field === 'string' && field.length >= 6) privateValues.add(field);
        else if (isRecord(field)) {
          for (const secret of Object.values(field)) if (typeof secret === 'string' && secret.length >= 6) privateValues.add(secret);
        }
      } else if (typeof field === 'object') collect(field);
    }
  }
  records.forEach(collect);
  const sensitive = [...privateValues].filter(Boolean).sort((a, b) => b.length - a.length);
  const unixPath = /(?<![\w<:/])\/(?![/*])[\w.~-]+(?:\/[^\s"'<>;,|)]+)*/gu;
  const sqlText = /'(?:''|[^'])*'|"(?:""|[^"])*"|\x60(?:\x60\x60|[^\x60])*\x60|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/gu;
  return (value: unknown, isSql = false) => {
    if (typeof value !== 'string') return undefined;
    let text = value;
    for (const raw of sensitive) text = text.replaceAll(raw, '[已隐藏]').replaceAll(JSON.stringify(raw).slice(1, -1), '[已隐藏]');
    text = isSql ? text.replace(sqlText, (token) => token.replace(unixPath, '[已隐藏]')) : text.replace(unixPath, '[已隐藏]');
    return text
      .replace(/\b(?:https?|file):\/\/[^\s"'<>]+/giu, '[已隐藏]')
      .replace(/(?:[A-Za-z]:[\\/]|\\\\)[^\r\n"'<>;,|)]+/gu, '[已隐藏]')
      .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9_.~+\/=-]+/giu, '[已隐藏]')
      .replace(/(["']?(?:api[_-]?key|authorization|credential|secret|password|access[_-]?token)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)/giu, '$1[已隐藏]');
  };
}

function questionView(entry: Entry, plan: Plan, item: Item): EvaluationQuestion {
  const { question, answer, result, attempts } = item;
  const version = plan.execution?.material_version;
  const redact = textProjection([entry.path, plan.source.dataset, plan.source.databases],
    [answer, ...attempts.map(({ end }) => end)]);
  const allowedId = (value: unknown) => typeof value === 'string' && discoveryId.test(value) ? value : undefined;
  function evidence(value: Record<string, unknown> | undefined): EvaluationEvidence {
    const { usage } = projectEvidence(value);
    const validation = isRecord(value?.sql_validation) ? value.sql_validation.status : undefined;
    const diagnostic = typeof validation === 'string' ? new Map([
      ['not_executed', '当前会话没有成功试查相同数据库上的原样 SQL。'],
      ['unknown_database', '提交的数据库 ID 不在答题目录中。'],
      ['sql_error', '预测 SQL 未通过试查。'],
      ['infrastructure_error', 'SQL 验证遇到基础设施故障。'],
      ['timeout', '预测 SQL 验证超时。'],
      ['resource_limit', '预测 SQL 验证超过资源上限。'],
    ]).get(validation) : undefined;
    const sessionId = value?.session_id;
    return { usage, diagnostic, ...(version && { descriptions: descriptionTrace(value, version, redact) }),
      ...(value?.dsh_session_archived === true && typeof sessionId === 'string' &&
      sessionId.startsWith('session-') && uuidPattern.test(sessionId.slice(8)) && { sessionId }) };
  }

  const [row] = projectReport([item], plan.snapshot, true, version).rows;
  const predicted = answer?.submission;
  const target = plan.snapshot.find(({ db_id }) => db_id === question.db_id);
  return {
    batchId: entry.link?.batch_id ?? entry.id, executionId: entry.id, question: {
      ...row, text: redact(question.question) ?? '', referenceSql: redact(question.SQL, true) ?? '',
      targetDiscoveryId: allowedId(target?.database_id),
    },
    attempts: projectAttempts(attempts).map((attempt, index) => {
      const end = attempts[index].end;
      return { ...attempt, ...(end?.evidence && { evidence: evidence(end.evidence) }) };
    }),
    answer: answer && {
      ...evidence(answer.evidence), attempt: Number.isSafeInteger(answer.attempt) ? answer.attempt : undefined,
      sql: predicted && 'sql' in predicted ? redact(predicted.sql, true) : undefined,
      discoveryId: predicted && 'database_id' in predicted ? allowedId(predicted.database_id) : undefined,
      startedAt: typeof answer.started_at === 'string' && stamp.test(answer.started_at) ? answer.started_at : undefined,
      endedAt: typeof answer.ended_at === 'string' && stamp.test(answer.ended_at) ? answer.ended_at : undefined,
      durationMs: typeof answer.duration_ms === 'number' && answer.duration_ms >= 0 && Number.isFinite(answer.duration_ms)
        ? answer.duration_ms : undefined,
    },
    result: result && { status: result.status, ex: result.ex, stage: 'stage' in result ? result.stage : undefined,
      diagnostic: reportReason(item, true).label },
  };
}

function preparing(entry: Entry) {
  return entry.managed?.state === 'preparing' || entry.managed?.state === 'prepare_failed';
}

type ConditionInput = Pick<Extract<Plan, { image: unknown }>, 'image' | 'model' | 'source' | 'prompt' | 'scorer'> &
  { execution: { strategy: Strategy; material_version: string | null } };
function conditions(plan: Plan | ConditionInput): ExecutionConditions {
  if (!plan.execution) return {};
  const redact = textProjection([plan.source.dataset, plan.source.databases], [plan.model]);
  const contract = typeof plan.prompt.version === 'string' && answerContract(plan.prompt.version);
  const known = contract && contract.prompt === plan.prompt.text;
  const fields: ExecutionConditions = {
    strategy: plan.execution.strategy, materialVersion: plan.execution.material_version,
    image: typeof plan.image.id === 'string' && /^sha256:[a-f0-9]{64}$/u.test(plan.image.id) ? plan.image.id : undefined,
    promptVersion: known ? plan.prompt.version : undefined, prompt: known ? contract.prompt : undefined,
    scorer: scorer.version === plan.scorer.version ? plan.scorer.version : undefined,
  };
  try {
    const model = canonicalModel(plan.model);
    const policy = model.retryPolicy;
    return { ...fields, provider: redact(model.provider), model: redact(model.name),
      contextWindow: model.contextWindow, maxTokens: model.maxTokens, reasoningEffort: redact(model.reasoningEffort),
      settings: model.settingsFingerprint, retry: policy && (policy.mode === 'normal' || policy.mode === 'always')
        ? (policy.mode === 'always' ? '持续重试' : '最多 ' + Number(policy.maxRetries) + ' 次') +
          ' · ' + datasetDigest(JSON.stringify(policy)) : undefined };
  } catch { return fields; }
}

export function descriptionConditions(plan: Plan, model: Plan['model'], image: { id: string; tag: string }, version: string): ExecutionConditions {
  return conditions({ source: plan.source, image, model, scorer,
    execution: { strategy: 'B', material_version: version },
    prompt: { version: nativePromptVersion, text: nativePrompt } });
}

function metadata(entry: Entry, plan?: Plan): EvaluationBatch {
  const batch = entry.managed;
  const value: EvaluationBatch = { batchId: entry.link?.batch_id ?? entry.id, ...(entry.link && { executionId: entry.id }),
    ...(entry.link?.strategy && { conditions: { strategy: entry.link.strategy } }), label: entry.label,
    availability: plan || preparing(entry) ? 'available' : 'unavailable',
    createdAt: plan?.created_at, planned: plan?.questions.length ?? batch?.planned, roundId: entry.roundId };
  if (batch) {
    if (!entry.link) value.hasActiveExecution = !!batch.has_active_execution;
    const actions: NonNullable<EvaluationBatch['actions']> = [];
    if (batch.state === 'ready') actions.push('start');
    if (batch.state === 'queued' || batch.state === 'running') actions.push('pause');
    if (batch.retryable && ['paused', 'interrupted', 'blocked', 'completed_with_failures'].includes(batch.state)) actions.push('resume');
    if (!entry.link && batch.state === 'prepare_failed' && batch.retryable) actions.push('resume');
    Object.assign(value, { controlState: batch.state, revision: batch.revision, actions, modelLabel: batch.model_label,
      activeQuestionId: batch.active_question ?? undefined, latestJobId: batch.latest_job });
  }
  return value;
}

function operationError(error: unknown) {
  const failure = error instanceof EvaluationError ? error : new EvaluationError('evaluation_unavailable', 503);
  return response({ code: failure.code, message: failure.message }, failure.status);
}

type ReportSide = { location: BatchLocation; batch: EvaluationBatch; canRegrade: boolean };
type OverviewInput = { sides: ReportSide[]; options: Omit<EvaluationOverview, 'observedAt' | 'entries'> };
export type BatchReportInput = (ReportSide & { compare?: ReportSide; basis?: ComparisonBasis }) | OverviewInput;
type BatchReportRead = { body: string } | { moved: boolean };

function reportSide({ location, batch, canRegrade }: ReportSide) {
  const files = registeredFiles(location);
  const plan = checkedPlan(location, files);
  if (plan.kind) throw new EvaluationError('execution_required');
  batch.conditions = conditions(plan);
  try { checkedDescriptions(location.path, plan); }
  catch { batch.message = messages.material_mismatch; }
  const items = plan.questions.map((question) => checkedItem(location.path, question, files));
  if (batch.controlState === 'completed' && items.some(item => item.state !== 'graded')) {
    throw new EvaluationError('batch_unavailable');
  }
  Object.assign(batch, { availability: 'available', createdAt: plan.created_at, planned: plan.questions.length });
  if (canRegrade && items.some(({ answer }) => answer)) (batch.actions ??= []).push('regrade');
  return { plan, report: projectReport(items, plan.snapshot, true, plan.execution.material_version) };
}

export function readBatchReport(input: BatchReportInput): BatchReportRead {
  try {
    if ('sides' in input) {
      const entries = input.sides.map(side => {
        const { batch } = side;
        if (batch.controlState === 'preparing' || batch.controlState === 'prepare_failed') return { batch };
        try {
          const { report } = reportSide(side);
          return { batch, report };
        } catch (error) {
          batch.availability = 'unavailable';
          batch.message = error instanceof LocationMismatch ? moved : unavailable;
          return { batch };
        }
      });
      return { body: JSON.stringify({ ...input.options, entries, observedAt: new Date().toISOString() } satisfies EvaluationOverview) };
    }
    const { batch, compare, basis } = input;
    const { plan, report } = reportSide(input);
    if (compare && basis) {
      const right = reportSide(compare);
      if (batch.batchId !== compare.batch.batchId || plan.execution.source_digest !== right.plan.execution.source_digest ||
          plan.execution.strategy !== 'A' || right.plan.execution.strategy !== 'B') throw new Error('执行来源不一致。');
      return { body: JSON.stringify({ ...compareReports(report, right.report, basis),
        leftBatch: batch, rightBatch: compare.batch,
      } satisfies EvaluationComparison) };
    }
    return { body: JSON.stringify({ batch, ...report, observedAt: new Date().toISOString() } satisfies EvaluationReport) };
  } catch (error) {
    return { moved: error instanceof LocationMismatch };
  }
}

function batchUnavailable(locationMismatch = false) {
  return response({ code: 'batch_unavailable', message: locationMismatch ? moved : unavailable }, 422);
}

export class BatchReportReader {
  private readonly worker: URL;
  private readonly pending = new Map<string, Promise<BatchReportRead>>();

  constructor(worker = new URL('./evaluation-report-worker.ts', import.meta.url)) {
    this.worker = worker;
  }

  read(input: BatchReportInput) {
    const key = JSON.stringify(input);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const read = new Promise<BatchReportRead>((resolve, reject) => {
      const worker = new Worker(this.worker, { workerData: input });
      worker.once('message', resolve);
      worker.once('messageerror', reject);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('Report worker exited before replying')));
    }).finally(() => { this.pending.delete(key); });
    this.pending.set(key, read);
    return read;
  }
}

export class EvaluationReader {
  private readonly startupError?: EvaluationError;
  private readonly configured: boolean;
  private readonly jobs?: EvaluationJobs;
  private readonly completionTimes = new Map<string, string>();
  private readonly standaloneResults = new Map<string, EvaluationResult>();
  private readonly reports: BatchReportReader;

  constructor(config?: string, jobs?: EvaluationJobs, reports = new BatchReportReader()) {
    this.jobs = jobs;
    this.reports = reports;
    this.configured = config !== undefined && config !== '';
    this.startupError = jobs?.startupError;
    if (config && !jobs) {
      try { readEvaluationConfig(config); }
      catch (error) {
        this.startupError = error instanceof EvaluationError ? error : new EvaluationError('evaluation_unavailable', 503);
      }
    }
  }

  private reportInput(entry: Entry): ReportSide {
    const batch = metadata(entry);
    if (entry.managed?.reason) batch.message = messages[entry.managed.reason];
    batch.regrades = this.jobs?.regrades(entry.id);
    return { location: { path: entry.path, link: entry.link }, batch, canRegrade: this.jobs?.available ?? false };
  }

  private async report(input: BatchReportInput) {
    try {
      const read = await this.reports.read(input);
      if ('moved' in read) return batchUnavailable(read.moved);
      return new Response(read.body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    } catch {
      return operationError(new EvaluationError('report_unavailable', 503));
    }
  }

  private executions(parent: Entry) {
    const entries: ExecutionEntry[] = [];
    for (const row of this.jobs?.executions(parent.id) ?? []) {
      const { execution_id, batch_id, original, source_digest, plan_digest, strategy } = row;
      if (!executionPattern.test(execution_id) || relative(parent.path, original) !== '' || source_digest !== parent.managed?.frozen_digest) continue;
      entries.push({ parent, id: execution_id, path: this.jobs!.batchPath(execution_id), label: row.label, managed: row,
        roundId: parent.roundId, link: { execution_id, batch_id, original, source_digest, plan_digest, strategy } });
    }
    return entries;
  }

  private executionOptions(parent: Entry, plan?: Plan) {
    const model = parent.managed!.model_label;
    const datasetLabel = parent.label.endsWith(' · ' + model) ? parent.label.slice(0, -model.length - 3) : parent.label;
    let issue: string | undefined;
    const availableStrategies: Strategy[] = [];
    if (plan) {
      try {
        issue = executionIssue(plan);
        if (!issue && !this.jobs?.available) issue = messages.evaluation_unavailable;
        if (!issue && !this.jobs?.executionModel(plan)) issue = messages.execution_model;
        if (!issue && this.jobs) {
          if (!this.jobs.hasStrategy(parent.id, 'A')) availableStrategies.push('A');
          if (!this.jobs.hasStrategy(parent.id, 'B')) availableStrategies.push('B');
        }
      } catch { issue = unavailable; }
    }
    return { datasetLabel, availableStrategies, issue };
  }

  private executionList(parent: Entry, plan?: Plan): EvaluationExecutions {
    const { availableStrategies, issue } = this.executionOptions(parent, plan);
    const executions = this.executions(parent).map(entry => {
      if (entry.managed?.state === 'preparing') return metadata(entry);
      try {
        const plan = checkedPlan(entry, registeredFiles(entry));
        return { ...metadata(entry, plan), conditions: conditions(plan) };
      } catch {
        return { ...metadata(entry), message: entry.managed?.reason ? messages[entry.managed.reason] : unavailable };
      }
    });
    return { executions, availableStrategies, issue };
  }

  private managedEntries() {
    try {
      return (this.jobs?.batches() ?? []).map((managed): Entry => ({
        id: managed.id, label: managed.label, managed, path: this.jobs!.batchPath(managed.id), roundId: this.jobs!.roundId(managed.id),
      }));
    } catch { return []; }
  }

  private backend() {
    if (!this.jobs) throw new EvaluationError('evaluation_unavailable', 503);
    return this.jobs;
  }

  private datasets() {
    try { return this.jobs?.config().datasets ?? new Map<string, Dataset>(); }
    catch { return new Map<string, Dataset>(); }
  }

  private async completionTime(entry: Entry, plan: Plan) {
    const cached = this.completionTimes.get(entry.id);
    if (cached) return cached;
    const { completedAt } = await officialScores(entry, plan);
    this.completionTimes.set(entry.id, completedAt);
    return completedAt;
  }

  private standaloneEntries(managed: Entry[]) {
    return managed.filter(entry => !entry.roundId).flatMap(parent => this.executions(parent));
  }

  private roundEntries(parents: Map<string, Entry>, runs: { batchId: string; executionId: string }[]) {
    return runs.map(({ batchId, executionId }) => {
      const parent = parents.get(batchId);
      const entry = parent && this.executions(parent).find(item => item.id === executionId);
      if (!entry) throw new EvaluationError('batch_unavailable');
      frozenPlan(entry.parent);
      return entry;
    });
  }

  private async results(managed: Entry[]): Promise<EvaluationResults> {
    const entries = new Map(managed.map(entry => [entry.id, entry]));
    const datasets = this.datasets();
    if (this.jobs?.available) await this.jobs.retryGrades();
    const completed: EvaluationResult[] = [];
    const inProgress: EvaluationResult[] = [];
    for (const round of this.jobs?.resultRounds() ?? []) {
      const { roundId, datasetId, modelId, total, graded, runs, strategy, batchIds, assigned } = round;
      const latest = entries.get(batchIds.at(-1) ?? '');
      const result: EvaluationResult = { resultId: roundId, assigned, datasetLabel: datasets.get(datasetId)?.label ?? datasetId,
        modelLabel: latest?.managed?.model_label ?? modelId, total, graded, batchIds,
        ...(strategy ? { strategy } : { unstarted: true }) };
      try {
        if (graded !== total) {
          for (const batchId of batchIds) {
            const parent = entries.get(batchId);
            if (!parent) throw new EvaluationError('batch_unavailable');
            if (!preparing(parent)) frozenPlan(parent);
          }
        } else {
          // Strategies can finish batches in a different order from allocation.
          // Cache only completion times. A plan can disappear or change between catalog reads.
          const times = await Promise.all(this.roundEntries(entries, runs).map(async entry =>
            this.completionTime(entry, checkedPlan(entry, registeredFiles(entry)))));
          result.completedAt = times.sort().at(-1);
        }
      } catch (error) {
        result.unavailable = true;
        if (error instanceof EvaluationError) result.message = error.message;
      }
      (graded === total ? completed : inProgress).push(result);
    }
    for (const entry of this.standaloneEntries(managed)) {
      if (preparing(entry) || (entry.managed && !['completed', 'completed_with_failures'].includes(entry.managed.state))) continue;
      try {
        const plan = checkedPlan(entry, registeredFiles(entry));
        const dataset = matchingDataset(plan, datasets.values());
        if (plan.sampled || plan.questions.length !== plan.dataset_total) throw new Error('Dataset coverage cannot be verified');
        const total = plan.questions.length;
        const result: EvaluationResult = { resultId: entry.id, strategy: entry.link.strategy, datasetLabel: dataset?.label ?? 'BIRD 题集',
          modelLabel: entry.managed?.model_label ?? (plan.model.protocol === 'dsh' ? plan.model.name : undefined) ?? entry.label,
          total, graded: total, batchIds: [entry.link.batch_id] };
        try { frozenPlan(entry.parent); }
        catch {
          completed.push({ ...result, unavailable: true, message: messages.frozen_batch_unavailable });
          continue;
        }
        result.completedAt = await this.completionTime(entry, plan);
        this.standaloneResults.set(entry.id, result);
        completed.push(result);
      } catch {
        const known = this.standaloneResults.get(entry.id);
        if (known) completed.push({ ...known, unavailable: true });
      }
    }
    completed.sort((left, right) => (right.completedAt ?? '').localeCompare(left.completedAt ?? ''));
    return { completed, inProgress, current: inProgress[0] };
  }

  private resultScope(id: string, managed: Entry[], strategy?: Strategy) {
    if (uuidPattern.test(id)) {
      const matches = this.backend().resultRounds().filter(row => row.roundId === id);
      if (!strategy && matches.some(row => row.strategy)) throw new EvaluationError('invalid_request', 400);
      const round = matches.find(row => (row.strategy ?? undefined) === strategy);
      if (!round) throw new EvaluationError('not_found', 404);
      const parents = new Map(managed.map(entry => [entry.id, entry]));
      if (!round.strategy) {
        const allocations: EvaluationAllocations['allocations'] = [];
        for (const batchId of round.batchIds) {
          const entry = parents.get(batchId);
          if (!entry) throw new EvaluationError('batch_unavailable');
          if (preparing(entry)) continue;
          const plan = frozenPlan(entry);
          allocations.push({ batchId, questionIds: plan.questions.map(q => q.question_id) });
        }
        return { unstarted: { resultId: id, total: round.total, assigned: round.assigned, allocations } satisfies EvaluationAllocations };
      }
      const byExecution = new Map<string, Map<number, number>>();
      for (const row of this.backend().resultQuestions(id, round.strategy)) {
        const assigned = byExecution.get(row.executionId) ?? new Map<number, number>();
        assigned.set(row.questionId, row.graded);
        byExecution.set(row.executionId, assigned);
      }
      const batches = this.roundEntries(parents, round.runs);
      return { batches, strategy: round.strategy, total: round.total, complete: round.graded === round.total, byExecution };
    }
    if (!strategy) throw new EvaluationError('invalid_request', 400);
    const entry = this.standaloneEntries(managed).find(item => item.id === id);
    if (!entry) throw new EvaluationError('not_found', 404);
    frozenPlan(entry.parent);
    const plan = checkedPlan(entry, registeredFiles(entry));
    const source = conditions(plan).strategy;
    if (source !== strategy || plan.sampled || plan.questions.length !== plan.dataset_total) {
      throw this.standaloneResults.has(id) ? new EvaluationError('batch_unavailable') : new EvaluationError('not_found', 404);
    }
    return { batches: [entry], strategy: source, total: plan.questions.length, complete: true, plan };
  }

  private async result(id: string, managed: Entry[], strategy?: Strategy) {
    if (this.jobs?.available) await this.jobs.retryGrades();
    const scope = this.resultScope(id, managed, strategy);
    if (scope.unstarted) return scope.unstarted;
    const items: Item[] = [];
    const rows: EvaluationResultReport['rows'] = [];
    const versions = new Set<string>();
    for (const entry of scope.batches) {
      const assigned = scope.byExecution?.get(entry.id);
      if (!scope.complete && preparing(entry)) continue;
      const files = registeredFiles(entry);
      const plan = scope.plan ?? checkedPlan(entry, files);
      if (plan.kind) throw new EvaluationError('execution_required');
      if (scope.byExecution && (assigned?.size !== plan.questions.length ||
          plan.questions.some(({ question_id }) => !assigned.has(question_id)))) {
        throw new EvaluationError('batch_unavailable');
      }
      const batchItems: Item[] = [];
      for (const [index, question] of plan.questions.entries()) {
        if (index > 0 && index % 32 === 0) await scheduler.yield();
        const item = checkedItem(entry.path, question, files);
        if ((scope.complete || assigned?.get(question.question_id)) && item.state !== 'graded') {
          throw new EvaluationError('batch_unavailable');
        }
        batchItems.push(item);
        items.push(item);
      }
      rows.push(...projectReport(batchItems, plan.snapshot, true, plan.execution?.material_version).rows.map(row => ({
        ...row, batchId: entry.link?.batch_id ?? entry.id, executionId: entry.id,
      })));
      for (const { result } of batchItems) if (result) {
        versions.add(JSON.stringify([plan.model, plan.image.id, plan.execution?.material_version, plan.prompt.version,
          plan.prompt.text, { ...plan.scorer, version: result.scorer_version }]));
      }
    }
    const summary = summarizeBatch(items);
    if (scope.complete && summary.graded !== scope.total) throw new EvaluationError('batch_unavailable');
    summary.incomplete += scope.total - summary.planned;
    summary.planned = scope.total;
    return { resultId: id, strategy: scope.strategy, summary, rows, observedAt: new Date().toISOString(),
      mixedVersions: versions.size > 1 } satisfies EvaluationResultReport;
  }

  private resultRegrade(id: string, managed: Entry[], strategy?: Strategy) {
    const scope = this.resultScope(id, managed, strategy);
    if (scope.unstarted) return scope.unstarted;
    const summary = summarizeBatch([]);
    const rows: EvaluationResultRegrade['rows'] = [];
    for (const entry of scope.batches) {
      const job = this.jobs?.regrades(entry.id).find(({ state }) => state === 'completed');
      if (!job) continue;
      if (!scope.plan) checkedPlan(entry, registeredFiles(entry));
      const regrade = this.backend().regradeResult(job.jobId);
      if (scope.byExecution && regrade.rows.some(({ questionId }) => !scope.byExecution?.get(entry.id)?.has(questionId))) {
        throw new EvaluationError('regrade_failed');
      }
      rows.push(...regrade.rows.map((row) => ({ ...row, batchId: entry.link?.batch_id ?? entry.id, executionId: entry.id, jobId: job.jobId })));
      summary.graded += regrade.summary.graded;
      summary.published += regrade.summary.published;
      summary.infrastructure += regrade.summary.infrastructure;
      for (const metric of ['selection', 'sql', 'endToEnd'] as const) {
        summary[metric].numerator += regrade.summary[metric].numerator;
        summary[metric].denominator += regrade.summary[metric].denominator;
      }
    }
    summary.planned = scope.total;
    summary.incomplete = scope.total - summary.published;
    return { strategy: scope.strategy, summary, rows } satisfies EvaluationResultRegrade;
  }

  async operate(request: Request) {
    if (this.startupError) return operationError(this.startupError);
    try {
      if (new URL(request.url).search || request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        throw new EvaluationError('invalid_request', 400);
      }
      const body: unknown = await request.json().catch(() => undefined);
      if (!isRecord(body)) throw new EvaluationError('invalid_request', 400);
      const fields = (...names: string[]) => Object.keys(body).length === names.length && names.every((name) => Object.hasOwn(body, name));
      const { action, requestId, batchId, expectedRevision, questionIds, datasetId, modelId, previewId, batchSize } = body;
      if (action === 'preview' && fields('action', 'datasetId', 'modelId', 'questionIds') &&
          typeof datasetId === 'string' && typeof modelId === 'string' && Array.isArray(questionIds)) {
        return response(await this.backend().preview({ datasetId, modelId, questionIds }));
      }
      if (typeof datasetId === 'string' && typeof modelId === 'string') {
        if (action === 'sample-preview' && fields('action', 'datasetId', 'modelId')) {
          return response(await this.backend().samplePreview({ datasetId, modelId }));
        }
        if (action === 'set-batch-size' && fields('action', 'datasetId', 'modelId', 'batchSize') && typeof batchSize === 'number') {
          return response(this.backend().setBatchSize({ datasetId, modelId }, batchSize));
        }
      }
      if (action === 'preview-descriptions' && fields('action', 'batchId') && typeof batchId === 'string' && managedBatchPattern.test(batchId)) {
        const parent = this.managedEntries().find(entry => entry.id === batchId);
        if (!parent) throw new EvaluationError('not_found', 404);
        return response(await this.backend().previewDescriptions(batchId, parent.path));
      }
      if (typeof requestId !== 'string' || !uuidPattern.test(requestId)) throw new EvaluationError('invalid_request', 400);
      if ((action === 'create' || action === 'sample-confirm') && fields('action', 'previewId', 'requestId') &&
          typeof previewId === 'string' && uuidPattern.test(previewId)) {
        const jobs = this.backend();
        await jobs.ready.catch(() => {});
        const receipt = action === 'create' ? jobs.create(previewId, requestId) : await jobs.sampleConfirm(previewId, requestId);
        return response(receipt, 202);
      }
      if (typeof batchId === 'string' && managedBatchPattern.test(batchId)) {
        const parent = this.managedEntries().find(entry => entry.id === batchId);
        if (!parent) throw new EvaluationError('not_found', 404);
        const native = body.strategy === 'B' && typeof previewId === 'string' && uuidPattern.test(previewId) &&
          fields('action', 'batchId', 'requestId', 'strategy', 'previewId');
        const basic = body.strategy === 'A' && fields('action', 'batchId', 'requestId', 'strategy');
        if (action === 'add-execution' && (native || basic)) {
          const jobs = this.backend();
          await jobs.ready;
          return response(await jobs.addExecution(batchId, requestId, () => {
            try {
              const plan = checkedPlan(parent, registeredFiles(parent));
              return { plan, original: realpathSync.native(parent.path) };
            } catch { throw new EvaluationError('batch_unavailable'); }
          }, native ? { strategy: 'B', previewId } : { strategy: 'A' }), 202);
        }
        const extra = Object.hasOwn(body, 'executionId') ? ['executionId'] : [];
        if (extra.length && (typeof body.executionId !== 'string' ||
            !executionPattern.test(body.executionId))) throw new EvaluationError('invalid_request', 400);
        const entry = extra.length ? this.executions(parent).find(e => e.id === body.executionId) : parent;
        if (!entry) throw new EvaluationError('not_found', 404);
        if ((action === 'start' || action === 'pause' || action === 'resume') &&
            fields('action', 'batchId', 'expectedRevision', 'requestId', ...extra) &&
            typeof expectedRevision === 'number' && Number.isSafeInteger(expectedRevision) && expectedRevision > 0) {
          const jobs = this.backend();
          await jobs.ready.catch(() => {});
          return response(jobs.change(action, entry.id, expectedRevision, requestId), 202);
        }
        if (action === 'regrade' && entry.link && fields('action', 'batchId', 'requestId', 'executionId')) {
          const jobs = this.backend();
          await jobs.ready;
          return response(jobs.regrade(entry.id, requestId, () => {
            frozenPlan(parent);
            try {
              const files = registeredFiles(entry);
              checkedPlan(entry, files);
              return { source: realpathSync.native(entry.path), ids: savedPredictionIds(entry.path, files) };
            } catch { throw new EvaluationError('batch_unavailable'); }
          }), 202);
        }
      }
      throw new EvaluationError('invalid_request', 400);
    } catch (error) { return operationError(error); }
  }

  private controlView(request: Request) {
    if (request.method !== 'GET') return;
    const params = new URL(request.url).searchParams;
    const kind = params.get('view');
    try {
      if (kind === 'options' && params.size === 1) {
        if (this.startupError) throw this.startupError;
        const config = this.jobs?.config();
        return response({
          configured: this.configured, available: this.jobs?.available ?? false,
          datasets: [...(config?.datasets.values() ?? [])].map(({ id, label }) => ({ id, label })),
          models: [...(config?.models.values() ?? [])].map(({ id, label }) => ({ id, label })),
        } satisfies EvaluationOptions);
      }
      if (kind === 'sampling') {
        const datasetId = params.get('datasetId');
        const modelId = params.get('modelId');
        if (params.size !== 3 || !datasetId || !modelId) throw new EvaluationError('invalid_request', 400);
        return this.backend().sampling({ datasetId, modelId }).then((data) => response(data), operationError);
      }
      if (kind === 'round') {
        const id = params.get('roundId');
        if (params.size !== 2 || !id || !uuidPattern.test(id)) throw new EvaluationError('invalid_request', 400);
        const jobs = this.backend();
        return jobs.retryGrades().then(() => response(jobs.round(id))).catch(operationError);
      }
      if (kind === 'job' || kind === 'regrade') {
        const id = params.get('jobId');
        const questionId = params.get('questionId');
        if (!id || !uuidPattern.test(id) || (params.size !== 2 &&
            !(kind === 'regrade' && params.size === 3 && questionId && /^(0|[1-9][0-9]*)$/u.test(questionId) &&
              Number.isSafeInteger(Number(questionId))))) throw new EvaluationError('invalid_request', 400);
        const backend = this.backend();
        const job = backend.job(id);
        if (!job) throw new EvaluationError('not_found', 404);
        if (job.action === 'regrade' && job.state === 'completed') {
          const parent = this.managedEntries().find(p => p.id === job.batchId);
          const entry = parent && this.executions(parent).find(e => e.id === job.executionId);
          if (!entry) throw new EvaluationError('batch_unavailable');
          frozenPlan(entry.parent);
          try { checkedPlan(entry, registeredFiles(entry)); }
          catch { throw new EvaluationError('batch_unavailable'); }
        }
        if (kind === 'job') return response(job);
        const result = backend.regradeResult(id);
        if (questionId === null) return response(result);
        const rows = result.rows.filter(({ questionId: id }) => id === Number(questionId));
        if (!rows.length) throw new EvaluationError('not_found', 404);
        return response({ ...result, rows });
      }
    } catch (error) { return operationError(error); }
  }

  fetch(request: Request) {
    if (this.startupError) return operationError(this.startupError);
    const control = this.controlView(request);
    if (control) return control;
    const view = query(request);
    if (!view) return response({ code: 'invalid_request', message: '评测查询无效。' }, 400);
    const managed = this.managedEntries();
    if (view.kind === 'results') {
      return this.results(managed).then((results) => response(results), operationError);
    }
    if (view.kind === 'result') {
      return this.result(view.id, managed, view.strategy).then((result) => response(result),
        (error) => operationError(error instanceof EvaluationError ? error : new EvaluationError('batch_unavailable')));
    }
    if (view.kind === 'result-regrade') {
      try { return response(this.resultRegrade(view.id, managed, view.strategy)); }
      catch (error) { return operationError(error instanceof EvaluationError ? error : new EvaluationError('regrade_failed')); }
    }
    if (view.kind === 'batches') {
      const batches: EvaluationBatch[] = managed.map((entry) => {
        if (preparing(entry)) return metadata(entry);
        try { return metadata(entry, checkedPlan(entry, registeredFiles(entry))); }
        catch (error) {
          return { ...metadata(entry), availability: 'unavailable',
            message: error instanceof LocationMismatch ? moved : unavailable };
        }
      });
      return response({ configured: this.configured, batches, observedAt: new Date().toISOString() } satisfies EvaluationBatches);
    }
    const parent = managed.find(({ id }) => id === view.id);
    const notFound = () => response({ code: 'not_found', message: '未找到该评测批次或题目。' }, 404);
    if (!parent) return notFound();
    let plan: Plan | undefined;
    try {
      if (!preparing(parent)) plan = frozenPlan(parent);
    } catch (error) { return operationError(error); }
    if (view.kind === 'executions') return response(this.executionList(parent, plan));
    if (view.kind === 'overview') {
      const options = this.executionOptions(parent, plan);
      const sides = this.executions(parent).map(entry => this.reportInput(entry));
      if (!sides.length) return response({ ...options, entries: [], observedAt: new Date().toISOString() } satisfies EvaluationOverview);
      return this.report({ options, sides });
    }
    if (view.kind === 'compare') {
      const options = this.executions(parent);
      const left = options.find(e => e.id === view.left), right = options.find(e => e.id === view.right);
      if (!left || !right) return notFound();
      return this.report({ ...this.reportInput(left), compare: this.reportInput(right), basis: view.basis });
    }
    const entry = this.executions(parent).find(e => e.id === view.executionId);
    if (!entry) return notFound();
    if (view.kind === 'report') {
      if (preparing(entry)) return batchUnavailable();
      return this.report(this.reportInput(entry));
    }
    try {
      const files = registeredFiles(entry);
      const plan = checkedPlan(entry, files);
      const question = plan.questions.find(({ question_id }) => question_id === view.questionId);
      return question ? response(questionView(entry, plan, checkedItem(entry.path, question, files))) : notFound();
    } catch (error) {
      return batchUnavailable(error instanceof LocationMismatch);
    }
  }
}
