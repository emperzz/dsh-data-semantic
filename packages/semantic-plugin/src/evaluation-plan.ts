import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { batchSnapshotDirectory, executionIssue, planDigest, type readPlan } from '../../semantic-eval/src/batch.ts';
import { semanticAnswerImage } from '../../semantic-eval/src/container.ts';
import type { MaintenanceAssignment } from '../../semantic-eval/src/maintenance-split.ts';
import { freezeMaterial, frozenMaterial, previewMaterial, type SemanticInput } from './evaluation-material.ts';
import { canonicalModel, matchesModelReference, type DshModelDescriptor } from '../../semantic-eval/src/model-gateway.ts';
import { readSharedSnapshot, snapshotVersion } from '../../semantic-eval/src/snapshot.ts';
import { needsMaterial, strategyIds, usesSemantic, type Strategy } from '../../semantic-eval/src/strategies.ts';
import type { PlanConfirmation, PlanPreview, PlanRow, PlanSelection } from './evaluation-api.ts';
import type { EvaluationModel, managedEvaluationConfig } from './evaluation-config.ts';
import { EvaluationError, executionPattern, managedBatchPattern, messages, uuidPattern, type EvaluationControl } from './evaluation-control.ts';
import { checkedExecution, checkedPlan, checkedWorkDigest, expectedGrades, indexAssignments, registeredFiles, roundParent } from './evaluation-host.ts';
import type { EvaluationRounds } from './evaluation-rounds.ts';

type Plan = ReturnType<typeof readPlan>;
type Image = { id: string; tag: string };
type Material = PlanPreview['materials'][number];
type Context = {
  control: EvaluationControl; rounds: EvaluationRounds; config: () => ReturnType<typeof managedEvaluationConfig>;
  resolveModel: (model: EvaluationModel, expected?: DshModelDescriptor) => Promise<DshModelDescriptor>;
  semantic: SemanticInput;
  image: (tag?: string) => Promise<Image>;
};
type Target = {
  batchId: string; strategy: Strategy; digest: string; model: EvaluationModel; descriptor: DshModelDescriptor;
  image: Image; version?: string; executionId?: string; revision?: number; planDigest?: string | null;
  maintenance?: MaintenanceAssignment;
  action: PlanRow['action']; answers: number[]; awaiting: number[]; planned: number; initialGraded: number; checkpoints: Record<number, string>;
};
export type PlanTicket = { kind: 'round-plan'; roundId: string; targets: Target[] };
export type Schedule = {
  planId: string; roundId: string; batchId: string; strategy: Strategy; createdAt: string;
  planned: number; answers: number[]; awaiting: number[]; initialGraded: number; digest: string; checkpoints: Record<number, string>;
};

function stale(): never { throw new EvaluationError('plan_stale', 409); }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const key = (item: { batchId: string; strategy: Strategy }) => item.batchId + '/' + item.strategy;
const optIn = (target: Target) => target.action === 'resume' || target.action === 'retry';

// One observation of the selected round. Only control metadata and the selected
// executions are needed. Never request a question detail or join across batches.
async function inspect(context: Context, selection: PlanSelection, targets?: Target[]) {
  const { control, rounds, image, resolveModel } = context;
  const config = context.config();
  const { roundId, strategies } = selection;
  const allocation = uuidPattern.test(roundId) ? rounds.allocation(roundId) : undefined;
  const assignments = indexAssignments(allocation ? [allocation] : []);
  const grades = expectedGrades(allocation);
  const included = targets && new Map(targets.map(target => [key(target), target]));
  const ids = allocation ? allocation.batches.map(b => b.batchId) : [roundId];
  const first = ids.length ? control.batch(ids[0]) : undefined;
  if (!first || !managedBatchPattern.test(ids[0])) throw new EvaluationError('not_found', 404);
  const total = allocation?.round.total ?? first.planned;
  const checks = new Map<string, ReturnType<typeof readSharedSnapshot>>();
  const sources = new Map<string, ReturnType<typeof inspectMaterial>>();
  const materials = new Map<string, Material>();
  const frozenVersions = new Set<string>();
  const finalChecks: (() => void)[] = [];
  function verifyMaterial(strategy: Strategy, plan: Plan, version: string) {
    const key = [usesSemantic(strategy), plan.snapshot_id, version].join('/');
    if (frozenVersions.has(key)) return;
    try {
      materials.set(version, frozenMaterial(strategy, control.root, plan, version));
      frozenVersions.add(key);
    } catch { throw new EvaluationError('material_mismatch'); }
  }
  const models = new Map<string, Promise<DshModelDescriptor>>();
  const images = new Map<string, Promise<Image>>();
  const rows: PlanRow[] = [], accepted: Target[] = [];
  let assigned = 0;

  async function inspectMaterial(strategy: Strategy, plan: Plan, previous?: Target) {
    if (previous?.version) {
      const { version, maintenance } = previous;
      await freezeMaterial(strategy, plan, config, context.semantic, version, maintenance);
      return { version, maintenance };
    }
    const preview = await previewMaterial(strategy, plan, config, context.semantic);
    const summary = 'counts' in preview ? { counts: preview.counts } : { coverage: preview.coverage };
    materials.set(preview.version, { version: preview.version, ...summary });
    if (!preview.usable) throw new EvaluationError(usesSemantic(strategy) ? 'semantic_empty' : 'material_empty');
    const folder = usesSemantic(strategy) ? 'semantic' : 'descriptions';
    if (lstatSync(join(control.root, folder, preview.version), { throwIfNoEntry: false })) verifyMaterial(strategy, plan, preview.version);
    return { version: preview.version, maintenance: preview.maintenance };
  }

  for (const batchId of ids) {
    if (!managedBatchPattern.test(batchId)) stale();
    const parent = control.batch(batchId);
    const planned = assignments.get(batchId)?.ids.length ?? parent?.planned ?? 0;
    assigned += planned;
    const selected = strategies.filter(strategy => !included || included.has(key({ batchId, strategy })));
    if (!selected.length) continue;
    const path = join(control.root, 'batches', batchId);
    let frozen: Plan | undefined;
    try {
      if (!parent || rounds.roundId(batchId) !== allocation?.round.id) throw new Error();
      frozen = roundParent({ managed: parent, path, id: batchId, label: parent.label, roundId: allocation?.round.id },
        assignments, total);
      if (frozen && (parent.state !== 'frozen' || frozen.kind !== 'batch' || executionIssue(frozen))) throw new Error();
    } catch {
      if (!allocation) throw new EvaluationError('frozen_batch_unavailable');
      frozen = undefined;
    }
    const entries = control.executions(batchId);
    for (const strategy of selected) {
      const row: PlanRow = { batchId, strategy, planned, answers: 0, awaiting: 0, state: 'unavailable',
        action: 'blocked', reason: messages.frozen_batch_unavailable };
      rows.push(row);
      if (!frozen) {
        if (parent?.state === 'preparing' || parent?.state === 'prepare_failed') {
          row.state = parent.state;
          row.reason = parent.state === 'preparing' ? '题单尚未冻结' : '题单准备失败，需先修复本批';
        }
        continue;
      }
      const matches = entries.filter(e => e.strategy === strategy);
      const item = matches.find(e => e.state !== 'prepare_failed') ?? matches.at(-1);
      const answers: number[] = [], awaiting: number[] = [];
      const previous = included?.get(key(row));
      const checkpoints: Record<number, string> = {};
      try {
        let plan: Plan = frozen;
        row.state = item?.state ?? 'missing';
        if (item) {
          if (!executionPattern.test(item.id)) throw new Error();
          row.executionId = item.id;
          row.revision = item.revision;
          if (item.original !== path || item.source_digest !== parent?.frozen_digest ||
              item.planned !== planned || matches.filter(e => e.state !== 'prepare_failed').length > 1) throw new Error();
          if (item.state === 'preparing') {
            row.action = 'skip';
            row.reason = '执行准备中';
            continue;
          }
        }
        if (!item || item.state === 'prepare_failed') {
          if (item && lstatSync(join(control.root, 'batches', item.id), { throwIfNoEntry: false })) throw new Error();
          answers.push(...frozen.questions.map(q => q.question_id));
          row.action = item ? 'retry' : 'create';
          row.reason = item ? '上次准备未发布，可重新准备' : '创建并启动';
        } else {
          const location = { path: join(control.root, 'batches', item.id), link: item };
          const readWork = () => {
            let correct = 0, graded = 0;
            const checked = checkedExecution(location, frozen, item.state, grades.get(item.id), (record, files) => {
              const { question, answer, result } = record;
              if (!result) (answer ? awaiting : answers).push(question.question_id);
              else if (result.ex !== null) { graded++; correct += result.ex; }
              if (item.state !== 'completed') checkpoints[question.question_id] = checkedWorkDigest(record, files);
            });
            row.graded = graded;
            row.correct = correct;
            row.answers = answers.length;
            row.awaiting = awaiting.length;
            return checked;
          };
          // Recheck each existing execution just once on confirmation, after
          // all asynchronous model, image and source checks have settled.
          if (previous) {
            plan = checkedPlan(location, registeredFiles(location));
            finalChecks.push(readWork);
          } else plan = readWork();
          if (!plan.execution || !same(plan.model, JSON.parse(item.model))) throw new Error();
          const version = plan.execution.material_version;
          if (version) {
            row.version = version;
            if (previous) finalChecks.push(() => verifyMaterial(strategy, plan, version));
            else verifyMaterial(strategy, plan, version);
          }
          if (['queued', 'running', 'pause_requested'].includes(item.state)) {
            row.action = 'skip';
            row.reason = '已有作业，不重复排队';
            continue;
          }
          if (!previous && !answers.length && !awaiting.length) {
            row.action = 'skip';
            row.reason = row.graded === planned ? '已判完' : '已有评分，无待处理题';
            continue;
          }
          if (!item.retryable || !['ready', 'paused', 'interrupted', 'blocked', 'completed_with_failures'].includes(item.state)) {
            row.reason = '当前状态不可继续';
            continue;
          }
          row.action = item.state === 'ready' ? 'start' : 'resume';
          row.reason = item.state === 'ready' ? '启动已有执行' : (item.reason && messages[item.reason]) || '需明确继续';
        }
        if (executionIssue(plan)) throw new EvaluationError('runtime_mismatch');
        if (snapshotVersion(plan.snapshot) !== plan.snapshot_id) throw new EvaluationError('snapshot_mismatch');
        if (!checks.has(plan.snapshot_id)) checks.set(plan.snapshot_id, readSharedSnapshot(batchSnapshotDirectory(path, plan), plan.snapshot));
        await checks.get(plan.snapshot_id)!.catch(() => { throw new EvaluationError('snapshot_mismatch'); });
        const model = plan.execution ? config.models.get(item!.model_id) :
          [...config.models.values()].find(m => matchesModelReference(m.descriptor, plan.model));
        if (!model || !matchesModelReference(model.descriptor, plan.model)) throw new EvaluationError('execution_model');
        let descriptor = plan.model;
        let local = plan.execution ? plan.image : undefined;
        if ((previous?.answers ?? answers).length) {
          if (!models.has(model.id)) models.set(model.id, resolveModel(model));
          descriptor = canonicalModel(await models.get(model.id)!);
          if ((plan.sampled || plan.execution) && !same(descriptor, plan.model)) throw new EvaluationError('round_model_mismatch');
          const tag = local?.tag ?? (usesSemantic(strategy) ? semanticAnswerImage : undefined);
          if (!images.has(tag ?? '')) images.set(tag ?? '', image(tag));
          const found = await images.get(tag ?? '')!.catch(() => {
            throw new EvaluationError(usesSemantic(strategy) ? 'semantic_image' : 'image_unavailable');
          });
          if (local && (local.id !== found.id || local.tag !== found.tag)) throw new EvaluationError('image_unavailable');
          local = found;
        }
        let maintenance;
        if (needsMaterial(strategy) && !plan.execution) {
          const source = JSON.stringify([strategy, plan.snapshot_id, usesSemantic(strategy) ? plan.source.digest : plan.source.databases]);
          if (!sources.has(source)) sources.set(source, inspectMaterial(strategy, plan, previous));
          const material = await sources.get(source)!;
          row.version = material.version;
          maintenance = material.maintenance;
          if (previous) finalChecks.push(() => verifyMaterial(strategy, plan, row.version!));
        }
        row.answers = answers.length;
        row.awaiting = awaiting.length;
        accepted.push({ batchId, strategy, planned, action: row.action, answers, awaiting, checkpoints, digest: planDigest(frozen),
          model, descriptor, image: local!, version: row.version, maintenance, executionId: item?.id, revision: item?.revision,
          initialGraded: previous?.initialGraded ?? row.graded ?? 0, planDigest: item?.plan_digest });
      } catch (error) {
        row.action = 'blocked';
        row.reason = error instanceof EvaluationError ? error.message : messages.execution_unavailable;
        if (!(error instanceof EvaluationError) || error.code === 'unverified_execution' || error.code === 'batch_unavailable') {
          row.state = 'unavailable';
          delete row.graded;
          delete row.correct;
        }
      }
    }
  }
  for (const verify of finalChecks) verify();
  if (assigned > total || (targets && !same(targets, accepted))) stale();
  return { rows, targets: accepted, materials: [...materials.values()], total, assigned, modelLabel: first.model_label, checks };
}

export async function previewPlan(context: Context, selection: PlanSelection): Promise<PlanPreview> {
  const strategies = strategyIds.filter(id => selection.strategies.includes(id));
  if (!strategies.length || strategies.length !== selection.strategies.length) throw new EvaluationError('invalid_request', 400);
  const { targets, rows, total, assigned, modelLabel, materials } = await inspect(context, { ...selection, strategies });
  return { ...context.control.savePreview({ kind: 'round-plan', roundId: selection.roundId, targets }),
    roundId: selection.roundId, strategies, rows, total, assigned, modelLabel, materials };
}

export function planRequest({ roundId, previewId, continueIds }: PlanConfirmation) {
  return JSON.stringify(['confirm-plan', roundId, previewId, continueIds]);
}

export async function confirmPlan(context: Context, command: PlanConfirmation) {
  const { control, rounds } = context;
  const { roundId, previewId: planId, requestId, continueIds } = command;
  const input = planRequest(command);
  const receipt = { roundId, planId };
  const replay = () => !!control.receiptId(requestId, input);
  if (replay()) return receipt;
  const ticket = control.planTicket(planId);
  if (ticket.roundId !== roundId || new Set(continueIds).size !== continueIds.length ||
      continueIds.some(id => !ticket.targets.some(t => optIn(t) && t.executionId === id))) {
    throw new EvaluationError('invalid_request', 400);
  }
  const targets = ticket.targets.filter(t => !optIn(t) || continueIds.includes(t.executionId!));
  if (!targets.length) throw new EvaluationError('invalid_request', 400);
  try {
    // Do expensive checks outside the write transaction. Never discover extra
    // targets on confirmation, even if another batch has since been frozen.
    const { checks } = await inspect(context, { roundId, strategies: strategyIds }, targets);
    const snapshots = await Promise.all(checks.values());
    return control.transaction(() => {
      if (replay()) return receipt;
      if (!same(ticket, control.planTicket(planId))) stale();
      const allocation = uuidPattern.test(roundId) ? rounds.allocation(roundId) : undefined;
      const assignments = indexAssignments(allocation ? [allocation] : []);
      const config = context.config();
      const createdAt = new Date().toISOString();
      for (const [index, target] of targets.entries()) {
        const { batchId, strategy, digest, model, revision, answers, awaiting, planned, action } = target;
        const parent = control.batch(batchId);
        const path = join(control.root, 'batches', batchId);
        if (!parent || parent.state !== 'frozen' || parent.frozen_digest !== digest ||
            rounds.roundId(batchId) !== allocation?.round.id || !same(config.models.get(model.id), model)) stale();
        if (!roundParent({ managed: parent, path, id: batchId, label: parent.label, roundId: allocation?.round.id },
          assignments, allocation?.round.total ?? planned)) stale();
        let executionId = target.executionId;
        const current = control.executions(batchId).filter(e => e.strategy === strategy).at(-1);
        if (current?.id !== executionId || current?.revision !== revision || current?.plan_digest !== target.planDigest ||
            current && (current.original !== path || current.source_digest !== digest || control.activeModel(current.id))) stale();
        const create = action === 'create' || action === 'retry';
        if (create) {
          const data = { planId, batchId, sourceDigest: digest, model: target.descriptor, image: target.image,
            strategy, version: target.version, maintenance: target.maintenance, usable: true };
          executionId = control.reserveExecution(batchId, strategy, path, digest, model, data).batch_id;
        }
        if (!executionId) stale();
        const schedule: Schedule = { planId, roundId, batchId, strategy, createdAt, planned, answers, awaiting, digest,
          initialGraded: target.initialGraded, checkpoints: target.checkpoints };
        const job = control.insertJob(executionId, action === 'resume' ? 'resume' : 'start', { schedule },
          index === 0 ? { requestId, input } : undefined);
        if (!create) control.updateBatch(executionId, 'queued', null, job.id);
      }
      for (const snapshot of snapshots) snapshot.verifyStable();
      control.db.prepare('DELETE FROM previews WHERE id = ?').run(planId);
      return receipt;
    });
  } catch (error) {
    if (replay()) return receipt;
    if (error instanceof EvaluationError && ['conflict', 'preview_expired'].includes(error.code)) throw error;
    stale();
  }
}
