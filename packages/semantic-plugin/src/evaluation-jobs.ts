import { join, relative } from 'node:path';
import { Worker } from 'node:worker_threads';
import { managedEvaluationConfig } from './evaluation-config.ts';
import { EvaluationControl, EvaluationError, messages, openEvaluationRoot, verifyPreview, type JobRecord, type PreviewInput } from './evaluation-control.ts';
import { readPublishedRegrade, type RegradeInput } from './evaluation-regrade.ts';

type WorkerOptions = { worker?: URL; sqliteWorker?: URL };
type PreviewResult = ReturnType<EvaluationControl['issuePreview']>;
type Reply = { kind: 'ready' } | { kind: 'preview'; id: number; data?: PreviewResult; code?: keyof typeof messages };

export class EvaluationJobs {
  private control?: EvaluationControl;
  private worker?: Worker;
  private nextPreview = 0;
  private pending = new Map<number, PromiseWithResolvers<PreviewResult>>();
  private online = false;
  readonly ready: Promise<void>;
  private readonly file: string;
  private readonly home: string;

  constructor(file: string, home: string, options: WorkerOptions = {}) {
    this.file = file;
    this.home = home;
    const ready = Promise.withResolvers<void>();
    this.ready = ready.promise;
    // Startup failure is reported through the evaluation route.
    void this.ready.catch(() => {});
    try {
      const root = openEvaluationRoot(managedEvaluationConfig(file, home).runRoot);
      this.control = new EvaluationControl(root);
      const worker = new Worker(options.worker ?? new URL('./evaluation-worker.ts', import.meta.url), {
        workerData: { file, home, root, sqliteWorker: options.sqliteWorker?.href },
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
        if (reply.kind === 'ready') {
          this.online = true;
          ready.resolve();
        } else {
          const request = this.pending.get(reply.id);
          this.pending.delete(reply.id);
          if (reply.data) request?.resolve(reply.data);
          else {
            const code = reply.code ?? 'evaluation_unavailable';
            request?.reject(new EvaluationError(code, code === 'unknown_option' ? 404 : code === 'evaluation_unavailable' ? 503 : 422));
          }
        }
        if (!this.pending.size && this.worker === worker) worker.unref();
      });
    } catch {
      ready.reject(new EvaluationError('evaluation_unavailable', 503));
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

  async preview(input: PreviewInput) {
    await this.ready;
    const worker = this.consumer();
    const id = ++this.nextPreview;
    const result = Promise.withResolvers<PreviewResult>();
    this.pending.set(id, result);
    worker.ref();
    worker.postMessage({ kind: 'preview', id, input });
    return result.promise;
  }

  create(previewId: string, requestId: string) {
    const control = this.store();
    const input = JSON.stringify(['create', previewId]);
    const existing = control.replay(requestId, input);
    if (existing) return this.receipt(existing);
    const worker = this.consumer();
    const preview = control.preview(previewId);
    const { dataset, model } = verifyPreview(this.config(), preview);
    const job = control.transaction(() => {
      const existing = control.replay(requestId, input);
      if (existing) return existing;
      control.preview(previewId);
      const batchId = 'batch-' + crypto.randomUUID();
      const job = control.insertJob(batchId, 'create', preview, requestId, input);
      control.db.prepare(
        "INSERT INTO batches(id, label, planned, model_id, model_label, model, state, revision, latest_job) VALUES (?, ?, ?, ?, ?, ?, 'preparing', 1, ?)",
      ).run(batchId, dataset.label + ' · ' + model.label, preview.questionIds.length, model.id, model.label, JSON.stringify(model.descriptor), job.id);
      return job;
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
      const active = control.activeModel(batchId);
      if (action === 'pause') {
        if (!active || !['queued', 'running'].includes(batch.state)) throw new EvaluationError('conflict', 409);
        const queued = active.state === 'queued';
        const pause = control.insertJob(batchId, action, {}, requestId, input, queued ? 'completed' : 'running');
        if (queued) control.updateJob(active.id, 'paused');
        control.updateBatch(batchId, queued ? 'paused' : 'pause_requested', null, pause.id);
        return pause;
      }
      const allowed = action === 'start' ? ['ready'] : ['paused', 'interrupted', 'blocked', 'completed_with_failures'];
      if (active || !allowed.includes(batch.state) || !batch.retryable) throw new EvaluationError('conflict', 409);
      const started = control.insertJob(batchId, action, {}, requestId, input);
      control.updateBatch(batchId, 'queued', null, started.id);
      return started;
    });
    if (job.state === 'queued' && this.online) this.consumer().postMessage({ kind: 'wake' });
    return this.receipt(job);
  }

  regrade(batchId: string, requestId: string, source: () => RegradeInput) {
    const control = this.store();
    const input = JSON.stringify(['regrade', batchId]);
    const prior = control.replay(requestId, input);
    if (prior) return this.receipt(prior);
    const worker = this.consumer();
    const selected = source();
    if (!selected.ids.length) throw new EvaluationError('no_predictions', 409);
    const job = control.transaction(() => {
      const existing = control.replay(requestId, input);
      if (existing) return existing;
      if (control.activeRegrade(batchId)) throw new EvaluationError('conflict', 409);
      return control.insertJob(batchId, 'regrade', selected, requestId, input);
    });
    worker.postMessage({ kind: 'wake' });
    return this.receipt(job);
  }

  regradeResult(id: string) {
    const control = this.store();
    const job = control.job(id);
    if (!job || job.action !== 'regrade') throw new EvaluationError('not_found', 404);
    if (job.state !== 'completed') throw new EvaluationError('conflict', 409);
    try { return readPublishedRegrade(control.root, job.id, job.batch_id, JSON.parse(job.input)); }
    catch { throw new EvaluationError('regrade_failed'); }
  }

  receipt(job: JobRecord) {
    return { jobId: job.id, batchId: job.batch_id, action: job.action, state: job.state,
      revision: this.store().batch(job.batch_id)?.revision ?? null };
  }

  job(id: string) {
    const job = this.store().job(id);
    if (!job) return;
    return { ...this.receipt(job), ...(job.reason && { code: job.reason, message: messages[job.reason] }),
      ...(job.output && { result: { regradeId: job.id, counts: JSON.parse(job.output) as ReturnType<typeof readPublishedRegrade>['counts'] } }),
    };
  }

  batches() {
    return this.store().batches();
  }

  get available() { return this.online; }

  regrades(batchId: string) {
    return this.store().regrades(batchId);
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
