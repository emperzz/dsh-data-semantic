import type { ReactNode } from 'react';
import { reportTotals } from '../../semantic-eval/src/report-comparison.ts';
import { isStrategy, strategies as definitions, strategyIds, type Strategy } from '../../semantic-eval/src/strategies.ts';
import type { EvaluationRoundOverview } from '../../semantic-plugin/src/evaluation-api.ts';
import { Cost, pairLabels, rate } from './evaluation-comparison.tsx';
import { methodName, VerdictCounts } from './evaluation-report.tsx';
import { states } from './evaluation-controls.tsx';
import { activeQuestions, roundLabel, shortId, timeLabel } from './evaluation-identity.ts';
import { Conditions } from './evaluation-descriptions.tsx';
import { analyze, inMaintenanceGroup, inPairFilter, type Segment } from './evaluation-groups.ts';
import { type Drill, type roundStrategies } from './evaluation-strategies.ts';

type Round = ReturnType<typeof roundStrategies>;
type Batch = Round['batches'][number];
type OpenBatch = (id: string, drill: Drill) => void;

function StrategyCard({ id, data, open }: { id: Strategy; data: Round; open: () => void }) {
  const side = data[id];
  const { summary, rows, unavailable, preparing, missing } = side;
  const status = unavailable ? '部分来源不可用' : summary.graded === summary.planned ? '完整判分' :
    rows.length ? '尚未判完' : preparing ? '尚未就绪' : '未运行';
  const { formal, cost, verdicts } = reportTotals(side, data.comparison.basis);
  return <section className="sw-eval-side" aria-label={'策略 ' + id}>
    <header className="sw-eval-action-bar"><h4>{id} · {definitions[id].name}</h4><span className="sw-eval-state">{status}</span></header>
    <dl>
      <div><dt>正式判分 / 总题数</dt><dd>{summary.graded} / {summary.planned}</dd></div>
      <div><dt>选库准确率</dt><dd>{rows.length ? rate(formal.selection) : '—'}</dd></div>
      <div><dt>选对库后的 SQL 准确率</dt><dd>{rows.length ? rate(formal.sql) : '—'}</dd></div>
      <div><dt>端到端准确率</dt><dd><strong>{rows.length ? rate(formal.endToEnd) : '—'}</strong></dd></div>
    </dl>
    <small>已发布评分 {summary.published} · 待答题 {side.pending} · 待评分 {side.awaiting} · 基础设施失败 {summary.infrastructure}</small>
    <small>未创建执行 {missing} · 尚未就绪 {preparing} · 不可核实 {unavailable} · 未分配 {data.unassigned}</small>
    {rows.length ? <>
      {data.comparison.basis.startsWith('review:') && <VerdictCounts counts={verdicts} />}
      <button type="button" className="sw-eval-filter" onClick={open}>查看 {id} 逐题结果</button>
      <Cost cost={cost} />
    </> : <small>暂无可读成绩</small>}
    {side.mixedVersions && <p className="sw-eval-condition-note">
      执行条件或评分版本混合或未知，请核对各批来源。
    </p>}
  </section>;
}

function BatchSide({ batch, id, open, membership }: { batch: Batch; id: Strategy; open: OpenBatch; membership: string }) {
  const entry = batch[id];
  const summary = entry?.report?.summary;
  const rates = entry?.report && reportTotals({ rows: entry.report.rows.filter(row => inMaintenanceGroup(row, membership)) }, batch.basis).formal;
  const status = entry?.batch.availability === 'unavailable' ? '报告不可用' :
    entry?.batch.controlState ? states[entry.batch.controlState] : batch.questionIds.length ? '未创建执行' : '—';
  return <div>
    <b>{id} · {status}</b>
    {entry?.batch.executionId && <small title={entry.batch.executionId}>执行 {shortId(entry.batch.executionId)}</small>}
    {entry?.batch.activeQuestionIds && <small>{activeQuestions(entry.batch.activeQuestionIds)}</small>}
    {entry?.batch.message && <p role="alert" className="sw-error">{entry.batch.message}</p>}
    {summary && rates && <>
      <small>判分 {summary.graded} / {summary.planned} · {membership && '组内 '}{methodName(batch.basis)} {rate(rates.endToEnd)}</small>
      <button type="button" className="sw-eval-filter" onClick={() => open(batch.parent.batchId, id)}>本批 {id} 逐题</button>
    </>}
    {!entry && !!batch.questionIds.length &&
      <button type="button" className="sw-eval-filter" onClick={() => open(batch.parent.batchId, 'overview')}>定位缺少 {id} 的批次</button>}
  </div>;
}

function BatchBreakdown({ batch, index, filter, open, renderComparison, segment, membership }: {
  batch: Batch; index: number; filter?: string; segment: Segment; membership: string; open: OpenBatch; renderComparison: (report: Segment) => ReactNode;
}) {
  const { parent, questionIds } = batch;
  const { gap, leftBatch, rightBatch } = segment;
  const labels = pairLabels(segment.pair);
  const matches = segment.rows.filter(row => inPairFilter(row, filter ?? '', segment.pair));
  if (filter && !matches.length && !(segment.omitted && (filter === gap || filter === 'unpaired'))) return null;
  const comparison = membership && batch.comparison
    ? analyze([segment], batch.comparison.basis, segment.pair).comparison : batch.comparison;
  return <section className="sw-eval-round-batch" aria-label={'批次 ' + shortId(parent.batchId)}>
    <div className="sw-eval-round-columns">
      <div>
        <h4>第 {index + 1} 批 · {filter !== undefined && '全批 '}{parent.planned} 题</h4>
        <small title={parent.batchId}>批次 {shortId(parent.batchId)} · {parent.controlState && states[parent.controlState]}</small>
        {parent.createdAt && <small>{timeLabel(parent.createdAt)}</small>}
        {parent.availability !== 'unavailable' &&
          <button type="button" className="sw-eval-filter" onClick={() => open(parent.batchId, 'overview')}>进入批次总览</button>}
      </div>
      {strategyIds.map(id => <BatchSide key={id} batch={batch} id={id} open={open} membership={membership} />)}
      <div>
        {comparison ? <>
          <b>{membership && '组内'}可比 {comparison.paired} / {comparison.paired + comparison.counts.unpaired}</b>
          <small>{labels.rightOnly} {comparison.counts.rightOnly} · {labels.leftOnly} {comparison.counts.leftOnly}</small>
          <button type="button" className="sw-eval-filter" onClick={() => open(parent.batchId, 'pairs')}>
            本批对照{filter !== undefined && ' · 匹配 ' + matches.length + ' 题'}
          </button>
        </> : <>
          <small>{gap}</small>
          {filter !== undefined && !!matches.length && <button type="button" className="sw-eval-filter"
            onClick={() => open(parent.batchId, 'pairs')}>本批对照 · 匹配 {matches.length} 题</button>}
        </>}
      </div>
    </div>
    {parent.message && <p role="alert" className="sw-error">{parent.message}</p>}
    {!!questionIds.length && !leftBatch && !rightBatch &&
      <small>已冻结题号 {(segment.unreported?.map(row => row.questionId) ?? questionIds).map(id => '#' + id).join('、')}</small>}
    {(leftBatch || rightBatch) && <Conditions a={leftBatch?.conditions} b={rightBatch?.conditions} />}
    {!!matches.length && filter !== undefined && renderComparison(segment)}
  </section>;
}

export function RoundOverview({ round, data, drill, filter, membership, onDrill, panel, planner, segments, onBatch, renderComparison }: {
  planner: ReactNode;
  round: EvaluationRoundOverview; membership: string; data: Round; drill: Drill; filter: string; onDrill: (view: Drill) => void;
  panel: ReactNode; segments: Segment[];
  onBatch: OpenBatch; renderComparison: (report: Segment) => ReactNode;
}) {
  const pairs = drill === 'pairs';
  const single = isStrategy(drill);
  const { batches, frozen, unassigned } = data;
  const selected = new Map(segments.map(segment => [segment.batchId, segment]));
  const fixed = round.resultId.startsWith('batch-');
  const empty = batches.every(batch => !batch.entries.length && batch.parent.availability !== 'unavailable');
  const labels = pairLabels(data.pair);
  const category = labels[filter as keyof typeof labels] ?? (filter || '全部题目');
  return <section className="sw-index sw-eval-pairs" aria-label="评测汇总">
    <header>
      <h3 title={round.resultId}>{roundLabel(round.resultId)} · {round.total} 题 · {batches.length} 批</h3>
      <p>数据集 {round.datasetLabel} · 模型 {round.modelLabel} · {single ? '策略 ' + drill : '策略 ' + strategyIds.join(' / ')}</p>
      <p>已分配 <strong>{round.assigned} / {round.total}</strong> 题 · 已核验冻结 {frozen} 题 · 未分配 {unassigned} 题</p>
      <small>{batches[0]?.parent.createdAt && (fixed ? '创建 ' : '首批 ') + timeLabel(batches[0].parent.createdAt) + ' · '}观察时间 {timeLabel(round.observedAt)}</small>
    </header>
    {empty && <p>尚未运行策略，暂无成绩。</p>}
    {drill !== 'overview' && strategyIds.some(id => data[id].unavailable) &&
      <p role="alert" className="sw-error">已排除不可核实的成绩，{strategyIds.map(id => id + ' ' + data[id].unavailable + ' 题').join('、')}。可返回评测总览核对来源。</p>}
    {drill !== 'overview' && <nav className="sw-eval-actions" aria-label="汇总结果层级">
      <button type="button" className="sw-eval-filter" onClick={() => onDrill('overview')}>返回评测总览</button>
      {strategyIds.map(id => !!data[id].rows.length && <button type="button" className="sw-eval-filter" key={id}
        aria-pressed={drill === id} onClick={() => onDrill(id)}>{id} 逐题结果</button>)}
      <button type="button" className="sw-eval-filter" aria-pressed={pairs} onClick={() => onDrill('pairs')}>同题差异</button>
    </nav>}
    {single && !data[drill].rows.length && <p role="alert">所选策略没有可读报告，请刷新或返回评测总览。</p>}
    {!single && panel}
    {drill === 'overview' && <>
      {planner}
      <h3>各策略成绩 · {methodName(data.comparison.basis)}</h3>
      <div className="sw-eval-comparison">
        {strategyIds.map(id => <StrategyCard key={id} id={id} data={data} open={() => onDrill(id)} />)}
      </div>
      <small>选库按已发布评分统计，SQL 仅计选对库且有所选判定的题。答题用量含重试，各项附记录完整的题数。不可核实的批次或执行不计成绩。</small>
    </>}
    {!single && <>
      <h3>批次覆盖与效果{pairs && ' · ' + category}</h3>
      {pairs && !segments.some(segment => segment.batchId && (segment.rows.some(row => inPairFilter(row, filter, segment.pair)) ||
        segment.omitted && (!filter || filter === 'unpaired' || segment.gap === filter))) &&
        <p>{filter === '未分配' ? '尚未分配的题目没有所属批次。' : '此类别没有匹配的批次。'}</p>}
      {batches.map((batch, index) => {
        const segment = selected.get(batch.parent.batchId);
        return segment && <BatchBreakdown key={batch.parent.batchId} batch={batch} index={index} segment={segment} membership={membership}
          filter={pairs ? filter : undefined} open={onBatch} renderComparison={renderComparison} />;
      })}
    </>}
  </section>;
}
