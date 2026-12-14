import { closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, type Stats } from 'node:fs';
import { dirname, isAbsolute, join, parse, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { scheduler } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { batchSnapshotDirectory, checkedDescriptions, datasetDigest, executionIssue, planDigest, matchesSnapshotMapping, readItem, readPlan, readPublishedScore, savedPredictionIds,
  recoverableScore, workDigest, type BatchFiles } from '../../semantic-eval/src/batch.ts';
import { isRecord, parseJson } from '../../semantic-eval/src/bird.ts';
import { canonicalModel, matchesModelReference, strategyPrompt } from '../../semantic-eval/src/model-gateway.ts';
import { comparisonPairs, isStrategy, nativeStrategy, needsDescriptions, strategyIds, usesQuestionEvidence } from '../../semantic-eval/src/strategies.ts';
import { scorer } from '../../semantic-eval/src/run.ts';
import { compareReports, type ComparisonBasis, descriptionTrace, projectAttempts, projectEvidence, projectReport, publicStageLabels, reportReason,
  summarizeBatch } from '../../semantic-eval/src/report.ts';
import type { EvaluationAllocations, EvaluationOverview, EvaluationComparison, EvaluationExecutions, ExecutionConditions, EvaluationBatch, EvaluationBatches, EvaluationEvidence, EvaluationOptions, EvaluationQuestion, EvaluationReport,
  EvaluationResult, EvaluationResultRegrade, EvaluationResultReport, EvaluationResults, EvaluationRoundOverview, EvaluationRoundOption } from './evaluation-api.ts';
import { readEvaluationConfig } from './evaluation-config.ts';
import { EvaluationError, executionPattern, managedBatchPattern, messages, uuidPattern, type Strategy, type BatchRecord, type ExecutionLink, type PreviewData } from './evaluation-control.ts';
import { readRoundPlans, roundScope, type RoundAllocation } from './evaluation-rounds.ts';
import type { EvaluationJobs } from './evaluation-jobs.ts';
import { observationHeader } from './evaluation-api.ts';

const stamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u;
const discoveryId = /^[0-9a-f]{32}:[^/\\:\0]+\/[^/\\:\0]+\.sqlite$/u;
const unavailable = '批次缺失、尚未发布，或记录格式不受支持。';
const moved = '批次位置与原快照映射不匹配。';
const secretKey = /(?:authorization|credential|api[_-]?key|password|secret|access[_-]?token|private[_-]?paths?|upstream[_-]?response)/iu;

type Plan = ReturnType<typeof readPlan>;
type Item = ReturnType<typeof readItem>;
type FileIdentity = Pick<Stats, 'dev' | 'ino'>;
type BatchLocation = { path: string; managed?: BatchRecord; link?: ExecutionLink; identity?: FileIdentity; invalidLink?: boolean };
type Entry = BatchLocation & { id: string; label: string; roundId?: string };
type ExecutionEntry = Entry & { parent: Entry; link: ExecutionLink };
type View = { kind: 'batches' } | { kind: 'results' } | { kind: 'round-overview'; id: string } | { kind: 'executions'; id: string } | { kind: 'overview'; id: string } |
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
  if (kind === 'round-overview') {
    const id = params.get('resultId');
    if (params.size === 2 && id && (uuidPattern.test(id) || managedBatchPattern.test(id))) return { kind, id };
    return;
  }
  if (kind === 'result' || kind === 'result-regrade') {
    const id = params.get('resultId');
    const strategy = params.get('strategy') ?? undefined;
    if (strategy !== undefined && !isStrategy(strategy)) return;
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
  // Only these fields identify the directory. A changing access time must not
  // split overlapping reads of the same verified parent into separate workers.
  entry.identity ??= { dev: identity.dev, ino: identity.ino };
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
    guardDirectory: path => {
      check(path);
      const parents = new Map<string, FileIdentity>();
      for (let dir = path; relative(dir, root) !== ''; dir = dirname(dir)) {
        parents.set(dir, pathType(dir, true));
      }
      return () => {
        check(path);
        for (const [dir, original] of parents) {
          if (!sameFile(original, pathType(dir, true))) throw new Error('Execution directory replaced');
        }
      };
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
  if (entry.invalidLink) throw new EvaluationError('unverified_execution');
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

// Validate the formal result as a unit. The original comparison can already
// have finished when the subsequent column projection fails.
function consistentResult(result: NonNullable<Item['result']>) {
  switch (result.status) {
    case 'correct': return result.ex === 1;
    case 'missing_submission': case 'invalid_submission': case 'abstained':
    case 'unknown_database': case 'wrong_database': case 'result_mismatch': return result.ex === 0;
    case 'prediction_sql_error': return result.stage === 'prediction' && result.ex === 0;
    case 'reference_sql_error': return result.stage === 'reference' && result.ex === null;
    case 'infrastructure_error': return result.stage === 'infrastructure' && result.ex === null;
    case 'timeout': case 'resource_limit':
      return Object.hasOwn(publicStageLabels, result.stage) && result.ex === (result.stage === 'prediction' ? 0 : null);
    default: return false;
  }
}
function checkResult(result: Item['result'], question: Plan['questions'][number]) {
  if (result && (!consistentResult(result) ||
      (result.bird_ex !== undefined && ![0, 1, null].includes(result.bird_ex)) ||
      result.target_db_id !== question.db_id || ('stage' in result && !Object.hasOwn(publicStageLabels, result.stage)))) {
    throw new Error('Invalid result');
  }
}

export function checkedWorkDigest(item: Item, files: BatchFiles) {
  const staged = recoverableScore(item, files);
  checkResult(staged, item.question);
  return workDigest(item, staged);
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

function officialScores(entry: Entry, plan: Plan) {
  let lastPublished = 0;
  const files = registeredFiles(entry, ({ mtimeMs }) => { lastPublished = Math.max(lastPublished, mtimeMs); });
  for (const question of plan.questions) {
    const result = readPublishedScore(entry.path, question.question_id, files);
    checkResult(result, question);
    if (result?.ex !== 0 && result?.ex !== 1) throw new Error('Official grade unavailable');
  }
  return new Date(lastPublished).toISOString();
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
      ...(plan.execution && usesQuestionEvidence(plan.execution.strategy) &&
        { questionEvidence: row.hasEvidence ? redact(question.evidence) : '' }),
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
  const contract = strategyPrompt(plan.execution.strategy);
  const known = contract.version === plan.prompt.version && contract.text === plan.prompt.text;
  const fields: ExecutionConditions = {
    strategy: plan.execution.strategy, materialVersion: plan.execution.material_version,
    image: typeof plan.image.id === 'string' && /^sha256:[a-f0-9]{64}$/u.test(plan.image.id) ? plan.image.id : undefined,
    promptVersion: known ? plan.prompt.version : undefined, prompt: known ? contract.text : undefined,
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

export function descriptionConditions(plan: Plan, model: Plan['model'], image: { id: string; tag: string }, version: string, strategy: Strategy): ExecutionConditions {
  return conditions({ source: plan.source, image, model, scorer,
    execution: { strategy, material_version: version },
    prompt: strategyPrompt(strategy) });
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
type BatchSource = { parent: Entry; allocation?: ReturnType<EvaluationJobs['allocation']> };
type OverviewInput = BatchSource & { sides: ReportSide[]; options: Omit<EvaluationOverview, 'observedAt' | 'entries'> };
type QuestionInput = BatchSource & { entry: ExecutionEntry; questionId: number };
type RoundBatch = { parent: Entry; sides: ReportSide[] };
type RoundInput = { resultId: string; batches: RoundBatch[]; allocation?: ReturnType<EvaluationJobs['allocation']> };
type CatalogInput = {
  catalogRevision: number;
  catalog: ReturnType<EvaluationJobs['resultRounds']>; parents: Entry[]; executions: ExecutionEntry[];
  allocations: RoundAllocation[]; times: [string, string][]; known: EvaluationResult[];
};
type ListInput = { list: Entry[]; configured: boolean };
export type BatchReportInput = ListInput | RoundInput | CatalogInput | QuestionInput | OverviewInput |
  (BatchSource & ReportSide & { compare?: ReportSide; basis?: ComparisonBasis });
type BatchReportRead = { body: string; times?: [string, string][]; fixed?: EvaluationResult[]; invalidated?: string[] } |
  { moved: boolean; code?: 'not_found' | 'frozen_batch_unavailable' };

function publishedPlan(location: BatchLocation, files = registeredFiles(location), state = location.managed?.state) {
  if (state === 'preparing' || state === 'prepare_failed') throw new EvaluationError('batch_unavailable');
  const plan = checkedPlan(location, files);
  if (plan.kind) throw new EvaluationError('execution_required');
  return plan;
}

export function checkedExecution(location: BatchLocation, parent: Plan, state: EvaluationBatch['controlState'],
  expected: Set<number> | undefined, visit: (item: Item, files: BatchFiles) => void, questionId?: number) {
  const files = registeredFiles(location);
  const plan = publishedPlan(location, files, state);
  verifyExecutionSource(parent, plan);
  if (questionId !== undefined && !plan.questions.some(q => q.question_id === questionId)) {
    throw new EvaluationError('not_found', 404);
  }
  for (const question of plan.questions) {
    const item = checkedItem(location.path, question, files);
    if ((state === 'completed' || expected?.has(question.question_id)) && item.state !== 'graded') {
      throw new EvaluationError('batch_unavailable');
    }
    visit(item, files);
  }
  return plan;
}

function reportSide({ location, batch, canRegrade }: ReportSide, parent: Plan, grades: Map<string, Set<number>>) {
  const items: Item[] = [];
  const plan = checkedExecution(location, parent, batch.controlState, grades.get(batch.executionId!), item => items.push(item));
  batch.conditions = conditions(plan);
  try { checkedDescriptions(location.path, plan); }
  catch { batch.message = messages.material_mismatch; }
  Object.assign(batch, { availability: 'available', createdAt: plan.created_at, planned: plan.questions.length });
  if (canRegrade && items.some(({ answer }) => answer)) (batch.actions ??= []).push('regrade');
  return { plan, report: projectReport(items, plan.snapshot, true, plan.execution.material_version) };
}

function datasetLabel(parent: Entry) {
  const model = parent.managed!.model_label;
  return parent.label.endsWith(' · ' + model) ? parent.label.slice(0, -model.length - 3) : parent.label;
}

// Use the recorded assignments for coverage, never a running offset based on
// batches.planned. A bad count or receipt must not shift the following batch.
export function indexAssignments(allocations: RoundAllocation[]) {
  type Assignment = { roundId: string; ids: number[]; input?: PreviewData };
  const byBatch = new Map<string, Assignment>();
  for (const { round, batches } of allocations) {
    let order: number[] | undefined;
    try {
      const values = JSON.parse(round.question_order);
      if (Array.isArray(values) && values.length === round.total && new Set(values).size === round.total) order = values;
    } catch { /* Keep the assigned counts, but reject the unverified order. */ }
    for (const [index, row] of batches.entries()) {
      const ids: number[] = JSON.parse(row.ids); // Generated by SQLite from sample_questions.
      const item: Assignment = { roundId: round.id, ids };
      byBatch.set(row.batchId, item);
      if (!order || !ids.length || !row.input) continue;
      try {
        const input: PreviewData = JSON.parse(row.input);
        const selection = input.sampling;
        if (!selection || selection.scope !== round.scope || roundScope(input) !== round.scope ||
            input.datasetId !== round.dataset_id || input.modelId !== round.model_id ||
            JSON.stringify(input.questionIds) !== row.ids) continue;
        const start = index === 0 ? 0 : selection.assigned;
        if (index === 0 ? JSON.stringify(selection.order) !== round.question_order :
            selection.previous !== round.id || !Number.isSafeInteger(start) || start < 1) continue;
        if (ids.every((id, i) => id === order[start + i])) item.input = input;
      } catch { /* Malformed receipts invalidate only their own batch. */ }
    }
  }
  return byBatch;
}

function fullFixed(plan: Plan) {
  return !plan.sampled && plan.questions.length === plan.dataset_total;
}

export function roundParent(parent: Entry, assignments: ReturnType<typeof indexAssignments>, total: number) {
  if (!parent.roundId) {
    const plan = frozenPlan(parent);
    if (!fullFixed(plan) || plan.dataset_total !== total) throw new EvaluationError('batch_unavailable');
    return plan;
  }
  const assignment = assignments.get(parent.id);
  const input = assignment?.input;
  if (!assignment || !input || assignment.roundId !== parent.roundId || parent.managed?.model_id !== input.modelId ||
      parent.managed.planned !== assignment.ids.length) throw new EvaluationError('frozen_batch_unavailable');
  if (preparing(parent)) return;
  const plan = frozenPlan(parent);
  if (!plan.sampled || plan.dataset_total !== total || input.source.snapshotId !== plan.snapshot_id ||
      JSON.stringify(canonicalModel(input.model)) !== JSON.stringify(plan.model) ||
      plan.questions.length !== assignment.ids.length ||
      plan.questions.some((question, index) => question.question_id !== assignment.ids[index])) {
    throw new EvaluationError('frozen_batch_unavailable');
  }
  return plan;
}

function verifiedBatchPlan({ parent, allocation }: BatchSource) {
  if (!parent.roundId) return frozenPlan(parent);
  const plan = allocation && roundParent(parent, indexAssignments([allocation]), allocation.round.total);
  if (!plan) throw new EvaluationError('frozen_batch_unavailable');
  return plan;
}

function verifyExecutionSource(parent: Plan, plan: Plan) {
  if (!plan.execution || !matchesModelReference(parent.model, plan.model) ||
      parent.snapshot_id !== plan.snapshot_id || parent.dataset_total !== plan.dataset_total ||
      parent.sampled !== plan.sampled || (parent.sampled && JSON.stringify(parent.model) !== JSON.stringify(plan.model)) ||
      JSON.stringify(parent.questions) !== JSON.stringify(plan.questions) ||
      JSON.stringify(parent.snapshot) !== JSON.stringify(plan.snapshot)) {
    throw new EvaluationError('unverified_execution');
  }
}

function readCatalog({ catalog, allocations, parents, executions, times, known }: CatalogInput): BatchReportRead {
  const assignments = indexAssignments(allocations);
  const entries = new Map(parents.map(entry => [entry.id, entry]));
  const runs = new Map(executions.map(entry => [entry.id, entry]));
  const completion = new Map(times);
  const newTimes: [string, string][] = [];
  const fixed = new Map(known.map(result => [result.resultId, result]));
  const completed: EvaluationResult[] = [], inProgress: EvaluationResult[] = [];
  const rounds = new Map<string, EvaluationRoundOption>();
  const frozen = new Map<string, Plan | null>();
  function parentPlan(parent: Entry, total = parent.managed!.planned) {
    if (!frozen.has(parent.id)) {
      try { frozen.set(parent.id, roundParent(parent, assignments, total) ?? null); }
      catch { frozen.set(parent.id, null); }
    }
    const plan = frozen.get(parent.id);
    if (!plan) throw new EvaluationError('frozen_batch_unavailable');
    return plan;
  }
  function completionTime(entry: Entry, plan: Plan) {
    const cached = completion.get(entry.id);
    if (cached) return cached;
    const time = officialScores(entry, plan);
    newTimes.push([entry.id, time]);
    return time;
  }
  function include(result: EvaluationResult, key: string, finished = result.graded === result.total) {
    (finished ? completed : inProgress).push(result);
    const scope = rounds.get(key);
    if (!scope) return;
    if (result.unavailable) scope.unavailable = true;
    else if (result.completedAt && result.completedAt > (scope.completedAt ?? '')) scope.completedAt = result.completedAt;
  }
  for (const row of catalog) {
    const { roundId, datasetId, modelId, total, graded, strategy, batchIds, assigned } = row;
    const latest = entries.get(batchIds.at(-1) ?? '');
    const identity = { resultId: roundId, datasetLabel: latest ? datasetLabel(latest) : datasetId,
      modelLabel: latest?.managed?.model_label ?? modelId, total };
    if (!rounds.has(roundId)) rounds.set(roundId, identity);
    const result: EvaluationResult = { ...identity, assigned, graded, batchIds,
      ...(strategy ? { strategy } : { unstarted: true }) };
    try {
      for (const batchId of batchIds) {
        const parent = entries.get(batchId);
        if (!parent || parent.roundId !== roundId) throw new EvaluationError('batch_unavailable');
        if (!preparing(parent)) parentPlan(parent, total);
        else roundParent(parent, assignments, total);
      }
      for (const run of row.runs) {
        const entry = runs.get(run.executionId);
        if (!entry || entry.link.batch_id !== run.batchId || entry.link.strategy !== strategy) {
          throw new EvaluationError('batch_unavailable');
        }
        if (graded !== total && preparing(entry)) continue;
        const plan = publishedPlan(entry);
        verifyExecutionSource(parentPlan(entry.parent, total), plan);
        if (graded === total) {
          const time = completionTime(entry, plan);
          if (time > (result.completedAt ?? '')) result.completedAt = time;
        }
      }
    } catch (error) {
      result.unavailable = true;
      delete result.completedAt;
      if (error instanceof EvaluationError) result.message = error.message;
    }
    include(result, roundId);
  }
  for (const parent of parents) {
    if (parent.roundId || preparing(parent)) continue;
    try {
      const plan = parentPlan(parent);
      rounds.set(parent.id, { resultId: parent.id, datasetLabel: datasetLabel(parent),
        modelLabel: parent.managed!.model_label, total: plan.dataset_total });
    } catch { /* A previously verified execution may still identify an unavailable full batch. */ }
  }
  for (const entry of executions) {
    if (entry.roundId || !['completed', 'completed_with_failures'].includes(entry.managed!.state)) continue;
    const key = entry.parent.id;
    const previous = fixed.get(entry.id);
    const scope = rounds.get(key);
    let result: EvaluationResult | undefined = previous ?? (scope && { resultId: entry.id, strategy: entry.link.strategy, datasetLabel: scope.datasetLabel,
      modelLabel: scope.modelLabel, total: scope.total, graded: 0, batchIds: [key] });
    try {
      const plan = publishedPlan(entry);
      if (!fullFixed(plan)) continue;
      const total = plan.dataset_total;
      result = { resultId: entry.id, strategy: entry.link.strategy, datasetLabel: datasetLabel(entry.parent),
        modelLabel: entry.managed!.model_label, total, graded: total, batchIds: [key] };
      verifyExecutionSource(parentPlan(entry.parent), plan);
      result.completedAt = completionTime(entry, plan);
      fixed.set(entry.id, result);
    } catch (error) {
      if (!result) continue;
      if (!previous && entry.managed!.state === 'completed_with_failures' && !(error instanceof EvaluationError)) continue;
      result = { ...result, graded: 0, completedAt: undefined, unavailable: true, message: error instanceof EvaluationError ? error.message : undefined };
      if (!rounds.has(key)) rounds.set(key, { resultId: key, datasetLabel: result.datasetLabel,
        modelLabel: result.modelLabel, total: result.total });
    }
    include(result, key, true);
  }
  const recent = (a: EvaluationRoundOption, b: EvaluationRoundOption) => (b.completedAt ?? '').localeCompare(a.completedAt ?? '');
  completed.sort(recent);
  return { body: JSON.stringify({ completed, inProgress, current: inProgress[0],
    rounds: [...rounds.values()].sort(recent) } satisfies EvaluationResults), times: newTimes, fixed: [...fixed.values()] };
}

export function expectedGrades(allocation?: RoundInput['allocation']) {
  return new Map(allocation?.grades.map(row => [row.executionId, new Set<number>(JSON.parse(row.ids))]));
}

function readRoundOverview({ resultId, batches, allocation }: RoundInput): EvaluationRoundOverview {
  const first = batches[0].parent;
  // The path comes only from the registered batch store, never from a query.
  const file = join(dirname(dirname(first.path)), 'control.sqlite');
  pathType(file, false);
  const db = new DatabaseSync(file, { readOnly: true });
  let plans;
  try { plans = readRoundPlans(db, resultId); }
  finally { db.close(); }
  const total = allocation?.round.total ?? first.managed!.planned;
  const assignments = indexAssignments(allocation ? [allocation] : []);
  const grades = expectedGrades(allocation);
  let assigned = 0;
  const results = batches.map(({ parent, sides }) => {
    const planned = assignments.get(parent.id)?.ids.length ?? parent.managed!.planned;
    assigned += planned;
    let plan: Plan | undefined;
    try {
      plan = roundParent(parent, assignments, total);
    } catch {
      if (!allocation) throw new EvaluationError('batch_unavailable');
      return { parent: { ...metadata(parent), planned, availability: 'unavailable' as const,
        message: messages.frozen_batch_unavailable }, questionIds: [], entries: [] };
    }
    if (!plan) return { parent: metadata(parent), questionIds: [], entries: [] };
    const entries = overviewEntries(sides, plan, grades);
    return { parent: metadata(parent, plan), questionIds: plan.questions.map(q => q.question_id), entries };
  });
  if (assigned > total) throw new EvaluationError('batch_unavailable');
  return { resultId, total, assigned, datasetLabel: datasetLabel(first), modelLabel: first.managed!.model_label,
    batches: results, plans, observedAt: new Date().toISOString() };
}

function overviewEntries(sides: ReportSide[], parent: Plan, grades: Map<string, Set<number>>) {
  return sides.map(side => {
    const { batch } = side;
    if (batch.controlState === 'preparing' || batch.controlState === 'prepare_failed') return { batch };
    try {
      const { report } = reportSide(side, parent, grades);
      return { batch, report };
    } catch (error) {
      batch.availability = 'unavailable';
      batch.actions = [];
      batch.message = error instanceof LocationMismatch ? moved : unavailable;
      return { batch };
    }
  });
}

export function readBatchReport(input: BatchReportInput): BatchReportRead {
  try {
    if ('list' in input) {
      const batches = input.list.map(entry => {
        if (preparing(entry)) return metadata(entry);
        try { return metadata(entry, checkedPlan(entry, registeredFiles(entry))); }
        catch (error) {
          return { ...metadata(entry), availability: 'unavailable' as const,
            message: error instanceof LocationMismatch ? moved : unavailable };
        }
      });
      return { body: JSON.stringify({ configured: input.configured, batches,
        observedAt: new Date().toISOString() } satisfies EvaluationBatches) };
    }
    if ('catalog' in input) return readCatalog(input);
    if ('resultId' in input) {
      const overview = readRoundOverview(input);
      const invalidated = overview.batches.flatMap(batch => batch.entries.flatMap(({ batch: side }) =>
        side.availability === 'unavailable' && side.executionId ? [side.executionId] : []));
      return { body: JSON.stringify(overview), invalidated };
    }
    const parent = verifiedBatchPlan(input);
    const grades = expectedGrades(input.allocation);
    if ('questionId' in input) {
      const { entry, questionId } = input;
      // Check every record, but retain and project evidence only for this question.
      let selected: Item | undefined;
      const plan = checkedExecution(entry, parent, entry.managed?.state, grades.get(entry.id), item => {
        if (item.question.question_id === questionId) selected = item;
      }, questionId);
      return { body: JSON.stringify(questionView(entry, plan, selected!)) };
    }
    if ('sides' in input) {
      const entries = overviewEntries(input.sides, parent, grades);
      const invalidated = entries.flatMap(({ batch }) => batch.availability === 'unavailable' && batch.executionId ? [batch.executionId] : []);
      const questionIds = entries.some(entry => entry.report) ? undefined : parent.questions.map(q => q.question_id);
      return { body: JSON.stringify({ ...input.options, questionIds, entries, observedAt: new Date().toISOString() } satisfies EvaluationOverview), invalidated };
    }
    const { batch, compare, basis } = input;
    const { plan, report } = reportSide(input, parent, grades);
    if (compare && basis) {
      const right = reportSide(compare, parent, grades);
      if (batch.batchId !== compare.batch.batchId || plan.execution.source_digest !== right.plan.execution.source_digest ||
          !comparisonPairs.some(pair => plan.execution.strategy === pair.left && right.plan.execution.strategy === pair.right)) {
        throw new Error('执行来源不一致。');
      }
      return { body: JSON.stringify({ ...compareReports(report, right.report, basis),
        leftBatch: batch, rightBatch: compare.batch,
      } satisfies EvaluationComparison) };
    }
    return { body: JSON.stringify({ batch, ...report, observedAt: new Date().toISOString() } satisfies EvaluationReport) };
  } catch (error) {
    if (error instanceof EvaluationError && (error.code === 'frozen_batch_unavailable' || error.code === 'not_found')) {
      return { moved: false, code: error.code };
    }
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

  read(input: BatchReportInput, observation?: string) {
    const key = JSON.stringify([observation, input]);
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
  private catalogRevision = 0;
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

  private reportInput(entry: Entry, controls = true): ReportSide {
    const batch = metadata(entry);
    if (entry.managed?.reason) batch.message = messages[entry.managed.reason];
    if (controls) batch.regrades = this.jobs?.regrades(entry.id);
    return { location: { path: entry.path, link: entry.link, invalidLink: entry.invalidLink }, batch, canRegrade: controls && !!this.jobs?.available };
  }

  private invalidateCompletions(ids: string[]) {
    if (!ids.length) return;
    this.catalogRevision++;
    for (const id of ids) this.completionTimes.delete(id);
  }

  private async report(input: BatchReportInput, observation?: string) {
    try {
      const read = await this.reports.read(input, observation);
      if ('moved' in read) {
        if (read.code === 'not_found') return operationError(new EvaluationError('not_found', 404));
        if ('questionId' in input) this.invalidateCompletions([input.entry.id]);
        if ('batch' in input) this.invalidateCompletions([input.batch.executionId!,
          ...(input.compare ? [input.compare.batch.executionId!] : [])]);
        if (read.code) return operationError(new EvaluationError(read.code));
        return batchUnavailable(read.moved);
      }
      this.invalidateCompletions(read.invalidated ?? []);
      // A catalog that started before a withdrawal cannot warm the next one.
      if ('catalog' in input && input.catalogRevision === this.catalogRevision) {
        for (const [key, time] of read.times ?? []) this.completionTimes.set(key, time);
        for (const item of read.fixed ?? []) this.standaloneResults.set(item.resultId, item);
      }
      return new Response(read.body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    } catch {
      return operationError(new EvaluationError('report_unavailable', 503));
    }
  }

  // An invalid binding still occupies a strategy. Include it in read-only
  // overviews only, never in detail, control, or regrade target resolution.
  private executions(parent: Entry, includeInvalid = false) {
    const entries: ExecutionEntry[] = [];
    for (const row of this.jobs?.executions(parent.id) ?? []) {
      const { execution_id, batch_id, original, source_digest, plan_digest, strategy } = row;
      if (!executionPattern.test(execution_id)) continue;
      const invalidLink = relative(parent.path, original) !== '' || source_digest !== parent.managed?.frozen_digest;
      if (invalidLink && !includeInvalid) continue;
      entries.push({ parent, invalidLink, id: execution_id, path: this.jobs!.batchPath(execution_id), label: row.label, managed: row,
        roundId: parent.roundId, link: { execution_id, batch_id, original, source_digest, plan_digest, strategy } });
    }
    return entries;
  }

  private executionOptions(parent: Entry, plan?: Plan) {
    let issue: string | undefined;
    const availableStrategies: Strategy[] = [];
    if (plan) {
      try {
        issue = executionIssue(plan);
        if (!issue && !this.jobs?.available) issue = messages.evaluation_unavailable;
        if (!issue && !this.jobs?.executionModel(plan)) issue = messages.execution_model;
        if (!issue && this.jobs) {
          for (const id of strategyIds) if (!this.jobs.hasStrategy(parent.id, id)) availableStrategies.push(id);
        }
      } catch { issue = unavailable; }
    }
    return { datasetLabel: datasetLabel(parent), availableStrategies, issue };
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

  private standaloneEntries(managed: Entry[]) {
    return managed.filter(entry => !entry.roundId).flatMap(parent => this.executions(parent));
  }

  private async results(observation?: string) {
    if (this.jobs?.available) await this.jobs.retryGrades();
    const parents = this.managedEntries();
    return this.report({ catalogRevision: this.catalogRevision, catalog: this.jobs?.resultRounds() ?? [], parents,
      allocations: this.jobs?.allocations() ?? [], executions: parents.flatMap(parent => this.executions(parent, true)),
      times: [...this.completionTimes], known: [...this.standaloneResults.values()] }, observation);
  }

  private async roundOverview(resultId: string, observation?: string) {
    if (this.jobs?.available) await this.jobs.retryGrades();
    const allocation = uuidPattern.test(resultId) ? this.backend().allocation(resultId) : undefined;
    const parents = new Map(this.managedEntries().map(parent => [parent.id, parent]));
    const batches = (allocation?.batches ?? [{ batchId: resultId }]).map(({ batchId }) => {
      const parent = parents.get(batchId);
      if (!parent || parent.roundId !== allocation?.round.id) throw new EvaluationError('not_found', 404);
      const sides = this.executions(parent, true).map(entry => this.reportInput(entry, false));
      return { parent, sides };
    });
    if (!batches.length) throw new EvaluationError('batch_unavailable');
    return this.report({ resultId, allocation, batches }, observation);
  }

  private resultScope(id: string, managed: Entry[], strategy?: Strategy) {
    if (uuidPattern.test(id)) {
      const backend = this.backend();
      const allocation = backend.allocation(id);
      const { total } = allocation.round;
      const runs = backend.resultRuns(id);
      const parents = new Map(managed.map(entry => [entry.id, entry]));
      const assignments = indexAssignments([allocation]);
      if (!strategy) {
        if (runs.some(run => run.strategy)) throw new EvaluationError('invalid_request', 400);
        let assigned = 0;
        const allocations: EvaluationAllocations['allocations'] = [];
        for (const [batchId, assignment] of assignments) {
          const entry = parents.get(batchId);
          if (!entry || entry.roundId !== id) throw new EvaluationError('batch_unavailable');
          assigned += assignment.ids.length;
          const plan = roundParent(entry, assignments, total);
          if (!plan) continue;
          allocations.push({ batchId, questionIds: plan.questions.map(q => q.question_id) });
        }
        return { unstarted: { resultId: id, total, assigned, allocations } satisfies EvaluationAllocations };
      }
      const sources = runs.filter(run => run.strategy === strategy);
      if (!sources.length) throw new EvaluationError('not_found', 404);
      const grades = expectedGrades(allocation);
      let graded = 0;
      for (const { batchId, executionId } of sources) {
        const expected = grades.get(executionId);
        if (!expected) continue;
        for (const questionId of assignments.get(batchId)?.ids ?? []) if (expected.has(questionId)) graded++;
      }
      const complete = graded === total;
      const batches = sources.flatMap(({ batchId, executionId }) => {
        const parent = parents.get(batchId);
        if (!parent || parent.roundId !== id) throw new EvaluationError('batch_unavailable');
        const frozen = roundParent(parent, assignments, total);
        const entry = this.executions(parent).find(item => item.id === executionId);
        if (!frozen || !entry || entry.link.strategy !== strategy) throw new EvaluationError('batch_unavailable');
        if (preparing(entry) && !complete) return [];
        const plan = publishedPlan(entry);
        verifyExecutionSource(frozen, plan);
        return [{ entry, plan }];
      });
      return { batches, strategy, total, complete, grades };
    }
    if (!strategy) throw new EvaluationError('invalid_request', 400);
    const entry = this.standaloneEntries(managed).find(item => item.id === id);
    if (!entry) throw new EvaluationError('not_found', 404);
    const frozen = frozenPlan(entry.parent);
    const plan = publishedPlan(entry);
    verifyExecutionSource(frozen, plan);
    const source = conditions(plan).strategy;
    if (source !== strategy || !fullFixed(frozen) || frozen.dataset_total !== entry.parent.managed!.planned) {
      throw this.standaloneResults.has(id) ? new EvaluationError('batch_unavailable') : new EvaluationError('not_found', 404);
    }
    return { batches: [{ entry, plan }], strategy: source, total: plan.questions.length, complete: true };
  }

  private async result(id: string, managed: Entry[], strategy?: Strategy) {
    if (this.jobs?.available) await this.jobs.retryGrades();
    const scope = this.resultScope(id, managed, strategy);
    if (scope.unstarted) return scope.unstarted;
    const items: Item[] = [];
    const rows: EvaluationResultReport['rows'] = [];
    const versions = new Set<string>();
    for (const { entry, plan } of scope.batches) {
      const expected = scope.grades?.get(entry.id);
      const files = registeredFiles(entry);
      const batchItems: Item[] = [];
      for (const [index, question] of plan.questions.entries()) {
        if (index > 0 && index % 32 === 0) await scheduler.yield();
        const item = checkedItem(entry.path, question, files);
        if ((scope.complete || expected?.has(question.question_id)) && item.state !== 'graded') {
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
    for (const { entry, plan } of scope.batches) {
      const job = this.jobs?.regrades(entry.id).find(({ state }) => state === 'completed');
      if (!job) continue;
      const regrade = this.backend().regradeResult(job.jobId);
      if (scope.grades) {
        const assigned = new Set(plan.questions.map(question => question.question_id));
        if (regrade.rows.some(({ questionId }) => !assigned.has(questionId))) throw new EvaluationError('regrade_failed');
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
      if (action === 'preview-descriptions' && typeof batchId === 'string' && managedBatchPattern.test(batchId)) {
        const strategy = fields('action', 'batchId') ? nativeStrategy :
          fields('action', 'batchId', 'strategy') ? body.strategy : undefined;
        if (!isStrategy(strategy) || !needsDescriptions(strategy)) throw new EvaluationError('invalid_request', 400);
        const parent = this.managedEntries().find(entry => entry.id === batchId);
        if (!parent) throw new EvaluationError('not_found', 404);
        return response(await this.backend().previewDescriptions(batchId, parent.path, strategy));
      }
      const { roundId, strategies, continueIds, planId } = body;
      const validRound = typeof roundId === 'string' && (uuidPattern.test(roundId) || managedBatchPattern.test(roundId));
      if (action === 'preview-plan' && fields('action', 'roundId', 'strategies') && validRound &&
          Array.isArray(strategies) && strategies.every(isStrategy)) {
        return response(await this.backend().previewPlan({ roundId, strategies }));
      }
      if (typeof requestId !== 'string' || !uuidPattern.test(requestId)) throw new EvaluationError('invalid_request', 400);
      if (action === 'confirm-plan' && fields('action', 'roundId', 'requestId', 'previewId', 'continueIds') && validRound &&
          typeof previewId === 'string' && uuidPattern.test(previewId) && Array.isArray(continueIds) &&
          continueIds.every(id => typeof id === 'string' && executionPattern.test(id))) {
        return response(await this.backend().confirmPlan({ roundId, requestId, previewId, continueIds }), 202);
      }
      if (action === 'pause-plan' && fields('action', 'roundId', 'requestId', 'planId') && validRound &&
          typeof planId === 'string' && uuidPattern.test(planId)) {
        const jobs = this.backend();
        await jobs.ready.catch(() => {});
        return response(jobs.pausePlan(roundId, planId, requestId), 202);
      }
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
        if (action === 'add-execution' && isStrategy(body.strategy)) {
          const strategy = body.strategy;
          const keys = ['action', 'batchId', 'requestId', 'strategy'];
          const selection = needsDescriptions(strategy)
            ? fields(...keys, 'previewId') && typeof previewId === 'string' && uuidPattern.test(previewId) && { strategy, previewId }
            : fields(...keys) && { strategy };
          if (!selection) throw new EvaluationError('invalid_request', 400);
          const jobs = this.backend();
          await jobs.ready;
          return response(await jobs.addExecution(batchId, requestId, () => {
            try {
              const plan = checkedPlan(parent, registeredFiles(parent));
              return { plan, original: realpathSync.native(parent.path) };
            } catch { throw new EvaluationError('batch_unavailable'); }
          }, selection), 202);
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
              publishedPlan(entry, files);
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
          try { publishedPlan(entry); }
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
    const token = request.headers.get(observationHeader);
    const observation = token && uuidPattern.test(token) ? token : undefined;
    if (view.kind === 'results') return this.results(observation).catch(operationError);
    if (view.kind === 'round-overview') return this.roundOverview(view.id, observation).catch(operationError);
    const managed = this.managedEntries();
    if (view.kind === 'result') {
      return this.result(view.id, managed, view.strategy).then((result) => response(result),
        (error) => operationError(error instanceof EvaluationError ? error : new EvaluationError('batch_unavailable')));
    }
    if (view.kind === 'result-regrade') {
      try { return response(this.resultRegrade(view.id, managed, view.strategy)); }
      catch (error) { return operationError(error instanceof EvaluationError ? error : new EvaluationError('regrade_failed')); }
    }
    if (view.kind === 'batches') return this.report({ configured: this.configured, list: managed }, observation);
    const parent = managed.find(({ id }) => id === view.id);
    const notFound = () => response({ code: 'not_found', message: '未找到该评测批次或题目。' }, 404);
    if (!parent) return notFound();
    let plan: Plan | undefined;
    let allocation: BatchSource['allocation'];
    try {
      if (parent.roundId) allocation = this.backend().allocation(parent.roundId);
      if (!preparing(parent) && (view.kind === 'executions' || view.kind === 'overview')) {
        plan = view.kind === 'executions' ? verifiedBatchPlan({ parent, allocation }) : frozenPlan(parent);
      }
    } catch (error) { return operationError(error); }
    if (view.kind === 'executions') return response(this.executionList(parent, plan));
    if (view.kind === 'overview') {
      const options = this.executionOptions(parent, plan);
      const sides = this.executions(parent, true).map(entry => this.reportInput(entry));
      if (!plan && !sides.length) return response({ ...options, entries: [], observedAt: new Date().toISOString() } satisfies EvaluationOverview);
      return this.report({ parent, allocation, options, sides }, observation);
    }
    if (view.kind === 'compare') {
      const options = this.executions(parent);
      const left = options.find(e => e.id === view.left), right = options.find(e => e.id === view.right);
      if (!left || !right) return notFound();
      return this.report({ parent, allocation, ...this.reportInput(left), compare: this.reportInput(right), basis: view.basis }, observation);
    }
    const entry = this.executions(parent).find(e => e.id === view.executionId);
    if (!entry) return notFound();
    if (view.kind === 'report') {
      return this.report({ parent, allocation, ...this.reportInput(entry) }, observation);
    }
    return this.report({ parent, allocation, entry, questionId: view.questionId }, observation);
  }
}
