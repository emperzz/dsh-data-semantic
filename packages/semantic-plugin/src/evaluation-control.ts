import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { hasCurrentEvaluationSchema, evaluationSchema } from './evaluation-schema.ts';
import { verifyBatchSource, type BatchSource } from '../../semantic-eval/src/batch.ts';
import type { AnswerContainerIdentity } from '../../semantic-eval/src/container.ts';
import { snapshotCheckLabels } from '../../semantic-eval/src/report.ts';
import { strategyIds, type Strategy } from '../../semantic-eval/src/strategies.ts';
import { matchesModelReference, type DshModelDescriptor } from '../../semantic-eval/src/model-gateway.ts';
import type { EvaluationModel, managedEvaluationConfig } from './evaluation-config.ts';
import type { PlanTicket } from './evaluation-plan.ts';

export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
export const managedBatchPattern = new RegExp('^batch-' + uuidPattern.source.slice(1), 'u');
export const executionPattern = new RegExp('^exec-' + uuidPattern.source.slice(1), 'u');
export type { Strategy };
export type ExecutionLink = { strategy: Strategy; execution_id: string; batch_id: string; original: string; source_digest: string; plan_digest: string | null };
export type EvaluationPair = { datasetId: string; modelId: string };
export type PreviewInput = EvaluationPair & { questionIds: number[] };
export type SamplingAllocation = { scope: string; settingsRevision: number; previous: string | null;
  assigned: number; order?: number[] };
export type PreviewData = PreviewInput & { source: BatchSource; model: DshModelDescriptor; sampling?: SamplingAllocation };
export type ExecutionTarget = {
  batchId: string; sourceDigest: string; strategy: Strategy;
  model: DshModelDescriptor; image: { id: string; tag: string };
};
export type EvaluationAction = 'create' | 'add-execution' | 'sample-confirm' | 'start' | 'pause' | 'resume' | 'review';
export type JobState = 'queued' | 'running' | 'completed' | 'failed' | 'paused' | 'interrupted';
export type BatchState = 'frozen' | 'preparing' | 'ready' | 'prepare_failed' | 'queued' | 'running' | 'pause_requested' |
  'paused' | 'completed' | 'completed_with_failures' | 'interrupted' | 'blocked';

export const messages = {
  ...snapshotCheckLabels,
  unsupported_store: '不支持旧版或损坏的评测记录。请保留原运行目录，使用新的空运行目录。',
  unverified_execution: '无法核实原批次的题单、策略或运行契约。',
  execution_model: '没有登记与该批次匹配的 DSH 模型。',
  strategy_exists: '该批次已有此策略，请选择已有执行。',
  execution_required: '请先选择批次中的策略执行。',
  invalid_request: '评测请求参数无效。',
  invalid_source: '题号无效，或题集与候选库无法完整读取。请核对题号和正式工作台中的数据集下载状态。',
  unknown_option: '未找到所选数据集或模型配置。',
  preview_expired: '预检已过期，请重新预检。',
  preview_stale: '题集、候选库或模型配置已发生变化，请重新预检。',
  plan_stale: '计划目标、已有成果或运行条件已变化。请重新预检评测计划。已保存的工作不会重做。',
  sampling_stale: '抽样设置或分配进度已发生变化，请重新预检。',
  sampling_complete: '全部题目已分配，请使用已有批次执行评测。',
  sampling_pending: '上一批题单尚未冻结，请先完成批次准备。',
  sampling_prepare_failed: '抽样批次尚未完整发布。请检查原配置和磁盘，再继续原批次。',
  evaluation_unavailable: '评测后台不可用，请检查宿主配置和运行目录。',
  report_unavailable: '评测报告服务暂时不可用，请稍后刷新。',
  not_found: '未找到该评测批次或作业。',
  conflict: '该操作已提交，或批次状态已变化。请刷新后重试。',
  image_unavailable: '当前答题环境不可用，请按 README 检查本地评测环境后重试。',
  retired_image: '上次答题已中断，可继续原执行。已保存的答卷无需重答。',
  prepare_failed: '批次尚未完整发布。请检查配置和磁盘，重新预检并创建。',
  writer_busy: 'CLI 或另一进程正在写入此批次。等待写入结束后继续。',
  round_model_mismatch: '校验时的 DSH 模型设置与冻结配置不符。恢复原设置后可重新预检或继续运行。',
  execution_unavailable: '执行已保留，暂时无法核实所属批次或执行记录。请恢复原目录后继续此执行。',
  runtime_mismatch: '当前模型、指令或评分版本与批次计划不符。请恢复原配置和版本后继续。',
  snapshot_mismatch: '批次 SQLite 快照缺失或与计划不符。请恢复原位快照。',
  material_mismatch: '无法准备或核验临时只读答题资料，请检查运行目录后继续。',
  material_source: '请核对受管数据集的候选库和原生说明，确保数据库内容与批次快照一致。',
  execution_stale: '批次、策略或运行条件已变化，请重新预检所选策略。',
  maintenance_source: '无法核实本批次的原始题集，请检查受管题集。使用 C 时还需核对维护授权记录。缺少题集摘要时需新建批次。',
  semantic_source: '无法读取或校验本实例的 Semantic 知识，请检查知识目录、文档及目录校验结果。',
  semantic_unsettled: 'Semantic 知识正在写入或存在待结算变更，请完成结算后重新预检。',
  semantic_private: 'Semantic 知识仍有题集、参考答案或来源标记，请核查评测用的知识内容。',
  semantic_empty: '本实例没有可用的已发布 Semantic 知识，请先维护知识。',
  semantic_image: '策略 C 的答题环境不可用，请按 README 检查本地评测环境后重试。',
  answers_pending: '已补评分。其余题目需要另行继续答题。',
  material_empty: '没有可用的原生说明，无法使用 B 答题。',
  snapshot_volume_unavailable: '无法准备 Docker 本地答题快照。请检查 Docker Linux 引擎、卷和剩余空间后继续。',
  model_unavailable: '所选模型凭据不可用，请检查该模型的宿主凭据配置。',
  orphan_unconfirmed: '无法确认原答题容器已停止，请检查宿主 Docker 后继续。',
  process_interrupted: '宿主已中断执行。检查进度后可显式继续。',
  run_failed: '部分题目遇到基础设施故障，详情见逐题尝试。',
  batch_unavailable: '批次缺失、尚未发布，或记录格式不受支持。',
  frozen_batch_unavailable: '无法核验所属批次的冻结题单，请恢复原题单后刷新。',
  review_stale: '所选答卷已有新的复核结论，请重新预览剩余范围。',
  review_failed: '复核未完成，请核对复核模型、数据与查询条件后继续。',
  review_pausing: '正在等待已领取的复核题目结束。',
} as const;
export type EvaluationCode = keyof typeof messages;
const modelFields = {
  provider: '供应商', name: '模型', contextWindow: '上下文窗口', maxTokens: '输出上限',
  reasoningEffort: '推理强度', retryPolicy: '重试策略', settingsFingerprint: '供应商或模型专属设置',
};
type ModelField = keyof typeof modelFields;

export class EvaluationError extends Error {
  readonly code: EvaluationCode;
  readonly status: number;
  readonly changedFields?: ModelField[];

  constructor(code: EvaluationCode, status = 422, changedFields?: ModelField[]) {
    super((changedFields?.length ? changedFields.map(key => modelFields[key]).join('、') + '已变化。' : '') + messages[code]);
    this.code = code;
    this.status = status;
    this.changedFields = changedFields;
  }

  static modelMismatch(model: DshModelDescriptor, expected: DshModelDescriptor) {
    return new EvaluationError('round_model_mismatch', 409, (Object.keys(modelFields) as ModelField[])
      .filter(key => JSON.stringify(model[key]) !== JSON.stringify(expected[key])));
  }
}

export type BatchRecord = {
  // NULL denotes an execution. An empty digest reserves a new, unpublished plan.
  frozen_digest: string | null;
  has_active_execution?: number;
  id: string; label: string; state: BatchState; revision: number; planned: number;
  model_id: string; model_label: string; model: string;
  active_question: number | string | null; latest_job: string; reason: EvaluationCode | null; retryable: number;
};
export type JobRecord = {
  id: string; batch_id: string; action: EvaluationAction; state: JobState;
  input: string; reason: EvaluationCode | null; output: string | null;
};
type PreviewRecord = { data: string; expires: number };
type Receipt = { input: string; job_id: string };
type CommandReceipt = { requestId: string; input: string };

export function openEvaluationRoot(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (relative(realpathSync.native(path), path) !== '') throw new Error('Invalid evaluation root');
  return realpathSync.native(path);
}

export function verifyPreview(config: ReturnType<typeof managedEvaluationConfig>, data: PreviewData) {
  const dataset = config.datasets.get(data.datasetId);
  const model = config.models.get(data.modelId);
  try {
    if (!dataset || !model || !matchesModelReference(model.descriptor, data.model)) throw new Error();
    verifyBatchSource({ dataset: dataset.datasetFile, dbRoot: dataset.dbRoot }, data.source);
    return { dataset, model };
  } catch {
    throw new EvaluationError('preview_stale');
  }
}

// Check before enabling WAL, installing tables, or starting recovery.
export function checkEvaluationStore(root: string) {
  const file = join(root, 'control.sqlite');
  function checkEmpty() {
    if (existsSync(join(root, 'batch.json')) || ['batches', 'regrades'].some(name =>
      existsSync(join(root, name)) && readdirSync(join(root, name)).length)) throw new EvaluationError('unsupported_store');
  }
  if (!existsSync(file)) return checkEmpty();
  // A clean WAL-mode database opened read-only may still create sidecars.
  // Use the live SQLite reader when a journal exists so committed WAL frames are visible.
  const uri = pathToFileURL(file);
  if (!existsSync(file + '-wal') && !existsSync(file + '-journal')) uri.search = 'mode=ro&immutable=1';
  const db = new DatabaseSync(uri.href, { readOnly: true });
  try {
    if (!db.prepare('SELECT 1 FROM main.sqlite_schema LIMIT 1').get()) return checkEmpty();
    if (!hasCurrentEvaluationSchema(db)) throw new EvaluationError('unsupported_store');
    const unbound = db.prepare(`SELECT 1 FROM batches b LEFT JOIN execution_links e ON b.id = e.execution_id
      LEFT JOIN batches parent ON parent.id = e.batch_id
      WHERE (b.frozen_digest IS NULL AND (e.strategy IS NULL OR e.strategy NOT IN (${strategyIds.map(() => '?').join(',')})
        OR parent.frozen_digest IS NULL OR parent.frozen_digest != e.source_digest))
        OR (b.frozen_digest IS NOT NULL AND e.execution_id IS NOT NULL) LIMIT 1`).get(...strategyIds);
    const repeated = db.prepare(`SELECT 1 FROM execution_links e JOIN batches b ON b.id = e.execution_id
      WHERE b.state != 'prepare_failed' GROUP BY e.batch_id, e.strategy HAVING COUNT(*) > 1 LIMIT 1`).get();
    const duplicateScope = db.prepare('SELECT 1 FROM sample_rounds GROUP BY scope HAVING COUNT(*) > 1 LIMIT 1').get();
    if (unbound || repeated || duplicateScope) throw new EvaluationError('unsupported_store');
  } catch (error) {
    // SQLITE_ERROR, SQLITE_CORRUPT and SQLITE_NOTADB. Leave I/O and lock failures retryable.
    const code = ((error as { errcode?: number }).errcode ?? 0) & 0xff;
    if ([1, 11, 26].includes(code)) throw new EvaluationError('unsupported_store');
    throw error;
  } finally { db.close(); }
}

export class EvaluationControl {
  readonly db: DatabaseSync;
  readonly root: string;

  constructor(root: string) {
    this.root = root;
    checkEvaluationStore(root);
    this.db = new DatabaseSync(join(root, 'control.sqlite'));
    try {
      this.db.exec('PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL');
      this.transaction(() => this.db.exec(evaluationSchema));
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  transaction<T>(action: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  batch(id: string) {
    return this.db.prepare('SELECT * FROM batches WHERE id = ?').get(id) as BatchRecord | undefined;
  }

  batches() {
    return this.db.prepare(`SELECT b.*, b.id IN (
      SELECT e.batch_id FROM execution_links e JOIN batches child ON child.id = e.execution_id
      WHERE child.state IN ('preparing', 'queued', 'running', 'pause_requested')
    ) AS has_active_execution FROM batches b
      WHERE b.id NOT IN (SELECT execution_id FROM execution_links) ORDER BY b.rowid DESC`).all() as BatchRecord[];
  }

  execution(id: string) {
    return this.db.prepare('SELECT * FROM execution_links WHERE execution_id = ?').get(id) as ExecutionLink | undefined;
  }

  executions(batchId: string) {
    return this.db.prepare('SELECT b.*, e.* FROM execution_links e JOIN batches b ON b.id = e.execution_id ' +
      'WHERE e.batch_id = ? ORDER BY b.rowid').all(batchId) as (BatchRecord & ExecutionLink)[];
  }

  hasStrategy(batchId: string, strategy: Strategy) {
    return !!this.db.prepare(`SELECT 1 FROM execution_links e JOIN batches b ON b.id = e.execution_id
      WHERE e.batch_id = ? AND b.state <> 'prepare_failed' AND e.strategy = ? LIMIT 1`).get(batchId, strategy);
  }

  job(id: string) {
    return this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as JobRecord | undefined;
  }

  unsettled() {
    return this.db.prepare("SELECT * FROM jobs WHERE state IN ('queued', 'running') AND action != 'pause' ORDER BY rowid")
      .all() as JobRecord[];
  }

  updateBatch(id: string, state: BatchState, reason: EvaluationCode | null = null, latestJob?: string, retryable?: boolean) {
    this.db.prepare('UPDATE batches SET state = ?, reason = ?, revision = revision + 1, ' +
      "active_question = CASE WHEN ? = 'pause_requested' THEN active_question END, " +
      'latest_job = COALESCE(?, latest_job), retryable = COALESCE(?, retryable) WHERE id = ?')
      .run(state, reason, state, latestJob ?? null, retryable === undefined ? null : Number(retryable), id);
  }

  updateJob(id: string, state: JobState, reason: EvaluationCode | null = null, output?: object) {
    this.db.prepare('UPDATE jobs SET state = ?, reason = ?, output = ? WHERE id = ?')
      .run(state, reason, output ? JSON.stringify(output) : null, id);
  }

  issuePreview(data: PreviewData) {
    return { ...this.savePreview(data), planned: data.questionIds.length, candidateDatabases: data.source.files.length };
  }

  savePreview(data: PreviewData | ExecutionTarget | PlanTicket) {
    const previewId = randomUUID();
    const now = Date.now();
    const expires = now + 10 * 60 * 1000;
    this.transaction(() => {
      this.db.prepare('DELETE FROM previews WHERE expires <= ?').run(now);
      this.db.prepare('INSERT INTO previews VALUES (?, ?, ?)').run(previewId, JSON.stringify(data), expires);
    });
    return { previewId, expiresAt: new Date(expires).toISOString() };
  }

  private storedPreview(id: string): PreviewData | ExecutionTarget | PlanTicket {
    const row = this.db.prepare('SELECT * FROM previews WHERE id = ?').get(id) as PreviewRecord | undefined;
    if (!row || row.expires <= Date.now()) throw new EvaluationError('preview_expired', 409);
    return JSON.parse(row.data);
  }

  planTicket(id: string) {
    const data = this.storedPreview(id);
    if (!('kind' in data) || data.kind !== 'round-plan') throw new EvaluationError('invalid_request', 400);
    return data;
  }

  preview(id: string) {
    const data = this.storedPreview(id);
    if (!('questionIds' in data)) throw new EvaluationError('invalid_request', 400);
    return data;
  }

  executionTarget(id: string, batchId: string, strategy: Strategy) {
    const data = this.storedPreview(id);
    if (!('strategy' in data) || data.batchId !== batchId || data.strategy !== strategy) throw new EvaluationError('execution_stale', 409);
    return data;
  }

  receiptId(requestId: string, input: string) {
    const record = this.db.prepare('SELECT input, job_id FROM receipts WHERE id = ?').get(requestId) as Receipt | undefined;
    if (!record) return;
    if (record.input !== input) throw new EvaluationError('conflict', 409);
    return record.job_id;
  }

  replay(requestId: string, input: string) {
    const id = this.receiptId(requestId, input);
    return id ? this.job(id) : undefined;
  }

  insertJob(batchId: string, action: EvaluationAction, data: object, receipt?: CommandReceipt, state: JobState = 'queued') {
    const id = randomUUID();
    this.db.prepare('INSERT INTO jobs(id, batch_id, action, state, input) VALUES (?, ?, ?, ?, ?)')
      .run(id, batchId, action, state, JSON.stringify(data));
    if (receipt) this.db.prepare('INSERT INTO receipts VALUES (?, ?, ?)').run(receipt.requestId, receipt.input, id);
    return this.job(id)!;
  }

  // Both entry points call this inside the transaction that reserves the strategy.
  reserveExecution(batchId: string, strategy: Strategy, original: string, digest: string, model: EvaluationModel,
    data: object, receipt?: CommandReceipt) {
    const parent = this.batch(batchId);
    if (parent?.state !== 'frozen' || parent.frozen_digest !== digest) throw new EvaluationError('unverified_execution');
    if (this.hasStrategy(batchId, strategy)) throw new EvaluationError('strategy_exists', 409);
    const id = 'exec-' + randomUUID();
    const job = this.insertJob(id, 'add-execution', data, receipt);
    this.db.prepare(
      "INSERT INTO batches(id, label, planned, model_id, model_label, model, state, revision, latest_job) VALUES (?, ?, ?, ?, ?, ?, 'preparing', 1, ?)",
    ).run(id, '策略 ' + strategy, parent.planned, model.id, model.label, JSON.stringify(model.descriptor), job.id);
    this.db.prepare('INSERT INTO execution_links(execution_id, batch_id, original, source_digest, strategy) VALUES (?, ?, ?, ?, ?)')
      .run(id, batchId, original, digest, strategy);
    return job;
  }

  pause(active: Pick<JobRecord, 'id' | 'batch_id' | 'state'>, receipt?: CommandReceipt) {
    const queued = active.state === 'queued';
    const pause = this.insertJob(active.batch_id, 'pause', {}, receipt, queued ? 'completed' : 'running');
    if (queued) this.updateJob(active.id, 'paused');
    // A plan may already have a queued start behind an unpublished preparation.
    // Its preparation settles the execution state after it publishes.
    if (this.batch(active.batch_id)?.state !== 'preparing') {
      this.updateBatch(active.batch_id, queued ? 'paused' : 'pause_requested', null, pause.id);
    }
    return pause;
  }

  claim() {
    return this.transaction(() => {
      const job = this.db.prepare("SELECT * FROM jobs WHERE state = 'queued' ORDER BY rowid LIMIT 1").get() as JobRecord | undefined;
      if (job) this.db.prepare("UPDATE jobs SET state='running' WHERE id=?").run(job.id);
      return job;
    });
  }

  activeModel(batchId: string) {
    return this.db.prepare("SELECT id, batch_id, state FROM jobs WHERE batch_id = ? AND action IN ('sample-confirm', 'start', 'resume') AND state IN ('queued', 'running')")
      .get(batchId) as Pick<JobRecord, 'id' | 'batch_id' | 'state'> | undefined;
  }

  waitingPause(batchId: string) {
    return this.db.prepare("SELECT * FROM jobs WHERE batch_id = ? AND action = 'pause' AND state = 'running'")
      .get(batchId) as JobRecord | undefined;
  }

  // Only the consumer holding the execution lock changes the set. Pause and
  // admission share a transaction boundary across the host and worker.
  admitQuestion(batchId: string, ids: number[]) {
    return this.transaction(() => {
      const batch = this.batch(batchId);
      if (!batch || batch.state === 'pause_requested') return false;
      if (batch.state === 'queued') this.updateBatch(batchId, 'running');
      this.setActiveQuestions(batchId, ids);
      return true;
    });
  }

  setActiveQuestions(batchId: string, ids: number[]) {
    // SQLite preserves the original scalar for one active question.
    this.db.prepare('UPDATE batches SET active_question = ? WHERE id = ?')
      .run(ids.length > 1 ? JSON.stringify(ids) : ids[0] ?? null, batchId);
  }

  containers(batchId: string): AnswerContainerIdentity[] {
    const row = this.db.prepare('SELECT data FROM containers WHERE batch_id = ?').get(batchId) as { data: string } | undefined;
    if (!row) return [];
    const data = JSON.parse(row.data);
    const identities: AnswerContainerIdentity[] = Array.isArray(data) ? data : [data];
    const tokens = new Set(identities.map(item => item.token));
    if (!identities.length || tokens.size !== identities.length || identities.some(item => !item.token)) {
      throw new EvaluationError('orphan_unconfirmed');
    }
    return identities;
  }

  rememberContainer(batchId: string, identity: AnswerContainerIdentity) {
    const active = this.containers(batchId);
    if (active.some(item => item.token === identity.token)) throw new EvaluationError('orphan_unconfirmed');
    this.db.prepare('INSERT INTO containers VALUES (?, ?) ON CONFLICT(batch_id) DO UPDATE SET data = excluded.data')
      .run(batchId, JSON.stringify([...active, identity]));
  }

  forgetContainer(batchId: string, identity: AnswerContainerIdentity) {
    const remaining = this.containers(batchId).filter(item => item.token !== identity.token);
    if (remaining.length) this.db.prepare('UPDATE containers SET data = ? WHERE batch_id = ?').run(JSON.stringify(remaining), batchId);
    else this.db.prepare('DELETE FROM containers WHERE batch_id = ?').run(batchId);
  }

  close() {
    this.db.close();
  }
}
