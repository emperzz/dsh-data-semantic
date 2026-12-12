import { mkdirSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import { BatchExecutionError, batchRuntime, createBatch, createExecution, planDigest, inspectBatchSource, inspectRoundSource, publishedGrades, readPlan, reconcilePublishedAttempts,
  executionIssue, readBatch, regradeBatch, runBatch, verifyBatchSnapshot, verifySourceInventory } from '../../semantic-eval/src/batch.ts';
import { identifyAnswerContainer, localAnswerImage, retireAnswerContainer } from '../../semantic-eval/src/container.ts';
import { DescriptionSourceChanged, inspectDescriptions, publishDescriptions } from '../../semantic-eval/src/descriptions.ts';
import { matchesModelReference } from '../../semantic-eval/src/model-gateway.ts';
import { birdScorer, configureEvaluationSQLiteWorker } from '../../semantic-eval/src/run.ts';
import { isSnapshotCheckCode } from '../../semantic-eval/src/report.ts';
import { scoreAnswer } from '../../semantic-eval/src/single.ts';
import { managedEvaluationConfig, type EvaluationModel } from './evaluation-config.ts';
import { checkedPlan, descriptionConditions, evaluationRegistry, registeredFiles } from './evaluation-host.ts';
import { finishPublishedRegrade, type RegradeInput } from './evaluation-regrade.ts';
import { EvaluationControl, EvaluationError, verifyPreview, type BatchState, type EvaluationCode, type JobRecord, type JobState,
  type DescriptionTicket, type PreviewData } from './evaluation-control.ts';
import { requestAnswer, resolveDshModel } from './evaluation-answer-rpc.ts';
import type { EvaluationReadRequest } from './evaluation-jobs.ts';
import { EvaluationRounds, roundScope } from './evaluation-rounds.ts';

export function serveEvaluationWorker({
  image = localAnswerImage, score = scoreAnswer, recoverContainer = retireAnswerContainer, regrade = regradeBatch,
  identifyContainer = identifyAnswerContainer,
} = {}) {
  type Request = { kind: 'wake' | 'stop' } | EvaluationReadRequest;
  const port = parentPort!;
  const { file, home, root, sqliteWorker } = workerData as { file: string; home: string; root: string; sqliteWorker?: string };
  if (sqliteWorker) configureEvaluationSQLiteWorker(new URL(sqliteWorker));

  // The separate SQLite lock is held for the consumer's entire lifetime, including recovery.
  const lock = new DatabaseSync(join(root, '.consumer.sqlite'));
  lock.exec('BEGIN EXCLUSIVE');
  const control = new EvaluationControl(root);
  const rounds = new EvaluationRounds(control);
  const sources = new Map<string, PreviewData>();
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

  async function resolveModel({ descriptor }: EvaluationModel) {
    try { return await resolveDshModel(port, descriptor); }
    catch { throw new EvaluationError('model_unavailable'); }
  }

  function reconcileGrades(batchId: string) {
    let grades: number[];
    try { grades = publishedGrades(managedRun(batchId)); }
    catch { return false; }
    return control.transaction(() => {
      let changed = false;
      for (const id of grades) if (rounds.grade(batchId, id)) changed = true;
      return changed;
    });
  }

  async function descriptions({ batchId, original, previewId }: { batchId: string; original: string; previewId?: string }) {
    const current = config();
    const entry = originalEntry(batchId, original);
    const plan = checkedPlan(entry, registeredFiles(entry));
    if (executionIssue(plan)) throw new EvaluationError('unverified_execution');
    const sourceDigest = planDigest(plan);
    const dataset = [...current.datasets.values()].find(d => relative(d.dbRoot, plan.source.databases) === '');
    if (!dataset) throw new EvaluationError('material_source');
    const reference = [...current.models.values()].find(m => matchesModelReference(m.descriptor, plan.model));
    if (!reference) throw new EvaluationError('execution_model');
    const model = await resolveModel(reference);
    const local = await image().catch(() => { throw new EvaluationError('image_unavailable'); });
    if (previewId) {
      const ticket = control.descriptionTicket(previewId, batchId, sourceDigest);
      if (JSON.stringify(ticket.model) !== JSON.stringify(model) || ticket.image.id !== local.id) {
        throw new EvaluationError('material_stale', 409);
      }
      await publishDescriptions(root, dataset.dbRoot, plan.snapshot, ticket.version).catch(error => {
        if (error instanceof DescriptionSourceChanged) throw new EvaluationError('material_stale', 409);
        throw new EvaluationError('material_publish');
      });
      return { version: ticket.version };
    }
    await verifyBatchSnapshot(entry.path).catch(() => { throw new EvaluationError('snapshot_mismatch'); });
    const { preview } = await inspectDescriptions(dataset.dbRoot, plan.snapshot)
      .catch(() => { throw new EvaluationError('material_source'); });
    const ticket = control.savePreview({ batchId, sourceDigest, version: preview.version,
      usable: preview.coverage.columns[0] > 0, model, image: local });
    return { ...preview, ...ticket, conditions: descriptionConditions(plan, model, local, preview.version) };
  }

  async function read({ id, input, kind }: EvaluationReadRequest) {
    try {
      if (kind === 'preview-descriptions' || kind === 'publish-descriptions') {
        return port.postMessage({ kind: 'read', id, data: await descriptions(input) });
      }
      const current = config();
      const dataset = current.datasets.get(input.datasetId);
      const model = current.models.get(input.modelId);
      if (!dataset || !model) throw new EvaluationError('unknown_option', 404);
      const descriptor = await resolveModel(model);
      const locations = { dataset: dataset.datasetFile, dbRoot: dataset.dbRoot };
      if (kind === 'preview' && 'questionIds' in input) {
        const source = await inspectBatchSource({ ...locations, ids: input.questionIds })
          .catch(() => { throw new EvaluationError('invalid_source'); });
        return port.postMessage({ kind: 'read', id, data: control.issuePreview({ ...input, source, model: descriptor }) });
      }
      const key = JSON.stringify([input.datasetId, input.modelId]);
      let binding = sources.get(key);
      if (binding) {
        try {
          verifyPreview(current, binding);
          if (JSON.stringify(binding.model) !== JSON.stringify(descriptor)) throw new Error('DSH model changed');
          if (kind === 'sample-preview') await verifySourceInventory(locations, binding.source);
        }
        catch { sources.delete(key); binding = undefined; }
      }
      if (!binding) {
        try {
          binding = { ...input, ...await inspectRoundSource(locations), model: descriptor };
          sources.set(key, binding);
        } catch {
          if (kind !== 'sampling') throw new EvaluationError('invalid_source');
        }
      }
      const scope = binding && roundScope(binding);
      const sampling = rounds.sampling(input, scope);
      const latest = sampling.current?.latestBatch;
      const reconciled = latest && latest.graded < latest.planned &&
        ['paused', 'interrupted', 'completed_with_failures', 'blocked'].includes(latest.state) && reconcileGrades(latest.batchId);
      const data = kind === 'sampling' ? (reconciled ? rounds.sampling(input, scope) : sampling) : rounds.preview(binding!);
      port.postMessage({ kind: 'read', id, data });
    } catch (error) {
      const failure = error instanceof EvaluationError ? error : new EvaluationError('evaluation_unavailable', 503);
      port.postMessage({ kind: 'read', id, code: failure.code, status: failure.status });
    }
  }

  async function prepare(job: JobRecord) {
    const localImage = await image().catch(() => { throw new EvaluationError('image_unavailable'); });
    const current = config();
    const parent = join(root, 'batches');
    mkdirSync(parent, { mode: 0o700, recursive: true });
    if (relative(parent, realpathSync.native(parent)) !== '') throw new EvaluationError('prepare_failed');
    if (job.action === 'add-execution') {
      const link = control.execution(job.batch_id)!;
      const batch = control.batch(job.batch_id)!;
      const entry = originalEntry(link.batch_id, link.original);
      const model = current.models.get(batch.model_id);
      if (!model || !matchesModelReference(model.descriptor, JSON.parse(batch.model))) throw new EvaluationError('runtime_mismatch');
      const descriptor = await resolveModel(model);
      const ticket = JSON.parse(job.input) as Partial<DescriptionTicket>;
      if (ticket.version && (ticket.batchId !== link.batch_id || ticket.sourceDigest !== link.source_digest ||
          ticket.image?.id !== localImage.id || JSON.stringify(ticket.model) !== JSON.stringify(descriptor))) {
        throw new EvaluationError('material_stale');
      }
      await createExecution({ run: join(parent, batch.id), original: entry.path, batchId: link.batch_id,
        materialVersion: ticket.version,
        sourceDigest: link.source_digest, model: descriptor, image: localImage, files: registeredFiles(entry),
        beforePublish: plan => control.transaction(() => {
          control.db.prepare('UPDATE batches SET model = ? WHERE id = ?').run(JSON.stringify(plan.model), batch.id);
          control.db.prepare('UPDATE execution_links SET plan_digest = ? WHERE execution_id = ?').run(planDigest(plan), batch.id);
        }),
      });
      return;
    }
    let data = JSON.parse(job.input) as PreviewData;
    if (data.sampling) {
      const dataset = current.datasets.get(data.datasetId);
      const model = current.models.get(data.modelId);
      if (!dataset || !model || !matchesModelReference(model.descriptor, data.model)) throw new EvaluationError('preview_stale');
      try { verifyPreview(current, data); }
      catch {
        const { source } = await inspectRoundSource({ dataset: dataset.datasetFile, dbRoot: dataset.dbRoot })
          .catch(() => { throw new EvaluationError('preview_stale'); });
        if (roundScope({ ...data, source }) !== data.sampling.scope) throw new EvaluationError('preview_stale');
        data = { ...data, source };
      }
    }
    const { dataset, model } = verifyPreview(current, data);
    if (JSON.stringify(await resolveModel(model)) !== JSON.stringify(data.model)) throw new EvaluationError('preview_stale');
    await createBatch({ run: join(parent, job.batch_id), dataset: dataset.datasetFile, dbRoot: dataset.dbRoot,
      ids: data.questionIds, model: data.model, image: localImage, expectedSource: data.source, sharedRunRoot: root,
      sampled: data.sampling && true,
      beforePublish: () => { verifyPreview(config(), data); },
    });
  }

  function managedRun(batchId: string) {
    const run = join(root, 'batches', batchId);
    if (relative(run, realpathSync.native(run)) !== '') throw new EvaluationError('batch_unavailable');
    return run;
  }

  function originalEntry(id: string, original: string) {
    const entry = control.batch(id) ? { path: managedRun(id) } : evaluationRegistry(file).get(id);
    if (!entry || relative(entry.path, original) !== '') throw new EvaluationError('batch_unavailable');
    return entry;
  }

  function checkedRun(id: string) {
    const path = managedRun(id);
    const link = control.execution(id);
    if (link) {
      const source = originalEntry(link.batch_id, link.original);
      if (planDigest(readPlan(source.path, registeredFiles(source))) !== link.source_digest) throw new EvaluationError('unverified_execution');
      checkedPlan({ path, link }, registeredFiles({ path }));
    } else if (readPlan(path).execution) throw new EvaluationError('unverified_execution');
    return path;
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
    const sampled = !!rounds.roundId(batch.id);
    let blocked: EvaluationCode | undefined;
    try {
      const run = checkedRun(batch.id);
      const runtime = batchRuntime(run);
      const selected = config().models.get(batch.model_id);
      if (!selected || JSON.stringify(runtime.model) !== batch.model || !matchesModelReference(selected.descriptor, runtime.model)) {
        throw new EvaluationError('runtime_mismatch');
      }
      const outcome = await runBatch(run, async (input) => {
        if (!await retirePrevious(batch.id, runtime.image.id)) {
          blocked = 'orphan_unconfirmed';
          return { status: 'host_error', code: blocked, evidence: {} };
        }
        const local = await image(runtime.image.tag).catch(() => undefined);
        if (local?.id !== runtime.image.id || local.tag !== runtime.image.tag) blocked = 'image_unavailable';
        if (blocked) return { status: 'host_error', code: blocked, evidence: {} };
        const current = config().models.get(batch.model_id);
        if (!current || !matchesModelReference(current.descriptor, runtime.model)) {
          blocked = 'runtime_mismatch';
          return { status: 'host_error', code: blocked, evidence: {} };
        }
        const identity = await identifyContainer(runtime.image.id).catch(() => undefined);
        if (!identity) {
          blocked = 'image_unavailable';
          return { status: 'host_error', code: blocked, evidence: {} };
        }
        control.rememberContainer(batch.id, identity);
        let outcome;
        try { outcome = await requestAnswer(port, runtime.model, input, identity); }
        catch {
          // The host may still be cleaning up after a closed request. Keep the identity for resume.
          blocked = 'orphan_unconfirmed';
          return { status: 'host_error', code: blocked, evidence: {} };
        }
        if (!await retirePrevious(batch.id, runtime.image.id)) {
          blocked = 'orphan_unconfirmed';
          return { status: 'host_error', code: blocked, evidence: {} };
        }
        if (outcome.status === 'host_error' && (outcome.code === 'runtime_mismatch' || outcome.code === 'model_unavailable' ||
            outcome.code === 'snapshot_volume_unavailable' || outcome.code === 'material_mismatch' || isSnapshotCheckCode(outcome.code))) {
          blocked = outcome.code;
        }
        if (outcome.status === 'model_error' && ['AUTH', 'MISSING_CREDENTIAL', 'INVALID_CREDENTIAL', 'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_TOKEN_INVALID'].includes(outcome.code)) {
          blocked = 'model_unavailable';
        }
        return outcome;
      }, {
        ordinaryHome: home,
        score,
        beforeQuestion: (questionId) => !stopping && !blocked && control.admitQuestion(batch.id, questionId),
        onGrade: sampled ? (questionId) => rounds.grade(batch.id, questionId) : undefined,
      });
      const items = readBatch(run).items;
      if (sampled) reconcileGrades(batch.id);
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

  function finishPreparation(job: JobRecord, reason: EvaluationCode | null, batchState: BatchState = reason ? 'prepare_failed' : 'ready') {
    control.transaction(() => {
      control.updateJob(job.id, reason ? 'failed' : 'completed', reason);
      control.updateBatch(job.batch_id, batchState, reason);
    });
  }

  function regradeEntry(job: JobRecord, input: RegradeInput) {
    const entry = control.batch(job.batch_id)
      ? { id: job.batch_id, path: checkedRun(job.batch_id), label: '' }
      : evaluationRegistry(file).get(job.batch_id);
    if (!entry || relative(entry.path, input.source) !== '') throw new EvaluationError('batch_unavailable');
    return entry;
  }

  async function runRegrade(job: JobRecord) {
    try {
      const input = JSON.parse(job.input) as RegradeInput;
      const entry = regradeEntry(job, input);
      const regrades = join(root, 'regrades');
      mkdirSync(regrades, { recursive: true, mode: 0o700 });
      if (relative(regrades, realpathSync.native(regrades)) !== '') throw new EvaluationError('regrade_failed');
      await regrade(input.source, join(regrades, job.id), {
        questionIds: input.ids, files: registeredFiles(entry), scoring: input.scoring ?? birdScorer.version,
      });
      finishPublishedRegrade(control, job);
    } catch (error) {
      const code = error instanceof EvaluationError || error instanceof BatchExecutionError ? error.code : 'regrade_failed';
      control.updateJob(job.id, 'failed', code);
    }
  }

  async function recover() {
    for (const { batch_id } of rounds.unfinishedBatches()) reconcileGrades(batch_id);
    for (const job of control.unsettled()) {
      if (job.action === 'regrade') {
        try {
          const input = JSON.parse(job.input) as RegradeInput;
          if (input.corrections) regradeEntry(job, input);
          finishPublishedRegrade(control, job);
        }
        catch { control.updateJob(job.id, 'failed', 'regrade_failed'); }
      } else if (control.batch(job.batch_id)?.state === 'preparing') {
        const sampled = !!rounds.roundId(job.batch_id);
        try {
          const run = checkedRun(job.batch_id);
          if (job.action === 'add-execution') {
            await verifyBatchSnapshot(run);
            finishPreparation(job, null);
            continue;
          }
          const data = JSON.parse(job.input) as PreviewData;
          const plan = readPlan(run);
          const runtime = batchRuntime(run);
          if (JSON.stringify(runtime.model) !== JSON.stringify(data.model) || !!plan.sampled !== sampled ||
              (!sampled && (plan.source.dataset !== data.source.dataset || plan.source.databases !== data.source.dbRoot)) ||
              (data.source.snapshotId && (plan.format_version !== 2 || plan.snapshot_id !== data.source.snapshotId)) ||
              JSON.stringify(plan.questions.map(({ question_id }) => question_id)) !== JSON.stringify(data.questionIds)) throw new Error();
          await verifyBatchSnapshot(run);
          if (sampled) finishModel(job, 'interrupted', 'interrupted', 'process_interrupted');
          else finishPreparation(job, null);
        } catch {
          finishPreparation(job, sampled ? 'sampling_prepare_failed' : 'prepare_failed');
        }
      } else {
        let scored: ReturnType<typeof reconcilePublishedAttempts>;
        try { scored = reconcilePublishedAttempts(checkedRun(job.batch_id)); } catch { /* Preserve unreadable or busy records. */ }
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
        if (control.batch(job.batch_id)?.state !== 'preparing') {
          await runModel(job);
          continue;
        }
        const sampled = !!rounds.roundId(job.batch_id);
        try {
          await prepare(job);
        } catch (error) {
          const reason = error instanceof EvaluationError || error instanceof BatchExecutionError ? error.code : sampled ? 'sampling_prepare_failed' : 'prepare_failed';
          finishPreparation(job, reason);
          continue;
        }
        if (!sampled) finishPreparation(job, null);
        else if (stopping) finishModel(job, 'interrupted', 'interrupted', 'process_interrupted');
        else {
          control.updateBatch(job.batch_id, 'queued');
          await runModel(job);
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
    } else if ('id' in request && !stopping) {
      const task = read(request);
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
