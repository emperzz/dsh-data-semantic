import type { readDataset } from './dataset.ts';
import type { readPlan } from './batch.ts';
import { defaultMaintenancePercent, maintenanceCount, validMaintenancePercent } from './maintenance-percent.ts';
import { digest } from './material.ts';

// Version is also the fixed seed. Neither the ratio nor the current grant enters the order.
export const maintenanceAlgorithm = 'maintenance-sha256-v1';
export type MaintenanceGroup = 'maintenance' | 'holdout';
export type MaintenanceLabel = { group: MaintenanceGroup; percent: number };

// Build once from the complete managed dataset. A batch only selects entries from it.
export function maintenanceIndex({ basis, percent, databases }: ReturnType<typeof maintenanceSplit>) {
  const candidates = new Set(databases.map(row => row.database));
  const index = new Map<number, { database: string; label: MaintenanceLabel }>();
  for (const row of databases) {
    for (const group of ['maintenance', 'holdout'] as const) {
      for (const id of row[group]) index.set(id, { database: row.database, label: { group, percent } });
    }
  }
  return (plan: ReturnType<typeof readPlan>) => {
    if (basis.dataset !== (plan.source.kind ?? 'bird-dev') || basis.sha256 !== plan.source.digest ||
        index.size !== plan.dataset_total || candidates.size !== plan.snapshot.length ||
        plan.snapshot.some(db => !db.db_id || !candidates.has(db.db_id)) ||
        plan.questions.some(q => index.get(q.question_id)?.database !== q.db_id)) return;
    return new Map(plan.questions.map(q => [q.question_id, index.get(q.question_id)!.label]));
  };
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
