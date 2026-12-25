import { compareReports, scoreSummary, type ComparisonBasis } from '../../semantic-eval/src/report-comparison.ts';
import { defaultPair, mapStrategies, type Strategy } from '../../semantic-eval/src/strategies.ts';
import { analyze, batchSegment, type Segment } from './evaluation-groups.ts';
import type { EvaluationOverview, EvaluationResultReport, EvaluationRoundOverview } from '../../semantic-plugin/src/evaluation-api.ts';

export type Drill = Strategy | 'pairs' | 'overview';

export function batchStrategies(overview: Pick<EvaluationOverview, 'entries' | 'questionIds' | 'questionGroups'>, basis: ComparisonBasis, pair = defaultPair) {
  // Failed preparations can be retried. Only the published or pending execution occupies a strategy.
  const entries = mapStrategies(id => {
    const matches = overview.entries.filter(({ batch }) => batch.conditions?.strategy === id);
    return matches.find(({ batch }) => batch.controlState !== 'prepare_failed') ?? matches.at(-1);
  });
  const left = entries[pair.left], right = entries[pair.right];
  const comparison = left?.report && right?.report ? { ...compareReports(left.report, right.report, basis),
    leftBatch: left.batch, rightBatch: right.batch } : undefined;
  // A verified question list can show coverage gaps even before either side exists.
  const unreported = !left?.report && !right?.report && overview.questionIds?.length
    ? overview.questionIds.map((questionId, i) => ({ questionId, maintenance: overview.questionGroups?.[i] })) : undefined;
  return { ...entries, pair, comparison, unreported };
}

export function roundStrategies(round: EvaluationRoundOverview, basis: ComparisonBasis, pair = defaultPair) {
  const batches = round.batches.map(batch => {
    const entries = batchStrategies(batch.parent.availability === 'unavailable' ? { entries: [] } : batch, basis, pair);
    const segment = batchSegment(batch.parent, entries, !batch.questionIds.length);
    return { ...batch, ...entries, segment };
  });
  const frozen = batches.reduce((n, batch) => n + batch.questionIds.length, 0);
  const unassigned = round.total - round.assigned;
  function strategy(id: Strategy) {
    const rows: EvaluationResultReport['rows'] = [];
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
    }
    const summary = scoreSummary(rows, round.total, rows.filter(row => row.state === 'infrastructure_failure').length);
    const awaiting = rows.filter(row => row.state === 'awaiting_score').length;
    const pending = rows.filter(row => row.state === 'pending').length;
    const mixedVersions = versions.size > 1 || rows.some(row => row.unknownScorer) ||
      new Set(rows.flatMap(row => row.scorerVersion ?? [])).size > 1;
    return { resultId: round.resultId, strategy: id, rows, summary, mixedVersions, observedAt: round.observedAt,
      awaiting, pending, missing, unavailable, preparing, materialCount: materials.size };
  }
  const totals = mapStrategies(strategy);
  const segments: Segment[] = batches.map(batch => batch.segment);
  if (unassigned) segments.push({ pair, batchId: '', rows: [], gap: '未分配', omitted: unassigned });
  return { ...totals, batches, frozen, unassigned, ...analyze(segments, basis, pair, totals) };
}
