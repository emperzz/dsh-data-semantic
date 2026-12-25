import { comparisonScore, summarizePairs, type ComparisonBasis } from '../../semantic-eval/src/report-comparison.ts';
import { defaultPair, type ComparisonPair, type Strategy } from '../../semantic-eval/src/strategies.ts';
import type { EvaluationBatch, EvaluationComparison, EvaluationOverview, EvaluationRow } from '../../semantic-plugin/src/evaluation-api.ts';

type Pair = EvaluationComparison['rows'][number];
type Entry = EvaluationOverview['entries'][number];
type SingleRow = { questionId: number; outcome: 'unpaired'; reason: string } &
  ({ left: EvaluationRow; right?: never } | { left?: never; right: EvaluationRow });
type AnalysisRow = Pair | SingleRow;
// Keep the verified execution identities with the rows, even in a group spanning batches.
// Keep only a count for gaps without a verified source of question IDs.
export type Segment = {
  pair: ComparisonPair; batchId: string; leftBatch?: EvaluationBatch; rightBatch?: EvaluationBatch;
  rows: AnalysisRow[]; gap: string; omitted: number; unavailable?: Strategy[];
  // With only C present, A/B still has no scores or evidence to display.
  unreported?: Pick<EvaluationRow, 'questionId' | 'maintenance'>[];
};

function missingSide(id: Strategy, entry?: Entry) {
  if (entry?.report) return '';
  if (!entry) return id + ' 未创建执行';
  if (entry.batch.availability === 'unavailable') return id + ' 报告不可用';
  return id + (entry.batch.controlState === 'prepare_failed' ? ' 准备失败' : ' 准备中');
}

export function batchSegment(parent: EvaluationBatch,
  entries: Record<Strategy, Entry | undefined> & { pair: ComparisonPair; comparison?: EvaluationComparison }, unfrozen = false): Segment {
  const { pair } = entries;
  if (parent.availability === 'unavailable') {
    return { pair, batchId: parent.batchId, gap: '冻结题单不可用', rows: [], omitted: parent.planned ?? 0,
      unavailable: [pair.left, pair.right] };
  }
  const left = entries[pair.left], right = entries[pair.right];
  const gap = unfrozen ? '尚未冻结' :
    [missingSide(pair.left, left), missingSide(pair.right, right)].filter(Boolean).join('、');
  const available = left?.report ?? right?.report;
  const rows = entries.comparison?.rows ?? available?.rows.map(row => ({
    questionId: row.questionId, outcome: 'unpaired' as const, reason: gap,
    ...(left?.report ? { left: row } : { right: row }),
  })) ?? [];
  const unavailable = [pair.left, pair.right].filter(id => entries[id]?.batch.availability === 'unavailable');
  return { pair, batchId: parent.batchId, gap, rows, unavailable, omitted: available ? 0 : parent.planned ?? 0,
    unreported: available ? undefined : entries.C?.report?.rows.map(({ questionId, maintenance }) => ({ questionId, maintenance })),
    leftBatch: left?.report && left.batch, rightBatch: right?.report && right.batch };
}

export function unpairedReason(row: AnalysisRow, pair: ComparisonPair) {
  if (!row.left || !row.right || (row.reason !== '缺少有效判分' && row.reason !== '缺少原版 EX')) return row.reason;
  const basis = row.reason === '缺少原版 EX' ? 'bird' : 'current';
  function missing(id: Strategy, item: EvaluationRow) {
    if (comparisonScore(item, basis) !== null) return '';
    return id + ' ' + (item.ex === null ? item.reason.label : row.reason);
  }
  return [missing(pair.left, row.left), missing(pair.right, row.right)].filter(Boolean).join('、');
}

export function inPairFilter(row: AnalysisRow, filter: string, pair: ComparisonPair) {
  return !filter || row.outcome === filter || (row.outcome === 'unpaired' && unpairedReason(row, pair) === filter);
}

export function analyze(segments: Segment[], basis: ComparisonBasis, pair = defaultPair,
  totals?: Record<Strategy, Parameters<typeof summarizePairs>[1]>) {
  const rows: Pair[] = [], left: EvaluationRow[] = [], right: EvaluationRow[] = [];
  const reasons = new Map<string, number>();
  const add = (reason: string, count: number) => reasons.set(reason, (reasons.get(reason) ?? 0) + count);
  let total = 0;
  for (const segment of segments) {
    total += segment.rows.length + segment.omitted;
    if (segment.omitted) add(segment.gap, segment.omitted);
    for (const row of segment.rows) {
      if (row.left && row.right) rows.push(row);
      if (!totals && row.left) left.push(row.left);
      if (!totals && row.right) right.push(row.right);
      const reason = unpairedReason(row, pair);
      if (reason) add(reason, 1);
    }
  }
  const comparison = summarizePairs(rows, totals?.[pair.left] ?? { rows: left },
    totals?.[pair.right] ?? { rows: right }, basis, total);
  return { pair, comparison, reasons, segments };
}

export type Analysis = ReturnType<typeof analyze>;

export function dimensions({ left, right }: ComparisonPair) {
  return {
    target: '目标库', difficulty: '难度', evidence: '题目提示（evidence）', maintenance: '维护集归属',
    left: left + ' 当前失败原因', right: right + ' 当前失败原因',
  };
}
export type Dimension = keyof ReturnType<typeof dimensions>;
export type GroupSelection = { dimension: Dimension | ''; key?: string; metric?: keyof EvaluationRow['cost'] };

export const maintenanceNames = { maintenance: '维护集', holdout: '留出集', missing: '归属不可用' };

export function maintenanceText(label: EvaluationRow['maintenance']) {
  if (!label) return maintenanceNames.missing;
  const grant = label.group === 'maintenance' ? (label.exposed ? ' · 曾开放' : ' · 未开放') : '';
  return maintenanceNames[label.group] + grant + ' · 维护比例 ' + label.percent + '%';
}

export function maintenanceSummary(segments: Segment[]) {
  const versions = new Map<string, number>();
  let assigned = 0, exposed = 0, missing = 0;
  for (const segment of segments) {
    if (!segment.unreported) missing += segment.omitted;
    for (const row of segment.unreported ?? segment.rows) {
      const label = ('outcome' in row ? row.left ?? row.right : row).maintenance;
      if (!label) { missing++; continue; }
      versions.set(label.version, label.percent);
      if (label.group === 'maintenance') assigned++;
      if (label.exposed) exposed++;
    }
  }
  return { versions, assigned, exposed, missing };
}

function bucket(dimension: Dimension, segment: Segment, row?: AnalysisRow, omitted?: EvaluationRow['maintenance']) {
  const item = row?.left ?? row?.right;
  if (dimension === 'maintenance') {
    const key = (item?.maintenance ?? omitted)?.group ?? 'missing';
    return { key, label: maintenanceNames[key] };
  }
  if (dimension === 'target' || dimension === 'difficulty' || dimension === 'evidence') {
    if (!item) return { key: 'missing', label: '无可读摘要' };
    if (dimension === 'evidence') return item.hasEvidence
      ? { key: 'present', label: '有题目提示' } : { key: 'absent', label: '无题目提示' };
    const value = dimension === 'target' ? item.targetDb : item.difficulty;
    return { key: 'value:' + value, label: value || '未标注' };
  }
  const side = dimension;
  const source = row?.[side];
  if (!source) {
    const unavailable = segment.unavailable?.includes(segment.pair[side]);
    return unavailable ? { key: 'unavailable', label: '来源不可核实' } : { key: 'absent', label: '无覆盖' };
  }
  return { key: JSON.stringify([source.reason.status, source.reason.key]), label: source.reason.label };
}

// Partition only after matching. Each segment is visited once and remains scoped to its own batch.
export function groupAnalysis(scope: Analysis, dimension: Dimension | '') {
  const groups = new Map<string, { label: string; segments: Segment[] }>();
  if (dimension === 'maintenance') {
    for (const key of ['maintenance', 'holdout'] as const) groups.set(key, { label: maintenanceNames[key], segments: [] });
  }
  if (dimension) for (const segment of scope.segments) {
    const parts = new Map<string, Segment>();
    const part = (row?: AnalysisRow, omitted?: EvaluationRow['maintenance']) => {
      const { key, label } = bucket(dimension, segment, row, omitted);
      let slice = parts.get(key);
      if (!slice) {
        slice = { ...segment, rows: [], ...(segment.unreported && { omitted: 0, unreported: [] }) };
        parts.set(key, slice);
        if (!groups.has(key)) groups.set(key, { label, segments: [] });
        groups.get(key)!.segments.push(slice);
      }
      return slice;
    };
    if (segment.unreported) {
      for (const item of segment.unreported) {
        const slice = part(undefined, item.maintenance);
        slice.omitted++;
        slice.unreported!.push(item);
      }
    } else if (segment.omitted) part();
    for (const row of segment.rows) part(row).rows.push(row);
  }
  if (dimension === 'maintenance' && !groups.get('maintenance')!.segments.length && !groups.get('holdout')!.segments.length) {
    groups.delete('maintenance');
    groups.delete('holdout');
  }
  const result = Array.from(groups, ([key, { label, segments }]) => ({
    key, label, ...analyze(segments, scope.comparison.basis, scope.pair),
  }));
  return dimension === 'maintenance' ? result :
    result.sort((a, b) => b.comparison.paired - a.comparison.paired || a.label.localeCompare(b.label, 'zh-CN'));
}
