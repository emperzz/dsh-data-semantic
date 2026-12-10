import { closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, type Stats } from 'node:fs';
import { dirname, isAbsolute, join, normalize, parse, relative, sep } from 'node:path';
import { batchSnapshotDirectory, matchesSnapshotMapping, readItem, readPlan, savedPredictionIds,
  type BatchFiles } from '../../semantic-eval/src/batch.ts';
import { isRecord, parseJson } from '../../semantic-eval/src/bird.ts';
import { outcomeLabels, projectAttempts, projectEvidence, projectReport, publicStageLabels, reportReason } from '../../semantic-eval/src/report.ts';
import type { EvaluationBatch, EvaluationBatches, EvaluationEvidence, EvaluationOptions, EvaluationQuestion, EvaluationReport } from './evaluation-api.ts';
import { EvaluationError, managedBatchPattern, uuidPattern, type BatchRecord } from './evaluation-control.ts';
import type { EvaluationJobs } from './evaluation-jobs.ts';

const batchIdPattern = /^legacy-[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const stamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u;
const discoveryId = /^[0-9a-f]{32}:[^/\\:\0]+\/[^/\\:\0]+\.sqlite$/u;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const unavailable = '批次缺失、尚未发布，或记录格式不受支持。';
const moved = '批次位置与原快照映射不匹配。';
const toolNames = new Set(['list_sqlite_databases', 'get_sqlite_schema', 'query_sqlite', 'submit_answer']);
const toolStatuses = new Set(['completed', 'failed', 'error', 'rejected', 'cancelled', 'aborted', 'interrupted', 'pending', 'running']);
const secretKey = /(?:authorization|credential|api[_-]?key|password|secret|access[_-]?token|private[_-]?paths?|upstream[_-]?response)/iu;

type Plan = ReturnType<typeof readPlan>;
type Item = ReturnType<typeof readItem>;
type Entry = { id: string; label: string; path: string; identity?: Stats; managed?: BatchRecord; roundId?: string };
type View = { kind: 'batches' } | { kind: 'report'; id: string } | { kind: 'question'; id: string; questionId: number };
class LocationMismatch extends Error {}

function response(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

function query(request: Request): View | undefined {
  if (request.method !== 'GET') return undefined;
  const params = new URL(request.url).searchParams;
  const kind = params.get('view');
  if (kind === 'batches' && params.size === 1) return { kind };
  const id = params.get('batchId');
  if (!id || !validBatchId(id)) return undefined;
  if (kind === 'report' && params.size === 2) return { kind, id };
  const questionId = params.get('questionId');
  if (kind === 'question' && params.size === 3 && questionId && /^(0|[1-9][0-9]*)$/u.test(questionId) &&
      Number.isSafeInteger(Number(questionId))) return { kind, id, questionId: Number(questionId) };
}

function validBatchId(id: string) {
  return batchIdPattern.test(id) || managedBatchPattern.test(id);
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

function sameFile(left: Stats, right: Stats) {
  return left.dev === right.dev && left.ino === right.ino;
}

function readJson(path: string, boundary: string) {
  checkParents(path, boundary);
  const before = pathType(path, false);
  const fd = openSync(path, 'r');
  try {
    if (!sameFile(before, fstatSync(fd)) || !sameFile(before, pathType(path, false))) throw new Error('Record replaced');
    return parseJson(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(fd)));
  } finally {
    closeSync(fd);
  }
}

function localPath(value: unknown): string {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0') ||
      (process.platform === 'win32' && !/^[A-Za-z]:[\\/]$/u.test(parse(value).root))) throw new Error('Invalid local path');
  const path = normalize(value);
  return path === parse(path).root ? path : path.replace(/[\\/]+$/u, '');
}

export function evaluationRegistry(file: string) {
  const path = localPath(file);
  const value = readJson(path, parse(path).root);
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.legacyBatches)) throw new Error('Invalid registry');
  const entries = new Map<string, Entry>();
  const paths = new Set<string>();
  for (const entry of value.legacyBatches) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !batchIdPattern.test(entry.id) ||
        typeof entry.label !== 'string' || !entry.label.trim() || entries.has(entry.id)) throw new Error('Invalid registration');
    const path = localPath(entry.path);
    let identity: Stats | undefined;
    let canonical = path;
    try {
      checkParents(path, parse(path).root);
      identity = pathType(path, true);
      canonical = realpathSync.native(path);
    } catch { /* The registered location stays visible if it cannot currently be read. */ }
    const key = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
    if (paths.has(key)) throw new Error('Duplicate registration');
    paths.add(key);
    entries.set(entry.id, { id: entry.id, label: entry.label.trim(), path, identity });
  }
  return entries;
}

export function registeredFiles(entry: Entry): BatchFiles {
  const root = entry.path;
  const checkRoot = () => {
    checkParents(root, parse(root).root);
    const identity = pathType(root, true);
    if (entry.identity && !sameFile(identity, entry.identity)) throw new Error('Batch replaced');
    entry.identity ??= identity;
  };
  const check = (path: string) => {
    const inside = relative(root, path);
    if (!inside || inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)) throw new Error('Invalid record boundary');
    checkRoot();
  };
  return {
    json: (path) => {
      check(path);
      const value = readJson(path, root);
      if (path.endsWith('results.json') ? !Array.isArray(value) : !isRecord(value)) throw new Error('Invalid published record');
      checkRoot();
      return value;
    },
    attempts: (path) => {
      check(path);
      checkParents(path, root);
      pathType(path, true);
      const names = readdirSync(path);
      checkRoot();
      return names;
    },
  };
}

function checkedPlan(entry: Entry, files: BatchFiles): Plan {
  const plan = readPlan(entry.path, files);
  if (!stamp.test(plan.created_at)) throw new Error('Invalid plan timestamp');
  const snapshot = batchSnapshotDirectory(realpathSync.native(entry.path), plan);
  if (plan.format_version === 1) {
    try { pathType(snapshot, true); } catch (error) { if (!missing(error)) throw error; }
  }
  // The frozen mapping binds the original location even when the databases are offline.
  if (!matchesSnapshotMapping(snapshot, plan)) throw new LocationMismatch();
  return plan;
}

const resultStatuses = new Set([
  'correct', 'missing_submission', 'invalid_submission', 'abstained', 'unknown_database', 'wrong_database', 'result_mismatch',
  'prediction_sql_error', 'reference_sql_error', 'timeout', 'resource_limit', 'infrastructure_error',
]);
function checkedItem(root: string, question: Plan['questions'][number], files: BatchFiles) {
  const item = readItem(root, question, files);
  const { result, attempts } = item;
  if (result && (!resultStatuses.has(result.status) || ![0, 1, null].includes(result.ex) ||
      result.target_db_id !== question.db_id || ('stage' in result && !Object.hasOwn(publicStageLabels, result.stage)))) {
    throw new Error('Invalid result');
  }
  for (const { start, end } of attempts) {
    if (!['answer', 'score'].includes(start.kind) || typeof start.at !== 'string' || !stamp.test(start.at) ||
        (end && (!['scored', 'interrupted', 'model_error', 'host_error'].includes(end.status) ||
        !['answer', 'score'].includes(end.stage) || typeof end.at !== 'string' || !stamp.test(end.at)))) throw new Error('Invalid attempt');
  }
  return item;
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
  const redact = textProjection([entry.path, plan.source.dataset, plan.source.databases, plan.model.endpoint ?? ''],
    [answer, ...attempts.map(({ end }) => end)]);
  const allowedId = (value: unknown) => typeof value === 'string' && discoveryId.test(value) ? value : undefined;
  function evidence(value: Record<string, unknown> | undefined): EvaluationEvidence {
    const { tools, usage } = projectEvidence(value);
    const validation = isRecord(value?.sql_validation) ? value.sql_validation.status : undefined;
    const diagnostic = typeof validation === 'string' ? new Map([
      ['not_executed', '当前会话没有成功试查相同数据库上的原样 SQL。'],
      ['unknown_database', '提交的数据库 ID 不在答题目录中。'],
      ['sql_error', '预测 SQL 未通过试查。'],
      ['infrastructure_error', 'SQL 验证遇到基础设施故障。'],
      ['timeout', '预测 SQL 验证超时。'],
      ['resource_limit', '预测 SQL 验证超过资源上限。'],
    ]).get(validation) : undefined;
    return { usage, diagnostic, tools: tools.map((call) => {
      const args: Record<string, string | number> = {};
      if (typeof call.name === 'string' && toolNames.has(call.name) && isRecord(call.arguments)) {
        const database = allowedId(call.arguments.database_id);
        const sql = redact(call.arguments.sql, true);
        if (database) args.database_id = database;
        if (sql !== undefined && call.name === 'query_sqlite') args.sql = sql;
        if (typeof call.arguments.max_rows === 'number' && call.name === 'query_sqlite') args.max_rows = call.arguments.max_rows;
      }
      return {
        name: typeof call.name === 'string' && toolNames.has(call.name) ? call.name : '其他工具',
        status: typeof call.status === 'string' && toolStatuses.has(call.status) ? call.status : undefined,
        ...(Object.keys(args).length && { arguments: args }),
      };
    }) };
  }

  const [row] = projectReport([item], plan.snapshot).rows;
  const predicted = answer?.submission;
  const target = plan.snapshot.find(({ db_id }) => db_id === question.db_id);
  return {
    batchId: entry.id, question: {
      ...row, text: redact(question.question) ?? '', referenceSql: redact(question.SQL, true) ?? '',
      targetDiscoveryId: allowedId(target?.database_id),
    },
    attempts: projectAttempts(attempts).map((attempt, index) => {
      const end = attempts[index].end;
      return { ...attempt, ...(end?.evidence && { evidence: evidence(end.evidence) }), text: redact(end?.text) };
    }),
    answer: answer && {
      ...evidence(answer.evidence), text: redact(answer.text),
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
  return entry.managed?.state === 'preparing' || (!!entry.roundId && entry.managed?.state === 'prepare_failed');
}

function metadata(entry: Entry, plan?: Plan): EvaluationBatch {
  const batch = entry.managed;
  const value: EvaluationBatch = { batchId: entry.id, label: entry.label, origin: batch ? 'web' : 'cli',
    availability: plan || preparing(entry) ? 'available' : 'unavailable',
    createdAt: plan?.created_at, planned: plan?.questions.length ?? batch?.planned, roundId: entry.roundId };
  if (batch) {
    const actions: NonNullable<EvaluationBatch['actions']> = [];
    if (batch.state === 'ready') actions.push('start');
    if (batch.state === 'queued' || batch.state === 'running') actions.push('pause');
    if (batch.retryable && ['paused', 'interrupted', 'blocked', 'completed_with_failures'].includes(batch.state)) actions.push('resume');
    if (entry.roundId && batch.state === 'prepare_failed' && batch.retryable) actions.push('resume');
    Object.assign(value, { controlState: batch.state, revision: batch.revision, actions, modelLabel: batch.model_label,
      activeQuestionId: batch.active_question ?? undefined, latestJobId: batch.latest_job });
  }
  return value;
}

function operationError(error: unknown) {
  const failure = error instanceof EvaluationError ? error : new EvaluationError('evaluation_unavailable', 503);
  return response({ code: failure.code, message: failure.message }, failure.status);
}

export class EvaluationReader {
  private entries?: Map<string, Entry>;
  private readonly configured: boolean;
  private readonly jobs?: EvaluationJobs;

  constructor(config?: string, jobs?: EvaluationJobs) {
    this.jobs = jobs;
    this.configured = config !== undefined && config !== '';
    try { this.entries = this.configured ? evaluationRegistry(config!) : new Map(); }
    catch { /* Keep configuration errors local to the evaluation endpoint. */ }
  }

  private managedEntries() {
    try {
      return (this.jobs?.batches() ?? []).map((managed): Entry => ({
        id: managed.id, label: managed.label, managed, path: this.jobs!.batchPath(managed.id), roundId: this.jobs!.roundId(managed.id),
      }));
    } catch { return []; }
  }

  private backend() {
    if (!this.jobs || !this.entries) throw new EvaluationError('evaluation_unavailable', 503);
    return this.jobs;
  }

  async operate(request: Request) {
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
      if (typeof requestId !== 'string' || !uuidPattern.test(requestId)) throw new EvaluationError('invalid_request', 400);
      if ((action === 'create' || action === 'sample-confirm') && fields('action', 'previewId', 'requestId') &&
          typeof previewId === 'string' && uuidPattern.test(previewId)) {
        const jobs = this.backend();
        await jobs.ready.catch(() => {});
        const receipt = action === 'create' ? jobs.create(previewId, requestId) : await jobs.sampleConfirm(previewId, requestId);
        return response(receipt, 202);
      }
      if (typeof batchId === 'string' && validBatchId(batchId)) {
        if ((action === 'start' || action === 'pause' || action === 'resume') &&
            fields('action', 'batchId', 'expectedRevision', 'requestId') &&
            typeof expectedRevision === 'number' && Number.isSafeInteger(expectedRevision) && expectedRevision > 0) {
          const jobs = this.backend();
          await jobs.ready.catch(() => {});
          return response(jobs.change(action, batchId, expectedRevision, requestId), 202);
        }
        if (action === 'regrade' && fields('action', 'batchId', 'requestId')) {
          const jobs = this.backend();
          await jobs.ready.catch(() => {});
          return response(jobs.regrade(batchId, requestId, () => {
            const entry = this.entries?.get(batchId) ?? this.managedEntries().find(({ id }) => id === batchId);
            if (!entry) throw new EvaluationError('not_found', 404);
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
        if (!this.entries) throw new EvaluationError('evaluation_unavailable', 503);
        const config = this.jobs?.config();
        return response({
          configured: this.configured, available: this.jobs?.available ?? false,
          datasets: [...(config?.datasets.values() ?? [])].map(({ id, label }) => ({ id, label })),
          models: [...(config?.models.values() ?? [])].map(({ id, label, descriptor }) => ({ id, label, protocol: descriptor.protocol })),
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
        return response(this.backend().round(id));
      }
      if (kind === 'job' || kind === 'regrade') {
        const id = params.get('jobId');
        const questionId = params.get('questionId');
        if (!id || !uuidPattern.test(id) || (params.size !== 2 &&
            !(kind === 'regrade' && params.size === 3 && questionId && /^(0|[1-9][0-9]*)$/u.test(questionId) &&
              Number.isSafeInteger(Number(questionId))))) throw new EvaluationError('invalid_request', 400);
        const backend = this.backend();
        if (kind === 'job') {
          const job = backend.job(id);
          if (!job) throw new EvaluationError('not_found', 404);
          return response(job);
        }
        const result = backend.regradeResult(id);
        if (questionId === null) return response(result);
        const rows = result.rows.filter(({ questionId: id }) => id === Number(questionId));
        if (!rows.length) throw new EvaluationError('not_found', 404);
        return response({ ...result, rows });
      }
    } catch (error) { return operationError(error); }
  }

  fetch(request: Request) {
    const control = this.controlView(request);
    if (control) return control;
    const view = query(request);
    if (!view) return response({ code: 'invalid_request', message: '评测查询无效。' }, 400);
    const entries = this.entries;
    if (!entries) return response({ code: 'evaluation_unavailable', message: '无法读取评测配置，请检查配置后重载实例。' }, 503);
    const managed = this.managedEntries();
    if (view.kind === 'batches') {
      const batches: EvaluationBatch[] = [...managed, ...entries.values()].map((entry) => {
        if (preparing(entry)) return metadata(entry);
        try { return metadata(entry, checkedPlan(entry, registeredFiles(entry))); }
        catch (error) {
          return { ...metadata(entry), availability: 'unavailable',
            message: error instanceof LocationMismatch ? moved : unavailable };
        }
      });
      return response({ configured: this.configured, batches, observedAt: new Date().toISOString() } satisfies EvaluationBatches);
    }
    const entry = entries.get(view.id) ?? managed.find(({ id }) => id === view.id);
    const notFound = () => response({ code: 'not_found', message: '未找到该评测批次或题目。' }, 404);
    if (!entry) return notFound();
    if (view.kind === 'report' && preparing(entry)) {
      return response({ batch: metadata(entry), ...projectReport([], []), observedAt: new Date().toISOString() } satisfies EvaluationReport);
    }
    try {
      const files = registeredFiles(entry);
      const plan = checkedPlan(entry, files);
      if (view.kind === 'report') {
        const items = plan.questions.map((question) => checkedItem(entry.path, question, files));
        const batch = metadata(entry, plan);
        if (this.jobs) {
          try { batch.regrades = this.jobs.regrades(batch.batchId); } catch { /* Archived report remains available. */ }
          if (this.jobs.available && items.some(({ answer }) => answer)) (batch.actions ??= []).push('regrade');
        }
        return response({ batch, ...projectReport(items, plan.snapshot),
          observedAt: new Date().toISOString() } satisfies EvaluationReport);
      }
      const question = plan.questions.find(({ question_id }) => question_id === view.questionId);
      return question ? response(questionView(entry, plan, checkedItem(entry.path, question, files))) : notFound();
    } catch (error) {
      return response({ code: 'batch_unavailable', message: error instanceof LocationMismatch ? moved : unavailable }, 422);
    }
  }
}
