import type { projectReport } from './report.ts';

type Report = ReturnType<typeof projectReport>;
export type ComparisonBasis = 'current' | 'bird';

export function comparisonScore(row: Report['rows'][number], basis: ComparisonBasis) {
  const value = basis === 'bird' ? row.birdEx : row.ex;
  return row.scorerVersion && (value === 0 || value === 1) ? value : null;
}

export function reportTotals(report: Report, basis: ComparisonBasis) {
  function cost(key: keyof Report['rows'][number]['cost']) {
    const values = report.rows.flatMap(row => row.cost[key] ?? []);
    return { count: values.length, total: values.length ? values.reduce((a, b) => a + b) : null };
  }
  const valid = report.rows.flatMap(row => comparisonScore(row, basis) ?? []);
  return { descriptions: report.descriptions, overall: { numerator: valid.filter(Boolean).length, denominator: valid.length },
    cost: { input: cost('input'), output: cost('output'), durationMs: cost('durationMs'), tools: cost('tools') } };
}

export function compareReports(left: Report, right: Report, basis: ComparisonBasis) {
  const byId = new Map(right.rows.map(row => [row.questionId, row]));
  const counts = { both: 0, leftOnly: 0, rightOnly: 0, neither: 0, unpaired: 0 };
  const rows = left.rows.map(a => {
    const b = byId.get(a.questionId);
    if (!b || !byId.delete(a.questionId)) throw new Error('执行题单不一致。');
    const x = comparisonScore(a, basis), y = comparisonScore(b, basis);
    const unknownVersion = (!a.scorerVersion && a.ex !== null) || (!b.scorerVersion && b.ex !== null);
    const reason = unknownVersion ? '评分版本未知' :
      x === null || y === null ? (basis === 'bird' ? '缺少原版 EX' : '缺少有效判分') :
      basis === 'current' && a.scorerVersion !== b.scorerVersion ? '评分版本不一致' : undefined;
    const outcome: keyof typeof counts = reason ? 'unpaired' :
      x ? y ? 'both' : 'leftOnly' : y ? 'rightOnly' : 'neither';
    counts[outcome]++;
    return { questionId: a.questionId, left: a, right: b, outcome, reason };
  });
  if (byId.size || left.rows.length !== right.rows.length) throw new Error('执行题单不一致。');
  const paired = rows.length - counts.unpaired;
  function pairedTotals(key: keyof Report['rows'][number]['cost']) {
    let count = 0, left = 0, right = 0;
    for (const row of rows) {
      const a = row.left.cost[key], b = row.right.cost[key];
      if (row.outcome !== 'both' || a === undefined || b === undefined) continue;
      count++;
      left += a;
      right += b;
    }
    return { count, left: count ? left : null, right: count ? right : null };
  }
  const pairedCost = { input: pairedTotals('input'), output: pairedTotals('output'),
    durationMs: pairedTotals('durationMs'), tools: pairedTotals('tools') };
  return { basis, rows, counts, paired, pairedCost, net: paired ? counts.rightOnly - counts.leftOnly : null,
    left: { ...reportTotals(left, basis), correct: counts.both + counts.leftOnly },
    right: { ...reportTotals(right, basis), correct: counts.both + counts.rightOnly } };
}
