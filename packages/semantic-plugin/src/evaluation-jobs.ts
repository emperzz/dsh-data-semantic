import { join, relative } from 'node:path';
import { Worker } from 'node:worker_threads';
import { type readPlan, verifySourceInventory } from '../../semantic-eval/src/batch.ts';
import { DshModelBindingError } from '../../semantic-eval/src/dsh-model.ts';
import { matchesModelReference } from '../../semantic-eval/src/model-gateway.ts';
import { isStrategy, type StrategySelection } from '../../semantic-eval/src/strategies.ts';
import { managedEvaluationConfig } from './evaluation-config.ts';
import { EvaluationControl, EvaluationError, messages, openEvaluationRoot, verifyPreview, type EvaluationPair, type JobRecord,
  type PreviewInput, type Strategy } from './evaluation-control.ts';
import { controlReviews, reviewJobs, type ReviewRequest } from './evaluation-reviews.ts';
import { EvaluationRounds, type EvaluationSampling } from './evaluation-rounds.ts';
import { planRequest } from './evaluation-plan.ts';

import { DshEvaluationModels } from './evaluation-dsh-models.ts';
import type { EvaluationHostRequest } from './evaluation-answer-rpc.ts';
import type { EvaluationExecutionPreview, PlanSelection, PlanConfirmation, ReviewTarget } from './evaluation-api.ts';

type WorkerOptions = { catalogRoot?: string; schemaDir?: string; worker?: URL; sqliteWorker?: URL; dshModels?: Pick<DshEvaluationModels, 'prepare' | 'answer'> & Partial<Pick<DshEvaluationModels, 'options' | 'review'>> };
type Reads = {
  review: { input: ReviewRequest; output: { groupId: string } };
  'preview-plan': { input: PlanSelection; output: import('./evaluation-api.ts').PlanPreview };
  'confirm-plan': { input: PlanConfirmation; output: { planId: string; roundId: string } };
  'retry-grades': { input: undefined; output: { pending: boolean } };
  'preview-execution': { input: { batchId: string; original: string; strategy: Strategy; previewId?: string }; output: EvaluationExecutionPreview };
  preview: { input: PreviewInput; output: ReturnType<EvaluationControl['issuePreview']> };
  'sample-preview': { input: EvaluationPair; output: ReturnType<EvaluationRounds['preview']> };
  sampling: { input: EvaluationPair; output: EvaluationSampling };
};
export type EvaluationReadRequest = { [Kind in keyof Reads]: { kind: Kind; id: number; input: Reads[Kind]['input'] } }[keyof Reads];
type ReadResult = Reads[keyof Reads]['output'];
type Reply = EvaluationHostRequest | { kind: 'ready'; pendingGrades: boolean } |
  ({ kind: 'read'; id: number; data?: ReadResult } & Partial<Pick<EvaluationError, 'code' | 'status' | 'changedFields'>>);

export class EvaluationJobs {
  private control?: EvaluationControl;
  private readonly rounds!: EvaluationRounds;
  private worker?: Worker;
  private nextRead = 0;
  private readonly reviewing = new Set<Extract<EvaluationHostRequest, { kind: 'review-question' }>>();
  private pending = new Map<number, PromiseWithResolvers<ReadResult>>();
  private online = false;
  private pendingGrades = false;
  readonly startupError?: EvaluationError;
  readonly ready: Promise<void>;
  private readonly models?: WorkerOptions['dshModels'];
  private readonly file: string;
  private readonly home: string;

  constructor(file: string, home: string, options: WorkerOptions = {}) {
    this.models = options.dshModels;
    this.file = file;
    this.home = home;
    const ready = Promise.withResolvers<void>();
    this.ready = ready.promise;
    // Startup failure is reported through the evaluation route.
    void this.ready.catch(() => {});
    try {
      const root = openEvaluationRoot(managedEvaluationConfig(file, home).runRoot);
      this.control = new EvaluationControl(root);
      this.rounds = new EvaluationRounds(this.control);
      const worker = new Worker(options.worker ?? new URL('./evaluation-worker.ts', import.meta.url), {
        workerData: { file, home, root, catalogRoot: options.catalogRoot, schemaDir: options.schemaDir, sqliteWorker: options.sqliteWorker?.href,
          hostBindsDispatch: options.dshModels instanceof DshEvaluationModels },
      });
      this.worker = worker;
      const offline = () => {
        this.online = false;
        const error = new EvaluationError('evaluation_unavailable', 503);
        ready.reject(error);
        for (const reply of this.pending.values()) reply.reject(error);
        this.pending.clear();
      };
      worker.on('error', offline);
      worker.on('exit', offline);
      worker.on('message', (reply: Reply) => {
        if (reply.kind === 'resolve-model' || reply.kind === 'answer-question' || reply.kind === 'review-question') {
          void this.serveHostRequest(reply, options.dshModels);
          return;
        }
        if (reply.kind === 'ready') {
          this.pendingGrades = reply.pendingGrades;
          this.online = true;
          ready.resolve();
        } else {
          const request = this.pending.get(reply.id);
          this.pending.delete(reply.id);
          if (reply.data) request?.resolve(reply.data);
          else {
            const code = reply.code ?? 'evaluation_unavailable';
            request?.reject(new EvaluationError(code, reply.status ?? 503, reply.changedFields));
          }
        }
        if (!this.pending.size && this.worker === worker) worker.unref();
      });
    } catch (error) {
      this.startupError = error instanceof EvaluationError ? error : new EvaluationError('evaluation_unavailable', 503);
      ready.reject(this.startupError);
    }
  }

  private async serveHostRequest(request: EvaluationHostRequest, models: WorkerOptions['dshModels']) {
    const { port, model } = request;
    const controller = new AbortController();
    if (request.kind === 'review-question') this.reviewing.add(request);
    port.once('close', () => {
      if (request.kind === 'review-question') this.reviewing.delete(request);
      controller.abort();
    });
    try {
      const result = request.kind === 'resolve-model'
        ? (await models?.prepare(model, controller.signal))?.model
        : request.kind === 'review-question' ? await models?.review?.(request.input, model, controller.signal)
        : await models?.answer(request.input, model, request.identity, controller.signal);
      port.postMessage(result ?? null);
    } catch (error) {
      port.postMessage(request.kind === 'review-question'
        ? { error: error instanceof DshModelBindingError ? error.code : 'review_failed' }
        : null);
    } finally {
      port.close();
    }
  }

  private store() {
    if (!this.control) throw new EvaluationError('evaluation_unavailable', 503);
    return this.control;
  }

  private consumer() {
    if (!this.online || !this.worker) throw new EvaluationError('evaluation_unavailable', 503);
    return this.worker;
  }

  config() {
    try {
      const config = managedEvaluationConfig(this.file, this.home);
      if (relative(this.store().root, config.runRoot) !== '') throw new Error('Evaluation root changed');
      return config;
    } catch {
      throw new EvaluationError('evaluation_unavailable', 503);
    }
  }

  private async read<Kind extends keyof Reads>(kind: Kind, input: Reads[Kind]['input']) {
    await this.ready;
    const worker = this.consumer();
    const id = ++this.nextRead;
    const result = Promise.withResolvers<ReadResult>();
    this.pending.set(id, result);
    worker.ref();
    worker.postMessage({ kind, id, input });
    return result.promise as Promise<Reads[Kind]['output']>;
  }

  preview(input: PreviewInput) { return this.read('preview', input); }
  previewExecution(batchId: string, strategy: Strategy) {
    if (!isStrategy(strategy)) throw new EvaluationError('invalid_request', 400);
    return this.read('preview-execution', { batchId, original: this.batchPath(batchId), strategy });
  }
  samplePreview(pair: EvaluationPair) { return this.read('sample-preview', pair); }
  previewPlan(selection: PlanSelection) { return this.read('preview-plan', selection); }
  async confirmPlan(command: PlanConfirmation) {
    // Receipts outlive the consumer. Only a new admission needs the worker.
    const { requestId, roundId, previewId: planId } = command;
    const accepted = () => this.store().receiptId(requestId, planRequest(command));
    if (accepted()) return { roundId, planId };
    try { return await this.read('confirm-plan', command); }
    catch (error) {
      if (accepted()) return { roundId, planId };
      throw error;
    }
  }
  plans(roundId: string) { return this.rounds.plans(roundId); }
  pausePlan(roundId: string, planId: string, requestId: string) {
    const control = this.store();
    const input = JSON.stringify(['pause-plan', roundId, planId]);
    return control.transaction(() => {
      if (control.replay(requestId, input)) return { roundId, planId };
      this.consumer();
      const [plan] = this.rounds.plans(roundId, planId);
      if (!plan) throw new EvaluationError('not_found', 404);
      let paused = false;
      for (const item of plan.items) {
        const active = control.activeModel(item.executionId);
        if (active?.id !== item.jobId || control.waitingPause(item.executionId)) continue;
        control.pause(active, paused ? undefined : { requestId, input });
        paused = true;
      }
      if (!paused) throw new EvaluationError('conflict', 409);
      return { roundId, planId };
    });
  }
  async retryGrades() {
    if (this.online && this.pendingGrades) {
      this.pendingGrades = (await this.read('retry-grades', undefined)).pending;
    }
  }

  async sampling(pair: EvaluationPair) {
    await this.retryGrades();
    return this.read('sampling', pair);
  }
  round(id: string) { this.store(); return this.rounds.round(id); }
  roundId(batchId: string) { this.store(); return this.rounds.roundId(batchId); }
  resultRounds() { return this.control ? this.rounds.resultRounds() : []; }
  allocations() { return this.control ? this.rounds.allocations() : []; }
  allocation(id: string) { this.store(); return this.rounds.allocation(id); }
  setBatchSize(pair: EvaluationPair, batchSize: number) {
    const config = this.config();
    if (!config.datasets.has(pair.datasetId) || !config.models.has(pair.modelId)) throw new EvaluationError('unknown_option', 404);
    return this.rounds.setBatchSize(pair, batchSize);
  }

  create(previewId: string, requestId: string) { return this.accept('create', previewId, requestId); }

  async sampleConfirm(previewId: string, requestId: string) {
    const control = this.store();
    const existing = control.replay(requestId, JSON.stringify(['sample-confirm', previewId]));
    if (existing) return this.receipt(existing);
    this.consumer();
    const preview = control.preview(previewId);
    if (!preview.sampling) throw new EvaluationError('invalid_request', 400);
    const { dataset } = verifyPreview(this.config(), preview);
    try { await verifySourceInventory({ dataset: dataset.datasetFile, dbRoot: dataset.dbRoot }, preview.source); }
    catch {
      const replay = control.replay(requestId, JSON.stringify(['sample-confirm', previewId]));
      if (replay) return this.receipt(replay);
      throw new EvaluationError('preview_stale', 409);
    }
    return this.accept('sample-confirm', previewId, requestId);
  }

  private accept(action: 'create' | 'sample-confirm', previewId: string, requestId: string) {
    const control = this.store();
    const input = JSON.stringify([action, previewId]);
    const existing = control.replay(requestId, input);
    if (existing) return this.receipt(existing);
    const worker = this.consumer();
    const job = control.transaction(() => {
      const existing = control.replay(requestId, input);
      if (existing) return existing;
      const preview = control.preview(previewId);
      if (!!preview.sampling !== (action === 'sample-confirm')) throw new EvaluationError('invalid_request', 400);
      const { dataset, model } = verifyPreview(this.config(), preview);
      const batchId = 'batch-' + crypto.randomUUID();
      const job = control.insertJob(batchId, action, preview, { requestId, input });
      control.db.prepare(
        "INSERT INTO batches(id, label, planned, model_id, model_label, model, state, revision, latest_job, frozen_digest) VALUES (?, ?, ?, ?, ?, ?, 'preparing', 1, ?, '')",
      ).run(batchId, dataset.label + ' · ' + model.label, preview.questionIds.length, model.id, model.label, JSON.stringify(preview.model), job.id);
      if (preview.sampling) this.rounds.allocate(preview, batchId);
      return job;
    });
    worker.postMessage({ kind: 'wake' });
    return this.receipt(job);
  }

  executions(batchId: string) { return this.store().executions(batchId); }

  hasStrategy(batchId: string, strategy: Strategy) { return this.store().hasStrategy(batchId, strategy); }

  executionModel(plan: Pick<ReturnType<typeof readPlan>, 'model'>) {
    return [...this.config().models.values()].find(model => matchesModelReference(model.descriptor, plan.model));
  }

  async addExecution(batchId: string, requestId: string, { strategy, previewId }: StrategySelection) {
    if (!isStrategy(strategy) || !previewId) throw new EvaluationError('invalid_request', 400);
    const control = this.store();
    const input = JSON.stringify(['add-execution', batchId, strategy, previewId]);
    const prior = control.replay(requestId, input);
    if (prior) return this.receipt(prior);
    const worker = this.consumer();
    if (control.hasStrategy(batchId, strategy)) throw new EvaluationError('strategy_exists', 409);
    const original = this.batchPath(batchId);
    await this.read('preview-execution', { batchId, original, strategy, previewId });
    const job = control.transaction(() => {
      const existing = control.replay(requestId, input);
      if (existing) return existing;
      const target = control.executionTarget(previewId, batchId, strategy);
      const model = this.executionModel(target);
      if (!model) throw new EvaluationError('execution_model');
      return control.reserveExecution(batchId, strategy, original, target.sourceDigest, model, target, { requestId, input });
    });
    worker.postMessage({ kind: 'wake' });
    return this.receipt(job);
  }

  change(action: 'start' | 'pause' | 'resume', batchId: string, revision: number, requestId: string) {
    const control = this.store();
    const input = JSON.stringify([action, batchId, revision]);
    const job = control.transaction(() => {
      const existing = control.replay(requestId, input);
      if (existing) return existing;
      this.consumer();
      const batch = control.batch(batchId);
      if (!batch) throw new EvaluationError('not_found', 404);
      if (batch.revision !== revision) throw new EvaluationError('conflict', 409);
      const retryPreparation = action === 'resume' && batch.state === 'prepare_failed' && batch.frozen_digest !== null;
      if (batch.frozen_digest !== null && !retryPreparation) throw new EvaluationError('execution_required', 409);
      const active = control.activeModel(batchId);
      if (action === 'pause') {
        if (!active || !['queued', 'running'].includes(batch.state)) throw new EvaluationError('conflict', 409);
        return control.pause(active, { requestId, input });
      }
      const allowed = action === 'start' ? ['ready'] : ['paused', 'interrupted', 'blocked', 'completed_with_failures'];
      if (active || (!retryPreparation && !allowed.includes(batch.state)) || !batch.retryable) throw new EvaluationError('conflict', 409);
      const preparation = retryPreparation && control.db.prepare("SELECT input FROM jobs WHERE batch_id = ? AND action IN ('create', 'sample-confirm')")
        .get(batchId) as { input: string } | undefined;
      if (retryPreparation && !preparation) throw new EvaluationError('prepare_failed');
      const started = control.insertJob(batchId, action, preparation ? JSON.parse(preparation.input) : {}, { requestId, input });
      control.updateBatch(batchId, preparation ? 'preparing' : 'queued', null, started.id);
      return started;
    });
    if (job.state === 'queued' && this.online) this.consumer().postMessage({ kind: 'wake' });
    return this.receipt(job);
  }

  async review(modelId: string, targets: ReviewTarget[], requestId: string, onlyMissing = false) {
    const receipt = JSON.stringify([onlyMissing ? 'review-missing' : 'review', modelId, targets]);
    if (this.store().receiptId(requestId, receipt)) return { groupId: requestId };
    const choice = (await this.models?.options?.())?.find(option => option.id === modelId);
    if (!choice || !this.models?.review) throw new EvaluationError('model_unavailable');
    const { model } = await this.models.prepare(choice.descriptor).catch(() => { throw new EvaluationError('model_unavailable'); });
    return this.read('review', { requestId, targets, receipt, onlyMissing, model, modelLabel: choice.label });
  }

  reviews() {
    const jobs = reviewJobs(this.store());
    for (const job of jobs) {
      if (job.state === 'running') job.activeQuestionIds = [...this.reviewing]
        .filter(request => request.jobId === job.jobId).map(request => request.questionId);
    }
    return jobs;
  }

  changeReviews(action: 'pause-review' | 'resume-review', groupId: string, requestId: string, jobId?: string) {
    const worker = this.consumer();
    const result = controlReviews(this.store(), action, groupId, requestId, jobId);
    if (action === 'resume-review') worker.postMessage({ kind: 'wake' });
    return result;
  }

  private identity(job: JobRecord) {
    const link = this.store().execution(job.batch_id);
    return link ? { batchId: link.batch_id, executionId: job.batch_id } : { batchId: job.batch_id };
  }

  receipt(job: JobRecord) {
    return { jobId: job.id, ...this.identity(job), action: job.action, state: job.state,
      revision: this.store().batch(job.batch_id)?.revision ?? null };
  }

  job(id: string) {
    const job = this.store().job(id);
    if (!job || String(job.action) === 'regrade') return;
    return { ...this.receipt(job), ...(job.reason && { code: job.reason, message: messages[job.reason] }) };
  }

  batches() {
    return this.store().batches();
  }

  get available() { return this.online; }
  get busy() {
    // Once the worker exits, only startup recovery can settle these rows.
    return this.online && !!this.control?.db.prepare("SELECT 1 FROM jobs WHERE state IN ('queued', 'running') LIMIT 1").get();
  }

  batchPath(id: string) {
    return join(this.store().root, 'batches', id);
  }

  async close() {
    this.online = false;
    const worker = this.worker;
    this.worker = undefined;
    if (worker && worker.threadId !== -1) {
      worker.ref();
      const exited = new Promise<void>((resolve) => worker.once('exit', () => resolve()));
      worker.postMessage({ kind: 'stop' });
      await exited;
    }
    this.control?.close();
    this.control = undefined;
  }
}
