import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { loadSchemaBundle, type SchemaBundle } from 'dsh-semantic-core';
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import { BatchExecutionError, batchRuntime, createBatch, createExecution, planDigest, inspectBatchSource, inspectRoundSource, publishedGrades, readPlan, reconcilePublishedAttempts,
  executionIssue, readBatch, regradeBatch, runBatch, verifyBatchSnapshot, verifySourceInventory } from '../../semantic-eval/src/batch.ts';
import { identifyAnswerContainer, localAnswerImage, retireAnswerContainer, semanticAnswerImage } from '../../semantic-eval/src/container.ts';
import { answerMaterials, previewMaterial, requireMaterial } from './evaluation-material.ts';
import { maintenanceAssignment } from './maintenance-documents.ts';
import { maintenanceIndex } from '../../semantic-eval/src/maintenance-split.ts';
import { matchesModelReference } from '../../semantic-eval/src/model-gateway.ts';
import { isStrategy, needsMaterial, usesSemantic, type Strategy } from '../../semantic-eval/src/strategies.ts';
import { configureEvaluationSQLiteWorker } from '../../semantic-eval/src/run.ts';
import { isSnapshotCheckCode } from '../../semantic-eval/src/report.ts';
import { scoreAnswer } from '../../semantic-eval/src/single.ts';
import { managedEvaluationConfig, type EvaluationModel } from './evaluation-config.ts';
import { checkedPlan, executionConditions, indexAssignments, managedParentPlan, registeredFiles, roundParent } from './evaluation-host.ts';
import { confirmPlan, previewPlan, type Schedule } from './evaluation-plan.ts';
import { finishPublishedRegrade, type RegradeInput } from './evaluation-regrade.ts';
import { EvaluationControl, EvaluationError, verifyPreview, type BatchState, type EvaluationCode, type JobRecord, type JobState,
  type ExecutionTarget, type PreviewData } from './evaluation-control.ts';
import { requestAnswer, resolveDshModel } from './evaluation-answer-rpc.ts';
import type { EvaluationReadRequest } from './evaluation-jobs.ts';
import { EvaluationRounds, roundScope } from './evaluation-rounds.ts';

export function serveEvaluationWorker({
  prepareBatch = createBatch, image = localAnswerImage, score = scoreAnswer, recoverContainer = retireAnswerContainer, regrade = regradeBatch,
  identifyContainer = identifyAnswerContainer,
} = {}) {
  type Request = { kind: 'wake' | 'stop' } | EvaluationReadRequest;
  const port = parentPort!;
  const { file, home, root, catalogRoot, schemaDir, sqliteWorker, hostBindsDispatch } = workerData as {
    file: string; home: string; root: string; catalogRoot?: string; schemaDir?: string; sqliteWorker?: string; hostBindsDispatch?: boolean;
  };
  let bundle: SchemaBundle | undefined;
  function semantic(plan: ReturnType<typeof readPlan>) {
    if (!catalogRoot || catalogRoot !== join(realpathSync.native(home), 'knowledge') ||
        catalogRoot !== realpathSync.native(catalogRoot)) throw new EvaluationError('semantic_source');
    let copied: ((text: string) => boolean) | undefined;
    let exposed: number[];
    try {
      const assignment = maintenanceAssignment(home, check => { copied = check; });
      if (!maintenanceIndex(assignment)(plan)) throw new Error();
      exposed = assignment.exposed;
    } catch { throw new EvaluationError('maintenance_source'); }
    return { catalogRoot, bundle: bundle ??= loadSchemaBundle(schemaDir), copied, exposed };
  }
  function localImage(strategy: Strategy) {
    return image(usesSemantic(strategy) ? semanticAnswerImage : undefined).catch(() => {
      throw new EvaluationError(usesSemantic(strategy) ? 'semantic_image' : 'image_unavailable');
    });
  }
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

  async function resolveModel({ descriptor }: EvaluationModel, expected?: PreviewData['model']) {
    const model = await resolveDshModel(port, descriptor).catch(() => { throw new EvaluationError('model_unavailable'); });
    if (expected && JSON.stringify(model) !== JSON.stringify(expected)) throw new EvaluationError('round_model_mismatch', 409);
    return model;
  }

  // Only records that could not be inspected at startup need another read on subsequent polls.
  const pendingGrades = new Set<string>();
  function reconcileGrades(executionId: string) {
    let grades: number[];
    try {
      const path = checkedRun(executionId);
      grades = publishedGrades(path, registeredFiles({ path }));
    }
    catch { return false; }
    control.transaction(() => {
      for (const id of grades) rounds.grade(executionId, id);
    });
    return true;
  }

  async function previewExecution({ batchId, original, previewId, strategy }: {
    batchId: string; original: string; previewId?: string; strategy: Strategy;
  }) {
    const current = config();
    const entry = originalEntry(batchId, original);
    const plan = managedParentPlan(entry, rounds);
    if (executionIssue(plan)) throw new EvaluationError('unverified_execution');
    const sourceDigest = planDigest(plan);
    if (plan.kind !== 'batch' || control.batch(batchId)?.state !== 'frozen') throw new EvaluationError('unverified_execution');
    const reference = [...current.models.values()].find(m => matchesModelReference(m.descriptor, plan.model));
    if (!reference) throw new EvaluationError('execution_model');
    const model = await resolveModel(reference, plan.sampled ? plan.model : undefined);
    const local = await localImage(strategy);
    const target = { batchId, sourceDigest, strategy, model, image: local };
    if (previewId) {
      const expected = control.executionTarget(previewId, batchId, strategy);
      if (expected.sourceDigest !== sourceDigest || JSON.stringify(expected.model) !== JSON.stringify(model) ||
          expected.image.id !== local.id || expected.image.tag !== local.tag) throw new EvaluationError('execution_stale', 409);
    }
    await verifyBatchSnapshot(entry.path).catch(() => { throw new EvaluationError('snapshot_mismatch'); });
    const material = needsMaterial(strategy) ? await previewMaterial(strategy, plan, current, semantic) : undefined;
    const usable = material?.usable ?? true;
    if (previewId) requireMaterial(strategy, usable);
    const preview = previewId ? { previewId } : control.savePreview(target);
    return { ...preview, usable, material, conditions: executionConditions(plan, model, local, strategy) };
  }

  async function read({ id, input, kind }: EvaluationReadRequest) {
    try {
      if (kind === 'preview-plan' || kind === 'confirm-plan') {
        const context = { control, rounds, image, resolveModel, config, semantic };
        const data = kind === 'preview-plan' ? await previewPlan(context, input) : await confirmPlan(context, input);
        port.postMessage({ kind: 'read', id, data });
        if (kind === 'confirm-plan') void pump();
        return;
      }
      if (kind === 'retry-grades') {
        for (const executionId of pendingGrades) {
          if (reconcileGrades(executionId)) pendingGrades.delete(executionId);
        }
        return port.postMessage({ kind: 'read', id, data: { pending: pendingGrades.size > 0 } });
      }
      if (kind === 'preview-execution') {
        return port.postMessage({ kind: 'read', id, data: await previewExecution(input) });
      }
      const current = config();
      const dataset = current.datasets.get(input.datasetId);
      const model = current.models.get(input.modelId);
      if (model && ['dev', 'kaggledbqa'].includes(input.datasetId) && !dataset) throw new EvaluationError('invalid_source');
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
      const data = kind === 'sampling' ? rounds.sampling(input, scope) : rounds.preview(binding!);
      port.postMessage({ kind: 'read', id, data });
    } catch (error) {
      const failure = error instanceof EvaluationError ? error : new EvaluationError('evaluation_unavailable', 503);
      port.postMessage({ kind: 'read', id, code: failure.code, status: failure.status });
    }
  }

  async function prepare(job: JobRecord) {
    const current = config();
    const parent = join(root, 'batches');
    mkdirSync(parent, { mode: 0o700, recursive: true });
    if (relative(parent, realpathSync.native(parent)) !== '') throw new EvaluationError('prepare_failed');
    if (job.action === 'add-execution') {
      const link = control.execution(job.batch_id)!;
      const answerImage = await localImage(link.strategy);
      const batch = control.batch(job.batch_id)!;
      const entry = originalEntry(link.batch_id, link.original);
      const model = current.models.get(batch.model_id);
      if (!model || !matchesModelReference(model.descriptor, JSON.parse(batch.model))) throw new EvaluationError('runtime_mismatch');
      const source = managedParentPlan(entry, rounds);
      const target = JSON.parse(job.input) as ExecutionTarget & { planId?: string };
      const expected = source.sampled ? source.model : target.model;
      const descriptor = await resolveModel(model, expected);
      if (!isStrategy(link.strategy) || target.batchId !== link.batch_id || target.strategy !== link.strategy ||
          target.sourceDigest !== link.source_digest || target.image?.id !== answerImage.id ||
          target.image.tag !== answerImage.tag || JSON.stringify(target.model) !== JSON.stringify(descriptor)) {
        throw new EvaluationError(target.planId ? 'plan_stale' : 'execution_stale');
      }
      await createExecution({ run: join(parent, batch.id), original: entry.path, batchId: link.batch_id,
        strategy: link.strategy,
        sourceDigest: link.source_digest, model: descriptor, image: answerImage, files: registeredFiles(entry),
        beforePublish: async plan => {
          const currentModel = config().models.get(batch.model_id);
          if (!currentModel) throw new EvaluationError('execution_model');
          await resolveModel(currentModel, expected);
          control.transaction(() => {
            control.db.prepare('UPDATE batches SET model = ? WHERE id = ?').run(JSON.stringify(plan.model), batch.id);
            control.db.prepare('UPDATE execution_links SET plan_digest = ? WHERE execution_id = ?').run(planDigest(plan), batch.id);
          });
        },
      });
      return;
    }
    // A published directory can survive a crash while its snapshot is temporarily unavailable.
    // Retrying must recheck that publication, never overwrite its pinned digest or allocate again.
    if (job.action === 'resume' && existsSync(join(parent, job.batch_id))) {
      await verifyPreparation(job);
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
    await prepareBatch({ run: join(parent, job.batch_id), dataset: dataset.datasetFile, dbRoot: dataset.dbRoot,
      ids: data.questionIds, model: data.model,
      expectedSource: data.source, sharedRunRoot: root,
      sampled: data.sampling && true,
      beforePublish: plan => {
        verifyPreview(config(), data);
        control.db.prepare('UPDATE batches SET frozen_digest = ? WHERE id = ?').run(planDigest(plan), job.batch_id);
      },
    });
  }

  function managedRun(batchId: string) {
    const run = join(root, 'batches', batchId);
    if (relative(run, realpathSync.native(run)) !== '') throw new EvaluationError('batch_unavailable');
    return run;
  }

  function originalEntry(id: string, original: string) {
    const managed = control.batch(id);
    const path = managedRun(id);
    if (!managed || relative(path, original) !== '') throw new EvaluationError('batch_unavailable');
    return { id, label: managed.label, path, managed, roundId: rounds.roundId(id) };
  }

  function checkedRun(id: string) {
    const path = managedRun(id);
    const link = control.execution(id);
    if (link) {
      const source = originalEntry(link.batch_id, link.original);
      const parent = managedParentPlan(source, rounds);
      if (planDigest(parent) !== link.source_digest) throw new EvaluationError('unverified_execution');
      const plan = checkedPlan({ path, link }, registeredFiles({ path }));
      if (parent.sampled && JSON.stringify(parent.model) !== JSON.stringify(plan.model)) {
        throw new EvaluationError('round_model_mismatch');
      }
    } else throw new EvaluationError('unverified_execution');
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
    for (const previous of control.containers(batchId)) {
      if (previous.image !== imageId || !await recoverContainer(previous)) return false;
      control.forgetContainer(batchId, previous);
    }
    return true;
  }

  async function runModel(job: JobRecord) {
    const batch = control.batch(job.batch_id)!;
    const link = control.execution(batch.id);
    const sampled = !!link && !!rounds.roundId(link.batch_id);
    let blocked: EvaluationCode | undefined;
    function block(code: EvaluationCode) {
      if (!blocked || code === 'orphan_unconfirmed') blocked = code;
      return { status: 'host_error' as const, code, evidence: {} };
    }
    try {
      const run = checkedRun(batch.id);
      const { schedule } = JSON.parse(job.input) as { schedule?: Schedule };
      if (schedule) {
        if (!link || link.strategy !== schedule.strategy || link.batch_id !== schedule.batchId ||
            link.source_digest !== schedule.digest || (rounds.roundId(link.batch_id) ?? link.batch_id) !== schedule.roundId) {
          throw new EvaluationError('plan_stale');
        }
        const allocation = sampled ? rounds.allocation(schedule.roundId) : undefined;
        const parent = control.batch(link.batch_id)!;
        if (parent.state !== 'frozen' || !roundParent({ managed: parent, id: parent.id, label: parent.label,
          path: link.original, roundId: allocation?.round.id }, indexAssignments(allocation ? [allocation] : []),
          allocation?.round.total ?? schedule.planned)) throw new EvaluationError('plan_stale');
      }
      const files = registeredFiles({ path: run });
      const runtime = batchRuntime(run, files);
      if (JSON.stringify(runtime.model) !== batch.model) {
        throw new EvaluationError('runtime_mismatch');
      }
      const active = new Set<number>();
      // Share one recovery pass before dispatch. Score-only runs need no Docker access.
      let recovery: Promise<boolean> | undefined;
      const outcome = await runBatch(run, async (input) => {
        recovery ??= retirePrevious(batch.id, runtime.image.id).catch(() => false);
        if (!await recovery) return block('orphan_unconfirmed');
        const local = await image(runtime.image.tag).catch(() => undefined);
        if (local?.id !== runtime.image.id || local.tag !== runtime.image.tag) return block('image_unavailable');
        const current = config().models.get(batch.model_id);
        if (!current || !matchesModelReference(current.descriptor, runtime.model)) {
          return block('runtime_mismatch');
        }
        const identity = await identifyContainer(runtime.image.id).catch(() => undefined);
        if (!identity) return block('image_unavailable');
        // Native DSH prepares and verifies the actual first dispatch in answer().
        // Preserve the sampled-round diagnostic and check adapters without that guarantee.
        if (sampled || (schedule && !hostBindsDispatch)) {
          try { await resolveModel(current, runtime.model); }
          catch (error) { return block(error instanceof EvaluationError ? error.code : 'model_unavailable'); }
        }
        if (blocked) return block(blocked);
        let outcome;
        try {
          control.rememberContainer(batch.id, identity);
          outcome = await requestAnswer(port, runtime.model, input, identity);
        } catch {
          // The host may still be cleaning up after a closed request. Keep the identity for resume.
          return block('orphan_unconfirmed');
        }
        // Stop filling other slots as soon as a shared failure is known, before Docker cleanup.
        if (outcome.status === 'host_error' && (outcome.code === 'runtime_mismatch' || outcome.code === 'model_unavailable' ||
            outcome.code === 'snapshot_volume_unavailable' || outcome.code === 'material_mismatch' || isSnapshotCheckCode(outcome.code))) {
          blocked ??= outcome.code;
        }
        if (outcome.status === 'model_error' && ['AUTH', 'MISSING_CREDENTIAL', 'INVALID_CREDENTIAL', 'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_TOKEN_INVALID'].includes(outcome.code)) {
          blocked ??= 'model_unavailable';
        }
        try {
          if (!await recoverContainer(identity)) return block('orphan_unconfirmed');
          control.forgetContainer(batch.id, identity);
        } catch { return block('orphan_unconfirmed'); }
        return outcome;
      }, {
        ordinaryHome: home, prepareMaterial: answerMaterials(config, semantic),
        score,
        files, checkpoints: schedule?.checkpoints, gradedIds: sampled ? rounds.gradedIds(batch.id) : undefined,
        canAnswer: () => !blocked && schedule?.answers.length !== 0,
        concurrency: config().concurrency,
        beforeQuestion: (id) => {
          if (stopping || !control.admitQuestion(batch.id, [...active, id])) return false;
          active.add(id);
          return true;
        },
        afterQuestion: (id) => {
          active.delete(id);
          control.setActiveQuestions(batch.id, [...active]);
        },
        onGrade: sampled ? (questionId) => rounds.grade(batch.id, questionId) : undefined,
      });
      const items = readBatch(run, files).items;
      if (sampled) reconcileGrades(batch.id);
      const pending = items.some(({ result }) => result === undefined);
      const failures = outcome.failures > 0 || items.some(({ result }) => result?.ex === null);
      if (blocked) return finishModel(job, 'blocked', 'failed', blocked);
      if (pending && stopping) return finishModel(job, 'interrupted', 'interrupted', 'process_interrupted', { honorPause: true });
      if (pending && !failures && schedule?.answers.length === 0 && !items.some(item => item.answer && !item.result)) {
        return finishModel(job, 'blocked', 'completed', 'answers_pending', { honorPause: true });
      }
      finishModel(job, failures || pending ? 'completed_with_failures' : 'completed',
        failures || pending ? 'failed' : 'completed', failures || pending ? 'run_failed' : null, { retryable: pending, honorPause: true });
    } catch (error) {
      const code = error instanceof EvaluationError || error instanceof BatchExecutionError ? error.code : 'run_failed';
      finishModel(job, 'blocked', 'failed', blocked === 'orphan_unconfirmed' ? blocked : code);
    }
  }

  function finishPreparation(job: JobRecord, reason: EvaluationCode | null) {
    control.transaction(() => {
      const id = job.batch_id;
      // A plan atomically enqueues a start immediately behind each preparation.
      // Only normal publication may release it. Restart always requires consent.
      const start = job.action === 'add-execution' && control.db.prepare(
        "SELECT * FROM jobs WHERE batch_id = ? AND action = 'start' ORDER BY rowid LIMIT 1").get(id) as JobRecord | undefined;
      control.updateJob(job.id, reason ? 'failed' : 'completed', reason);
      if (reason) {
        if (start) control.updateJob(start.id, 'failed', reason);
        const published = job.action === 'add-execution' && !unpublishedExecution(id);
        control.updateBatch(id, published ? 'blocked' : 'prepare_failed', reason);
        if (!published) pendingGrades.delete(id);
      } else if (!start) {
        control.updateBatch(id, job.action === 'add-execution' ? 'ready' : 'frozen');
      } else if (start.state === 'paused') {
        control.updateBatch(id, 'paused', null, start.id);
      } else if (initializing || stopping) {
        control.updateJob(start.id, 'interrupted', 'process_interrupted');
        control.updateBatch(id, 'interrupted', 'process_interrupted', start.id);
      } else {
        control.updateBatch(id, 'queued', null, start.id);
      }
    });
  }

  function regradeEntry(job: JobRecord, input: RegradeInput) {
    const entry = { path: checkedRun(job.batch_id) };
    if (relative(entry.path, input.source) !== '') throw new EvaluationError('batch_unavailable');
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
        questionIds: input.ids, files: registeredFiles(entry),
      });
      finishPublishedRegrade(control, job);
    } catch (error) {
      const code = error instanceof EvaluationError || error instanceof BatchExecutionError ? error.code : 'regrade_failed';
      control.updateJob(job.id, 'failed', code);
    }
  }

  async function verifyPreparation(job: JobRecord) {
    if (job.action === 'add-execution') return verifyBatchSnapshot(checkedRun(job.batch_id));
    const run = managedRun(job.batch_id);
    const sampled = !!rounds.roundId(job.batch_id);
    const data = JSON.parse(job.input) as PreviewData;
    const plan = readPlan(run);
    const digest = control.batch(job.batch_id)!.frozen_digest;
    if (plan.kind !== 'batch' || planDigest(plan) !== digest) throw new Error();
    if (JSON.stringify(plan.model) !== JSON.stringify(data.model) || !!plan.sampled !== sampled ||
        (!sampled && (plan.source.dataset !== data.source.dataset || plan.source.databases !== data.source.dbRoot)) ||
        (data.source.snapshotId && plan.snapshot_id !== data.source.snapshotId) ||
        JSON.stringify(plan.questions.map(({ question_id }) => question_id)) !== JSON.stringify(data.questionIds)) throw new Error();
    await verifyBatchSnapshot(run);
  }

  function unpublishedExecution(id: string) {
    // The digest is written before the atomic directory rename. A missing parent batch alone
    // says nothing about whether the execution was published.
    try {
      const parent = join(root, 'batches');
      if (relative(parent, realpathSync.native(parent)) !== '') return false;
      return !lstatSync(join(parent, id), { throwIfNoEntry: false });
    } catch { return false; }
  }

  async function recover() {
    for (const { executionId } of rounds.unfinishedExecutions()) {
      if (!reconcileGrades(executionId)) pendingGrades.add(executionId);
    }
    for (const job of control.unsettled()) {
      // Settling an interrupted preparation can also withdraw its pending start.
      if (!['running', 'queued'].includes(control.job(job.id)!.state)) continue;
      if (job.action === 'regrade') {
        try { finishPublishedRegrade(control, job); }
        catch { control.updateJob(job.id, 'failed', 'regrade_failed'); }
      } else if (control.batch(job.batch_id)?.state === 'preparing') {
        const sampled = !!rounds.roundId(job.batch_id);
        try {
          await verifyPreparation(job);
          finishPreparation(job, null);
        } catch (error) {
          if (job.action === 'add-execution' && !unpublishedExecution(job.batch_id)) {
            finishPreparation(job, error instanceof BatchExecutionError ? error.code : 'execution_unavailable');
          } else {
            finishPreparation(job, sampled ? 'sampling_prepare_failed' : 'prepare_failed');
          }
        }
      } else {
        let scored: ReturnType<typeof reconcilePublishedAttempts>;
        try {
          const path = checkedRun(job.batch_id);
          scored = reconcilePublishedAttempts(path, registeredFiles({ path }));
        } catch { /* Preserve unreadable or busy records. */ }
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
        finishPreparation(job, null);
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
    else port.postMessage({ kind: 'ready', pendingGrades: pendingGrades.size > 0 });
  });
}
