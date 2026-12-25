import type { projectReport } from './report.ts';

type Report = ReturnType<typeof projectReport>;
export type ComparisonBasis = 'current' | 'bird';

export function comparisonScore(row: Report['rows'][number], basis: ComparisonBasis) {
  const value = basis === 'bird' ? row.birdEx : row.ex;
  return row.scorerVersion && (value === 0 || value === 1) ? value : null;
}

type Rows = Pick<Report, 'rows'>;

// An absent selection flag means no score was published. A published infrastructure
// failure still has a selection result, even when it has no usable EX.
type ScoreRow = { selectedTarget?: boolean; ex: number | null };

export function formalAccuracy(rows: ScoreRow[]) {
  const published = rows.filter(row => row.selectedTarget !== undefined);
  const graded = published.filter(row => row.ex === 0 || row.ex === 1);
  const selected = graded.filter(row => row.selectedTarget);
  return {
    selection: { numerator: published.filter(row => row.selectedTarget).length, denominator: published.length },
    sql: { numerator: selected.filter(row => row.ex === 1).length, denominator: selected.length },
    endToEnd: { numerator: graded.filter(row => row.ex === 1).length, denominator: graded.length },
  };
}

export function scoreSummary(rows: ScoreRow[], planned: number, infrastructure: number) {
  const rates = formalAccuracy(rows);
  const graded = rates.endToEnd.denominator;
  return { planned, graded, published: rates.selection.denominator,
    incomplete: planned - graded - infrastructure, infrastructure, ...rates };
}

export function reportTotals(report: Rows, basis: ComparisonBasis) {
  function cost(key: keyof Report['rows'][number]['cost']) {
    const values = report.rows.flatMap(row => row.cost[key] ?? []);
    const total = values.length ? values.reduce((a, b) => a + b) : null;
    return { count: values.length, total, average: total === null ? null : total / values.length };
  }
  const valid = report.rows.flatMap(row => comparisonScore(row, basis) ?? []);
  return { formal: formalAccuracy(report.rows), overall: { numerator: valid.filter(Boolean).length, denominator: valid.length },
    cost: { input: cost('input'), output: cost('output'), durationMs: cost('durationMs') } };
}

function matchQuestions(left: Report, right: Report, basis: ComparisonBasis) {
  const byId = new Map(right.rows.map(row => [row.questionId, row]));
  const rows = left.rows.map(a => {
    const b = byId.get(a.questionId);
    if (!b || !byId.delete(a.questionId)) throw new Error('执行题单不一致。');
    const x = comparisonScore(a, basis), y = comparisonScore(b, basis);
    const unknownVersion = a.unknownScorer || b.unknownScorer ||
      (!a.scorerVersion && a.ex !== null) || (!b.scorerVersion && b.ex !== null);
    const reason = unknownVersion ? '评分版本未知' :
      x === null || y === null ? (basis === 'bird' ? '缺少原版 EX' : '缺少有效判分') :
      basis === 'current' && a.scorerVersion !== b.scorerVersion ? '评分版本不一致' : undefined;
    const outcome: 'unpaired' | 'both' | 'leftOnly' | 'rightOnly' | 'neither' = reason ? 'unpaired' :
      x ? y ? 'both' : 'leftOnly' : y ? 'rightOnly' : 'neither';
    return { questionId: a.questionId, left: a, right: b, outcome, reason };
  });
  if (byId.size || left.rows.length !== right.rows.length) throw new Error('执行题单不一致。');
  return rows;
}

export function compareReports(left: Report, right: Report, basis: ComparisonBasis) {
  const rows = matchQuestions(left, right, basis);
  return summarizePairs(rows, left, right, basis, rows.length);
}

// Match only within a frozen batch. A wider scope can have additional questions
// with no pair of reports, but no additional costs or answers for those gaps.
export function summarizePairs(rows: ReturnType<typeof matchQuestions>, left: Rows, right: Rows, basis: ComparisonBasis, total: number) {
  const counts = { both: 0, leftOnly: 0, rightOnly: 0, neither: 0, unpaired: total - rows.length };
  let complete = 0, delta = 0;
  for (const row of rows) {
    counts[row.outcome]++;
    if (row.outcome === 'unpaired') continue;
    const a = row.left.cost, b = row.right.cost;
    if (a.input == null || a.output == null || b.input == null || b.output == null) continue;
    complete++;
    delta += b.input + b.output - a.input - a.output;
  }
  const paired = total - counts.unpaired;
  const net = paired ? counts.rightOnly - counts.leftOnly : null;
  const difference = paired && paired === complete ? delta : null;
  const tokens = { complete, difference, perGain: difference !== null && net !== null && net > 0 ? difference / net : null };
  function pairedTotals(key: keyof Report['rows'][number]['cost']) {
    let count = 0, left = 0, right = 0;
    for (const row of rows) {
      const a = row.left.cost[key], b = row.right.cost[key];
      if (row.outcome !== 'both' || a == null || b == null) continue;
      count++;
      left += a;
      right += b;
    }
    return { count, left: count ? left : null, right: count ? right : null };
  }
  const pairedCost = { input: pairedTotals('input'), output: pairedTotals('output'),
    durationMs: pairedTotals('durationMs') };
  return { basis, rows, counts, paired, pairedCost, net, tokens,
    left: { ...reportTotals(left, basis), correct: counts.both + counts.leftOnly },
    right: { ...reportTotals(right, basis), correct: counts.both + counts.rightOnly } };
}
