import { mkdirSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import { BatchExecutionError, batchRuntime, createBatch, inspectBatchSource, readBatch, reconcilePublishedAttempts,
  regradeBatch, runBatch, verifyBatchSnapshot } from '../../semantic-eval/src/batch.ts';
import { answerInContainer, identifyAnswerContainer, localAnswerImage, retireAnswerContainer } from '../../semantic-eval/src/container.ts';
import { modelFromCredential } from '../../semantic-eval/src/model-gateway.ts';
import { configureEvaluationSQLiteWorker } from '../../semantic-eval/src/run.ts';
import { scoreAnswer } from '../../semantic-eval/src/single.ts';
import { managedEvaluationConfig } from './evaluation-config.ts';
import { evaluationRegistry, registeredFiles } from './evaluation-host.ts';
import { readPublishedRegrade, type RegradeInput } from './evaluation-regrade.ts';
import { EvaluationControl, EvaluationError, verifyPreview, type BatchState, type EvaluationCode, type JobRecord, type JobState,
  type PreviewData, type PreviewInput } from './evaluation-control.ts';

export function serveEvaluationWorker({
  image = localAnswerImage, answer = answerInContainer, score = scoreAnswer, recoverContainer = retireAnswerContainer, regrade = regradeBatch,
  identifyContainer = identifyAnswerContainer,
} = {}) {
  type Request = { kind: 'wake' | 'stop' } | { kind: 'preview'; id: number; input: PreviewInput };
  const port = parentPort!;
  const { file, home, root, sqliteWorker } = workerData as { file: string; home: string; root: string; sqliteWorker?: string };
  if (sqliteWorker) configureEvaluationSQLiteWorker(new URL(sqliteWorker));

  // The separate SQLite lock is held for the consumer's entire lifetime, including recovery.
  const lock = new DatabaseSync(join(root, '.consumer.sqlite'));
  lock.exec('BEGIN EXCLUSIVE');
  const control = new EvaluationControl(root);
  let pumping = false;
  let stopping = false;
  let initializing = true;
  let closed = false;
  const previews = new Set<Promise<void>>();

  function config() {
    let current;
    try { current = managedEvaluationConfig(file, home); }
    catch { throw new EvaluationError('evaluation_unavailable', 503); }
    if (relative(root, current.runRoot) !== '') throw new EvaluationError('evaluation_unavailable', 503);
    return current;
  }

  async function preview({ id, input }: Extract<Request, { kind: 'preview' }>) {
    try {
      const current = config();
      const dataset = current.datasets.get(input.datasetId);
      const model = current.models.get(input.modelId);
      if (!dataset || !model) throw new EvaluationError('unknown_option', 404);
      const source = await inspectBatchSource({ dataset: dataset.datasetFile, dbRoot: dataset.dbRoot, ids: input.questionIds })
        .catch(() => { throw new EvaluationError('invalid_source'); });
      const data = control.issuePreview({ ...input, source, model: model.descriptor });
      port.postMessage({ kind: 'preview', id, data });
    } catch (error) {
      port.postMessage({ kind: 'preview', id, code: error instanceof EvaluationError ? error.code : 'evaluation_unavailable' });
    }
  }

  async function prepare(job: JobRecord) {
    const data = JSON.parse(job.input) as PreviewData;
    const localImage = await image().catch(() => { throw new EvaluationError('image_unavailable'); });
    const { dataset, model } = verifyPreview(config(), data);
    const parent = join(root, 'batches');
    mkdirSync(parent, { mode: 0o700, recursive: true });
    if (relative(parent, realpathSync.native(parent)) !== '') throw new EvaluationError('prepare_failed');
    await createBatch({ run: join(parent, job.batch_id), dataset: dataset.datasetFile, dbRoot: dataset.dbRoot,
      ids: data.questionIds, model: model.descriptor, image: localImage, expectedSource: data.source, sharedRunRoot: root,
      beforePublish: () => { verifyPreview(config(), data); },
    });
  }

  function managedRun(batchId: string) {
    const run = join(root, 'batches', batchId);
    if (relative(run, realpathSync.native(run)) !== '') throw new EvaluationError('batch_unavailable');
    return run;
  }

  function finishModel(job: JobRecord, state: BatchState, jobState: JobState, code: EvaluationCode | null = null,
    { retryable = true, honorPause = false } = {}) {
    control.transaction(() => {
      const pause = control.waitingPause(job.batch_id);
      if (pause && retryable && honorPause) {
        control.updateJob(job.id, 'paused');
        control.updateJob(pause.id, 'completed');
        control.updateBatch(job.batch_id, 'paused');
        return;
      }
      control.updateJob(job.id, jobState, code);
      if (pause) control.updateJob(pause.id, jobState === 'interrupted' ? 'interrupted' : 'completed',
        jobState === 'interrupted' ? code : null);
      control.updateBatch(job.batch_id, state, code, undefined, retryable);
    });
  }

  async function retirePrevious(batchId: string, imageId: string) {
    const previous = control.container(batchId);
    if (!previous) return true;
    if (previous.image !== imageId || !await recoverContainer(previous)) return false;
    control.forgetContainer(batchId);
    return true;
  }

  async function runModel(job: JobRecord) {
    const batch = control.batch(job.batch_id)!;
    let blocked: EvaluationCode | undefined;
    try {
      const run = managedRun(batch.id);
      const runtime = batchRuntime(run);
      const selected = config().models.get(batch.model_id);
      if (!selected || JSON.stringify(runtime.model) !== batch.model || JSON.stringify(selected.descriptor) !== batch.model) {
        throw new EvaluationError('runtime_mismatch');
      }
      const outcome = await runBatch(run, async (input) => {
        if (!await retirePrevious(batch.id, runtime.image.id)) {
          blocked = 'orphan_unconfirmed';
          return { status: 'host_error', code: blocked, evidence: {} };
        }
        const local = await image().catch(() => undefined);
        if (local?.id !== runtime.image.id || local.tag !== runtime.image.tag) blocked = 'image_unavailable';
        if (blocked) return { status: 'host_error', code: blocked, evidence: {} };
        let model;
        try {
          const current = config().models.get(batch.model_id);
          if (!current || JSON.stringify(current.descriptor) !== batch.model) {
            blocked = 'runtime_mismatch';
            return { status: 'host_error', code: blocked, evidence: {} };
          }
          model = modelFromCredential(current.descriptor, current.credential);
        } catch {
          blocked = 'model_unavailable';
          return { status: 'host_error', code: blocked, evidence: {} };
        }
        const identity = await identifyContainer(runtime.image.id).catch(() => undefined);
        if (!identity) {
          blocked = 'image_unavailable';
          return { status: 'host_error', code: blocked, evidence: {} };
        }
        control.rememberContainer(batch.id, identity);
        const outcome = await answer(input, model, fetch, runtime.image.id, identity);
        if (!await retirePrevious(batch.id, runtime.image.id)) {
          blocked = 'orphan_unconfirmed';
          return { status: 'host_error', code: blocked, evidence: {} };
        }
        return outcome;
      }, {
        ordinaryHome: home,
        score,
        beforeQuestion: (questionId) => !stopping && !blocked && control.admitQuestion(batch.id, questionId),
      });
      const items = readBatch(run).items;
      const pending = items.some(({ result }) => result === undefined);
      const failures = outcome.failures > 0 || items.some(({ result }) => result?.ex === null);
      if (blocked) return finishModel(job, 'blocked', 'failed', blocked);
      if (pending && stopping) return finishModel(job, 'interrupted', 'interrupted', 'process_interrupted', { honorPause: true });
      finishModel(job, failures || pending ? 'completed_with_failures' : 'completed',
        failures || pending ? 'failed' : 'completed', failures || pending ? 'run_failed' : null, { retryable: pending, honorPause: true });
    } catch (error) {
      const code = error instanceof EvaluationError || error instanceof BatchExecutionError ? error.code : 'run_failed';
      finishModel(job, 'blocked', 'failed', code);
    }
  }

  function finishPreparation(job: JobRecord, reason: EvaluationCode | null) {
    control.transaction(() => {
      control.updateJob(job.id, reason ? 'failed' : 'completed', reason);
      control.updateBatch(job.batch_id, reason ? 'prepare_failed' : 'ready', reason);
    });
  }

  function finishRegrade(job: JobRecord) {
    const { counts } = readPublishedRegrade(root, job.id, job.batch_id, JSON.parse(job.input));
    control.updateJob(job.id, 'completed', null, counts);
  }

  async function runRegrade(job: JobRecord) {
    try {
      const input = JSON.parse(job.input) as RegradeInput;
      const entry = control.batch(job.batch_id)
        ? { id: job.batch_id, path: managedRun(job.batch_id), label: '' }
        : evaluationRegistry(file).get(job.batch_id);
      if (!entry || relative(entry.path, input.source) !== '') throw new EvaluationError('batch_unavailable');
      const regrades = join(root, 'regrades');
      mkdirSync(regrades, { recursive: true, mode: 0o700 });
      if (relative(regrades, realpathSync.native(regrades)) !== '') throw new EvaluationError('regrade_failed');
      await regrade(input.source, join(regrades, job.id), { questionIds: input.ids, files: registeredFiles(entry) });
      finishRegrade(job);
    } catch (error) {
      const code = error instanceof EvaluationError || error instanceof BatchExecutionError ? error.code : 'regrade_failed';
      control.updateJob(job.id, 'failed', code);
    }
  }

  async function recover() {
    for (const job of control.unsettled()) {
      if (job.action === 'regrade') {
        try { finishRegrade(job); }
        catch { control.updateJob(job.id, 'failed', 'regrade_failed'); }
      } else if (job.action === 'create') {
        try {
          const run = managedRun(job.batch_id);
          const data = JSON.parse(job.input) as PreviewData;
          const { plan } = readBatch(run);
          const runtime = batchRuntime(run);
          if (JSON.stringify(runtime.model) !== JSON.stringify(data.model) || plan.source.dataset !== data.source.dataset ||
              plan.source.databases !== data.source.dbRoot ||
              (data.source.snapshotId && (plan.format_version !== 2 || plan.snapshot_id !== data.source.snapshotId)) ||
              JSON.stringify(plan.questions.map(({ question_id }) => question_id)) !== JSON.stringify(data.questionIds)) throw new Error();
          await verifyBatchSnapshot(run);
          finishPreparation(job, null);
        } catch {
          finishPreparation(job, 'prepare_failed');
        }
      } else {
        let scored: ReturnType<typeof reconcilePublishedAttempts>;
        try { scored = reconcilePublishedAttempts(managedRun(job.batch_id)); } catch { /* Preserve unreadable or busy records. */ }
        if (scored) {
          const failed = scored.failures;
          finishModel(job, failed ? 'completed_with_failures' : 'completed', failed ? 'failed' : 'completed', failed ? 'run_failed' : null, { retryable: false });
        } else {
          finishModel(job, 'interrupted', 'interrupted', 'process_interrupted');
        }
      }
    }
  }

  async function pump() {
    if (pumping || stopping) return;
    pumping = true;
    try {
      for (let job = control.claim(); job && !stopping; job = stopping ? undefined : control.claim()) {
        if (job.action === 'regrade') {
          await runRegrade(job);
          continue;
        }
        if (job.action !== 'create') {
          await runModel(job);
          continue;
        }
        try {
          await prepare(job);
          finishPreparation(job, null);
        } catch (error) {
          const reason = error instanceof EvaluationError ? error.code : 'prepare_failed';
          finishPreparation(job, reason);
        }
      }
    } finally {
      pumping = false;
      finish();
    }
  }

  function finish() {
    if (stopping && !initializing && !pumping && !previews.size && !closed) {
      closed = true;
      control.close();
      lock.close();
      port.close();
    }
  }

  port.on('message', (request: Request) => {
    if (request.kind === 'stop') {
      stopping = true;
      finish();
    } else if (request.kind === 'preview' && !stopping) {
      const task = preview(request);
      previews.add(task);
      void task.finally(() => { previews.delete(task); finish(); });
    } else if (request.kind === 'wake') {
      void pump();
    }
  });
  void recover().then(() => {
    initializing = false;
    if (stopping) finish();
    else port.postMessage({ kind: 'ready' });
  });
}
