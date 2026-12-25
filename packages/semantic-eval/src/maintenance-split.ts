import type { readDataset } from './dataset.ts';
import type { readPlan } from './batch.ts';
import { defaultMaintenancePercent, maintenanceCount, validMaintenancePercent } from './maintenance-percent.ts';
import { digest } from './material.ts';

// Version is also the fixed seed. Neither the ratio nor the current grant enters the order.
export const maintenanceAlgorithm = 'maintenance-sha256-v1';
export type MaintenanceAssignment = ReturnType<typeof maintenanceSplit> & { exposed: number[] };
export type MaintenanceGroup = 'maintenance' | 'holdout';
export type MaintenanceLabel = { group: MaintenanceGroup; exposed: boolean; percent: number; version: string };

// Only the host sees the full assignment. Validate against the frozen input, including
// the questions outside this batch that determined each database's cutoff.
export function maintenanceIndex(plan: ReturnType<typeof readPlan>, scope: MaintenanceAssignment) {
  const { basis, percent, databases, exposed } = scope;
  const invalid = () => new Error('维护划分与冻结题集不符。');
  if (basis.algorithm !== maintenanceAlgorithm || basis.dataset !== (plan.source.kind ?? 'bird-dev') ||
      !plan.source.digest || basis.sha256 !== plan.source.digest || !validMaintenancePercent(percent)) throw invalid();
  const candidates = new Set(plan.snapshot.map(db => db.db_id));
  const index = new Map<number, { database: string; group: MaintenanceGroup }>();
  for (const row of databases) {
    if (!candidates.delete(row.database) ||
        row.maintenance.length !== maintenanceCount(row.maintenance.length + row.holdout.length, percent)) throw invalid();
    for (const group of ['maintenance', 'holdout'] as const) {
      for (const id of row[group]) {
        if (!Number.isSafeInteger(id) || id < 0 || index.has(id)) throw invalid();
        index.set(id, { database: row.database, group });
      }
    }
  }
  if (candidates.size || index.size !== plan.dataset_total || new Set(exposed).size !== exposed.length ||
      exposed.some(id => index.get(id)?.group !== 'maintenance') ||
      plan.questions.some(q => index.get(q.question_id)?.database !== q.db_id)) throw invalid();
  return index;
}

export function maintenanceSplit({ kind, questions, text }: ReturnType<typeof readDataset>, candidates: string[],
  percent = defaultMaintenancePercent) {
  if (!validMaintenancePercent(percent)) throw new Error('维护问答比例必须为 0 到 100 的整数。');
  const groups = new Map(candidates.toSorted().map(db => [db, [] as { id: number; rank: string }[]]));
  const seen = new Set<number>();
  for (const { question_id: id, db_id } of questions) {
    const group = groups.get(db_id);
    if (!group || seen.has(id)) throw new Error('维护题号或目标库无效。');
    seen.add(id);
    group.push({ id, rank: digest(JSON.stringify([maintenanceAlgorithm, kind, db_id, id])) });
  }
  const databases = Array.from(groups, ([database, group]) => {
    const ids = group.sort((a, b) => a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id - b.id).map(row => row.id);
    const n = maintenanceCount(ids.length, percent);
    return { database, maintenance: ids.slice(0, n), holdout: ids.slice(n) };
  });
  return { basis: { algorithm: maintenanceAlgorithm, dataset: kind, sha256: digest(text) }, percent, databases };
}
