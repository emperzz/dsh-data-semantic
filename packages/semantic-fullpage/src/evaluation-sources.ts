import type { EvaluationBatch, EvaluationBatches, EvaluationExecutions, EvaluationOverview, EvaluationResults, EvaluationRoundOverview } from '../../semantic-plugin/src/evaluation-api.ts';

function unavailable(batch: EvaluationBatch) {
  return batch.availability === 'unavailable' ? [batch.executionId ?? batch.batchId] : [];
}

function failedEntries(entries: EvaluationOverview['entries']) {
  return entries.flatMap(({ batch }) => unavailable(batch));
}

export function unavailableSources(view: string, value: unknown) {
  switch (view) {
    case 'batches': return (value as EvaluationBatches).batches.flatMap(unavailable);
    case 'results': {
      const { completed, inProgress } = value as EvaluationResults;
      return [...completed, ...inProgress].flatMap(result => result.unavailableSource ?? []);
    }
    case 'executions': return (value as EvaluationExecutions).executions.flatMap(unavailable);
    case 'overview': return failedEntries((value as EvaluationOverview).entries);
    case 'round-overview': return (value as EvaluationRoundOverview).batches.flatMap(({ parent, entries }) =>
      [...unavailable(parent), ...failedEntries(entries)]);
    default: return [];
  }
}

// A successful read is only allowed to restore a source if it started after
// the last confirmed loss. A retained value keeps its original observation.
export type Revocations = ReadonlyMap<string, number>;

export function revoked(losses: Revocations, id: string | undefined, observation: number) {
  return !!id && (losses.get(id) ?? 0) > observation;
}

export function verifiedEntries(entries: EvaluationOverview['entries'], losses: Revocations, observation: number) {
  if (!entries.some(({ batch }) => revoked(losses, batch.executionId, observation))) return entries;
  return entries.map(entry => {
    const { batch } = entry;
    if (batch.availability === 'unavailable' || !revoked(losses, batch.executionId, observation)) return entry;
    return { batch: { ...batch, availability: 'unavailable' as const, actions: [], message: '无法核验该执行，请恢复记录后刷新。' } };
  });
}

export function verifiedRound(round: EvaluationRoundOverview, list: EvaluationBatches | undefined, losses: Revocations,
  observation: number): EvaluationRoundOverview {
  const missing = new Set(list?.batches.filter(b => b.availability === 'unavailable').map(b => b.batchId));
  if (!losses.size && !missing.size) return round;
  let changed = false;
  const batches = round.batches.map(batch => {
    const { parent } = batch;
    if (missing.has(parent.batchId) || revoked(losses, parent.batchId, observation)) {
      changed = true;
      return { parent: { ...parent, availability: 'unavailable' as const, actions: [],
        message: '无法核验所属批次的冻结题单，请恢复原题单后刷新。' }, questionIds: [], entries: [] };
    }
    const entries = verifiedEntries(batch.entries, losses, observation);
    if (entries === batch.entries) return batch;
    changed = true;
    return { ...batch, entries };
  });
  return changed ? { ...round, batches } : round;
}
