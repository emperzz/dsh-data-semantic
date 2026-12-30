import { closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, type Stats } from 'node:fs';
import { dirname, isAbsolute, join, parse, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { batchSnapshotDirectory, planDigest, matchesSnapshotMapping, readItem, readPlan, readPublishedScore,
  recoverableScore, workDigest, type BatchFiles } from '../../semantic-eval/src/batch.ts';
import { isRecord, parseJson } from '../../semantic-eval/src/inputs.ts';
import { canonicalModel, matchesModelReference } from '../../semantic-eval/src/model-gateway.ts';
import { checkResult } from '../../semantic-eval/src/report.ts';
import { EvaluationError, type BatchState, type BatchRecord, type ExecutionLink, type PreviewData } from './evaluation-control.ts';
import { roundScope, type EvaluationRounds, type RoundAllocation } from './evaluation-rounds.ts';

export const stamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u;

export type Plan = ReturnType<typeof readPlan>;
export type Item = ReturnType<typeof readItem>;
type FileIdentity = Pick<Stats, 'dev' | 'ino'>;
export type BatchLocation = { path: string; managed?: BatchRecord; link?: ExecutionLink; identity?: FileIdentity; invalidLink?: boolean };
export type Entry = BatchLocation & { id: string; label: string; roundId?: string };

export type BatchSource = { parent: Entry; allocation?: ReturnType<EvaluationRounds['allocation']> };

export class LocationMismatch extends Error {}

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

function checkBatchRoot(entry: BatchLocation, ancestors = true) {
  const root = entry.path;
  if (ancestors) checkParents(root, parse(root).root);
  const identity = pathType(root, true);
  if (entry.identity && !sameFile(identity, entry.identity)) throw new Error('Batch replaced');
  // Only these fields identify the directory. A changing access time must not
  // split overlapping reads of the same verified parent into separate workers.
  entry.identity ??= { dev: identity.dev, ino: identity.ino };
}

export function registeredFiles(entry: BatchLocation, onRead?: (file: Stats) => void): BatchFiles {
  return guardedFiles(entry, true, onRead);
}

function guardedFiles(entry: BatchLocation, ancestors: boolean, onRead?: (file: Stats) => void): BatchFiles {
  const root = entry.path;
  const check = (path: string) => {
    const inside = relative(root, path);
    if (!inside || inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)) throw new Error('Invalid record boundary');
    checkBatchRoot(entry, ancestors);
  };
  return {
    json: (path) => {
      check(path);
      const value = readJson(path, root, onRead);
      if (path.endsWith('results.json') ? !Array.isArray(value) : !isRecord(value)) throw new Error('Invalid published record');
      checkBatchRoot(entry, ancestors);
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
      checkBatchRoot(entry, ancestors);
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
export function frozenPlan(parent: Entry) {
  try {
    return checkedPlan(parent, registeredFiles(parent));
  } catch {
    throw new EvaluationError('frozen_batch_unavailable');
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

export function officialScores(entry: Entry, plan: Plan) {
  let lastPublished = 0;
  const files = registeredFiles(entry, ({ mtimeMs }) => { lastPublished = Math.max(lastPublished, mtimeMs); });
  for (const question of plan.questions) {
    const result = readPublishedScore(entry.path, question.question_id, files);
    checkResult(result, question);
    if (result?.ex !== 0 && result?.ex !== 1) throw new Error('Official grade unavailable');
  }
  return new Date(lastPublished).toISOString();
}

export function preparing(entry: Entry) {
  return entry.managed?.state === 'preparing' || entry.managed?.state === 'prepare_failed';
}

export function publishedPlan(location: BatchLocation, files = registeredFiles(location), state = location.managed?.state) {
  if (state === 'preparing' || state === 'prepare_failed') throw new EvaluationError('batch_unavailable');
  const plan = checkedPlan(location, files);
  if (plan.kind) throw new EvaluationError('execution_required');
  return plan;
}

export function checkedExecution(location: BatchLocation, parent: Plan, state: BatchState | undefined,
  expected: Set<number> | undefined, visit: (item: Item, files: BatchFiles) => void, report?: { questionId?: number }) {
  const plan = publishedPlan(location, registeredFiles(location), state);
  // A read-only scan verifies the full chain at the plan and again before returning.
  // Every access still checks the canonical root and its identity, plus all descendants.
  const files = guardedFiles(location, !report);
  const questionId = report?.questionId;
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
  if (report) checkBatchRoot(location);
  return plan;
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

export function fullFixed(plan: Plan) {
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
      (plan.source.digest !== undefined && plan.source.digest !== input.source.digest) ||
      JSON.stringify(canonicalModel(input.model)) !== JSON.stringify(plan.model) ||
      plan.questions.length !== assignment.ids.length ||
      plan.questions.some((question, index) => question.question_id !== assignment.ids[index])) {
    throw new EvaluationError('frozen_batch_unavailable');
  }
  return plan;
}

export function verifiedBatchPlan({ parent, allocation }: BatchSource) {
  if (!parent.roundId) {
    const plan = frozenPlan(parent);
    if (plan.sampled) throw new EvaluationError('frozen_batch_unavailable');
    return plan;
  }
  const plan = allocation && roundParent(parent, indexAssignments([allocation]), allocation.round.total);
  if (!plan) throw new EvaluationError('frozen_batch_unavailable');
  return plan;
}

// Direct commands and reviews must verify the same sampling receipt
// that the report worker receives with the batch.
export function managedParentPlan(parent: Entry, rounds: Pick<EvaluationRounds, 'allocation'>) {
  return verifiedBatchPlan({ parent, allocation: parent.roundId ? rounds.allocation(parent.roundId) : undefined });
}

export function verifyExecutionSource(parent: Plan, plan: Plan) {
  if (!plan.execution || !matchesModelReference(parent.model, plan.model) ||
      parent.source.kind !== plan.source.kind || parent.source.digest !== plan.source.digest ||
      parent.snapshot_id !== plan.snapshot_id || parent.dataset_total !== plan.dataset_total ||
      parent.sampled !== plan.sampled || (parent.sampled && JSON.stringify(parent.model) !== JSON.stringify(plan.model)) ||
      JSON.stringify(parent.questions) !== JSON.stringify(plan.questions) ||
      JSON.stringify(parent.snapshot) !== JSON.stringify(plan.snapshot)) {
    throw new EvaluationError('unverified_execution');
  }
}

export function expectedGrades(allocation?: BatchSource['allocation']) {
  return new Map(allocation?.grades.map(row => [row.executionId, new Set<number>(JSON.parse(row.ids))]));
}

export function readControl<T>(first: BatchLocation, read: (db: DatabaseSync) => T) {
  // The path comes only from the registered batch store, never from a query.
  const file = join(dirname(dirname(first.path)), 'control.sqlite');
  pathType(file, false);
  const db = new DatabaseSync(file, { readOnly: true });
  try { return read(db); }
  finally { db.close(); }
}
