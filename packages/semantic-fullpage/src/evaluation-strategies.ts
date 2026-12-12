import { compareReports, comparisonScore, summarizePairs, type ComparisonBasis } from '../../semantic-eval/src/report-comparison.ts';
import type { EvaluationComparison, EvaluationOverview, EvaluationResultReport, EvaluationRoundOverview } from '../../semantic-plugin/src/evaluation-api.ts';

type Entry = EvaluationOverview['entries'][number];
type Pair = EvaluationComparison['rows'][number];
export type Drill = 'A' | 'B' | 'pairs' | 'overview';

export function batchStrategies(overview: Pick<EvaluationOverview, 'entries'>, basis: ComparisonBasis) {
  // Failed preparations can be retried. Only the published or pending execution occupies a strategy.
  const strategy = (id: 'A' | 'B') => {
    const entries = overview.entries.filter(({ batch }) => batch.conditions?.strategy === id);
    return entries.find(({ batch }) => batch.controlState !== 'prepare_failed') ?? entries.at(-1);
  };
  const A = strategy('A'), B = strategy('B');
  const comparison = A?.report && B?.report ? { ...compareReports(A.report, B.report, basis),
    leftBatch: A.batch, rightBatch: B.batch } : undefined;
  return { A, B, comparison };
}

export function unpairedReason(pair: Pair) {
  if (pair.reason !== '缺少有效判分' && pair.reason !== '缺少原版 EX') return pair.reason;
  const basis = pair.reason === '缺少原版 EX' ? 'bird' : 'current';
  const missing = (side: 'A' | 'B', item: Pair['left']) => {
    if (comparisonScore(item, basis) !== null) return '';
    return side + ' ' + (item.ex === null ? item.reason.label : pair.reason);
  };
  return [missing('A', pair.left), missing('B', pair.right)].filter(Boolean).join('、');
}

export function inPairFilter(row: Pair, filter: string) {
  return !filter || row.outcome === filter || (row.outcome === 'unpaired' && unpairedReason(row) === filter);
}

export function reasonCounts(rows: Pair[]) {
  const reasons = new Map<string, number>();
  for (const row of rows) {
    const reason = unpairedReason(row);
    if (reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  return reasons;
}

function missingSide(id: 'A' | 'B', entry?: Entry) {
  if (entry?.report) return '';
  if (!entry) return id + ' 未创建执行';
  if (entry.batch.availability === 'unavailable') return id + ' 报告不可用';
  return id + (entry.batch.controlState === 'prepare_failed' ? ' 准备失败' : ' 准备中');
}

export function roundStrategies(round: EvaluationRoundOverview, basis: ComparisonBasis) {
  const batches = round.batches.map(batch => {
    const { A, B, comparison } = batchStrategies(batch, basis);
    const gap = batch.parent.availability === 'unavailable' ? '冻结题单不可用' :
      !batch.questionIds.length ? '尚未冻结' : [missingSide('A', A), missingSide('B', B)].filter(Boolean).join('、');
    return { ...batch, A, B, comparison, gap };
  });
  const frozen = batches.reduce((n, batch) => n + batch.questionIds.length, 0);
  const unassigned = round.total - round.assigned;
  function strategy(id: 'A' | 'B') {
    const rows: EvaluationResultReport['rows'] = [];
    const summary: EvaluationResultReport['summary'] = {
      planned: round.total, published: 0, graded: 0, infrastructure: 0, incomplete: 0,
      selection: { numerator: 0, denominator: 0 }, sql: { numerator: 0, denominator: 0 },
      endToEnd: { numerator: 0, denominator: 0 },
    };
    const access = { assigned: 0, attempted: 0, incomplete: 0, called: 0, read: 0, unknown: 0 };
    const versions = new Set<string>(), materials = new Set<string>();
    let missing = 0, unavailable = 0, preparing = 0;
    for (const batch of batches) {
      const entry = batch[id];
      const size = batch.parent.planned!;
      if (batch.parent.availability === 'unavailable' || entry?.batch.availability === 'unavailable') unavailable += size;
      else if (!batch.questionIds.length || entry && !entry.report) preparing += size;
      else if (!entry) missing += size;
      if (!entry?.report) continue;
      const { report, batch: source } = entry;
      versions.add(JSON.stringify(source.conditions));
      if (source.conditions?.materialVersion) materials.add(source.conditions.materialVersion);
      for (const row of report.rows) rows.push({ ...row, batchId: source.batchId, executionId: source.executionId! });
      summary.graded += report.summary.graded;
      summary.infrastructure += report.summary.infrastructure;
      summary.published += report.summary.published;
      for (const key of ['selection', 'sql', 'endToEnd'] as const) {
        summary[key].numerator += report.summary[key].numerator;
        summary[key].denominator += report.summary[key].denominator;
      }
      if (report.descriptions) {
        for (const key of Object.keys(access) as (keyof typeof access)[]) access[key] += report.descriptions[key];
      }
    }
    const awaiting = rows.filter(row => row.state === 'awaiting_score').length;
    const pending = rows.filter(row => row.state === 'pending').length;
    summary.incomplete = round.total - summary.graded - summary.infrastructure;
    const mixedVersions = versions.size > 1 || rows.some(row => row.unknownScorer) ||
      new Set(rows.flatMap(row => row.scorerVersion ?? [])).size > 1;
    return { resultId: round.resultId, strategy: id, rows, summary, mixedVersions, observedAt: round.observedAt,
      awaiting, pending, missing, unavailable, preparing, materialCount: materials.size,
      descriptions: access.assigned ? access : undefined };
  }
  const A = strategy('A'), B = strategy('B');
  const rows = batches.flatMap(batch => batch.comparison?.rows ?? []);
  const comparison = summarizePairs(rows, A, B, basis, round.total);
  const reasons = reasonCounts(rows);
  for (const { gap, parent } of batches) {
    if (gap) reasons.set(gap, (reasons.get(gap) ?? 0) + parent.planned!);
  }
  if (unassigned) reasons.set('未分配', unassigned);
  return { A, B, batches, comparison, reasons, frozen, unassigned };
}
