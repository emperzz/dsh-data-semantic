import type { ReactNode } from 'react';
import type { EvaluationComparison, EvaluationRoundOverview } from '../../semantic-plugin/src/evaluation-api.ts';
import { Cost, labels, names, Pairs, rate } from './evaluation-comparison.tsx';
import { states } from './evaluation-controls.tsx';
import { Conditions, DescriptionSummary } from './evaluation-descriptions.tsx';
import { inPairFilter, type Drill, type roundStrategies } from './evaluation-strategies.ts';

type Round = ReturnType<typeof roundStrategies>;
type Batch = Round['batches'][number];
type Strategy = 'A' | 'B';
type OpenBatch = (id: string, drill: Drill) => void;
const strategies = ['A', 'B'] as const;

function StrategyCard({ id, data, open }: { id: Strategy; data: Round; open: () => void }) {
  const side = data[id];
  const { summary, rows, unavailable, preparing, missing } = side;
  const status = unavailable ? '部分来源不可用' : summary.graded === summary.planned ? '完整判分' :
    rows.length ? '尚未判完' : preparing ? '尚未就绪' : '未运行';
  const cost = id === 'A' ? data.comparison.left.cost : data.comparison.right.cost;
  return <section className="sw-eval-side" aria-label={'策略 ' + id}>
    <header className="sw-eval-action-bar"><h4>{id} · {names[id]}</h4><span className="sw-eval-state">{status}</span></header>
    <dl>
      <div><dt>正式判分 / 总题数</dt><dd>{summary.graded} / {summary.planned}</dd></div>
      <div><dt>选库准确率</dt><dd>{rows.length ? rate(summary.selection) : '—'}</dd></div>
      <div><dt>选对库后的 SQL 准确率</dt><dd>{rows.length ? rate(summary.sql) : '—'}</dd></div>
      <div><dt>端到端 EX</dt><dd><strong>{rows.length ? rate(summary.endToEnd) : '—'}</strong></dd></div>
    </dl>
    <small>已发布评分 {summary.published} · 待答题 {side.pending} · 待评分 {side.awaiting} · 基础设施失败 {summary.infrastructure}</small>
    <small>未创建执行 {missing} · 尚未就绪 {preparing} · 不可核实 {unavailable} · 未分配 {data.unassigned}</small>
    {rows.length ? <>
      <button type="button" className="sw-eval-filter" onClick={open}>查看 {id} 逐题结果</button>
      <Cost cost={cost} />
    </> : <small>暂无可读成绩</small>}
    {side.descriptions && <DescriptionSummary stats={side.descriptions} roundTotal={summary.planned} />}
    {side.mixedVersions && <p className="sw-eval-condition-note">
      {side.materialCount > 1 && '本轮使用 ' + side.materialCount + ' 个说明版本。'}执行条件或评分版本混合或未知，请核对各批来源。
    </p>}
  </section>;
}

function BatchSide({ batch, id, open }: { batch: Batch; id: Strategy; open: OpenBatch }) {
  const entry = batch[id];
  const summary = entry?.report?.summary;
  const status = entry?.batch.availability === 'unavailable' ? '报告不可用' :
    entry?.batch.controlState ? states[entry.batch.controlState] : batch.questionIds.length ? '未创建执行' : '—';
  return <div>
    <b>{id} · {status}</b>
    {entry?.batch.message && <p role="alert" className="sw-error">{entry.batch.message}</p>}
    {summary && <>
      <small>判分 {summary.graded} / {summary.planned} · EX {rate(summary.endToEnd)}</small>
      <button type="button" className="sw-eval-filter" onClick={() => open(batch.parent.batchId, id)}>本批 {id} 逐题</button>
    </>}
    {!entry && !!batch.questionIds.length &&
      <button type="button" className="sw-eval-filter" onClick={() => open(batch.parent.batchId, 'overview')}>定位缺少 {id} 的批次</button>}
  </div>;
}

function BatchBreakdown({ batch, index, filter, open, renderComparison }: {
  batch: Batch; index: number; filter?: string; open: OpenBatch; renderComparison: (report: EvaluationComparison) => ReactNode;
}) {
  const { parent, questionIds, comparison, gap } = batch;
  const matches = comparison?.rows.filter(row => inPairFilter(row, filter ?? ''));
  if (filter && !(matches?.length || gap && (filter === gap || filter === 'unpaired'))) return null;
  const shortId = parent.batchId.slice(6, 14);
  return <section className="sw-eval-round-batch" aria-label={'批次 ' + shortId}>
    <div className="sw-eval-round-columns">
      <div>
        <h4>第 {index + 1} 批 · {parent.planned} 题</h4>
        <small>{shortId} · {parent.controlState && states[parent.controlState]}</small>
        <button type="button" className="sw-eval-filter" onClick={() => open(parent.batchId, 'overview')}>进入批次总览</button>
      </div>
      {strategies.map(id => <BatchSide key={id} batch={batch} id={id} open={open} />)}
      <div>
        {comparison ? <>
          <b>可比 {comparison.paired} / {parent.planned}</b>
          <small>仅 B 对 {comparison.counts.rightOnly} · 仅 A 对 {comparison.counts.leftOnly}</small>
          <button type="button" className="sw-eval-filter" onClick={() => open(parent.batchId, 'pairs')}>
            本批对照{filter !== undefined && ' · 匹配 ' + matches!.length + ' 题'}
          </button>
        </> : <small>{gap}</small>}
      </div>
    </div>
    {parent.message && <p role="alert" className="sw-error">{parent.message}</p>}
    {!!questionIds.length && (!batch.A?.report && !batch.B?.report || filter !== undefined && gap) &&
      <small>已冻结题号 {questionIds.map(id => '#' + id).join('、')}</small>}
    {(batch.A?.report || batch.B?.report) && <Conditions a={batch.A?.report && batch.A.batch.conditions}
      b={batch.B?.report && batch.B.batch.conditions} />}
    {comparison && filter !== undefined && renderComparison(comparison)}
  </section>;
}

export function RoundOverview({ round, data, drill, filter, onDrill, onFilter, onBasis, onBatch, renderComparison }: {
  round: EvaluationRoundOverview; data: Round; drill: Drill; filter: string; onDrill: (view: Drill) => void;
  onFilter: (value: string) => void; onBasis: (basis: EvaluationComparison['basis']) => void;
  onBatch: OpenBatch; renderComparison: (report: EvaluationComparison) => ReactNode;
}) {
  const pairs = drill === 'pairs';
  const single = drill === 'A' || drill === 'B';
  const { comparison, reasons, batches, frozen, unassigned } = data;
  const fixed = round.resultId.startsWith('batch-');
  const empty = batches.every(batch => !batch.entries.length && batch.parent.availability !== 'unavailable');
  const category = labels[filter as keyof typeof labels] ?? (filter || '全部题目');
  return <section className="sw-index sw-eval-pairs" aria-label="整轮进度">
    <header>
      <h3>{fixed ? '全量固定批次 ' + round.resultId.slice(6, 14) : '轮次 ' + round.resultId.slice(-8)} · {round.total} 题 · {batches.length} 批</h3>
      <p>数据集 {round.datasetLabel} · 模型 {round.modelLabel} · {single ? '策略 ' + drill : '策略 A / B'} · 正式成绩按当前 EX 统计</p>
      <p>已分配 <strong>{round.assigned} / {round.total}</strong> 题 · 已核验冻结 {frozen} 题 · 未分配 {unassigned} 题</p>
      <small>观察时间 {new Date(round.observedAt).toLocaleString('zh-CN')}</small>
    </header>
    {empty && <p>尚未运行策略，暂无成绩。</p>}
    {drill !== 'overview' && !!(data.A.unavailable || data.B.unavailable) &&
      <p role="alert" className="sw-error">已排除不可核实的成绩，A {data.A.unavailable} 题、B {data.B.unavailable} 题。可返回整轮总览核对来源。</p>}
    {drill !== 'overview' && <nav className="sw-eval-actions" aria-label="整轮结果层级">
      <button type="button" className="sw-eval-filter" onClick={() => onDrill('overview')}>返回整轮总览</button>
      {strategies.map(id => !!data[id].rows.length && <button type="button" className="sw-eval-filter" key={id}
        aria-pressed={drill === id} onClick={() => onDrill(id)}>{id} 逐题结果</button>)}
      <button type="button" className="sw-eval-filter" aria-pressed={pairs} onClick={() => onFilter('')}>同题差异</button>
    </nav>}
    {single && !data[drill].rows.length && <p role="alert">所选策略没有可读报告，请刷新或返回整轮总览。</p>}
    {drill === 'overview' && <>
      <div className="sw-eval-comparison">
        {strategies.map(id => <StrategyCard key={id} id={id} data={data} open={() => onDrill(id)} />)}
      </div>
      <small>选库按已发布评分统计，SQL 仅计选对库且有 EX 的题。用量含重试，各项附记录完整的题数。不可核实的批次或执行不计成绩。</small>
    </>}
    {!single && <>
      {!empty && <Pairs report={comparison} filter={filter} onFilter={onFilter} onBasis={onBasis} drilling={pairs} reasons={reasons} />}
      <h3>批次覆盖与效果{pairs && ' · ' + category}</h3>
      {pairs && !comparison.rows.some(row => inPairFilter(row, filter)) && !batches.some(b => b.gap && (!filter || filter === 'unpaired' || b.gap === filter)) &&
        <p>{filter === '未分配' ? '尚未分配的题目没有所属批次。' : '此类别没有匹配的批次。'}</p>}
      {batches.map((batch, index) => <BatchBreakdown key={batch.parent.batchId} batch={batch} index={index}
        filter={pairs ? filter : undefined} open={onBatch} renderComparison={renderComparison} />)}
    </>}
  </section>;
}
