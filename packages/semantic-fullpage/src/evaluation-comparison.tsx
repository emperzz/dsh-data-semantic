import { Fragment, type ReactNode } from 'react';
import { reportTotals, compareReports, comparisonScore, type ComparisonBasis } from '../../semantic-eval/src/report-comparison.ts';
import type { EvaluationBatch, EvaluationComparison, EvaluationOverview } from '../../semantic-plugin/src/evaluation-api.ts';
import { AccessLabel, Conditions, DescriptionSummary } from './evaluation-descriptions.tsx';
import { states } from './evaluation-controls.tsx';

export function ExecutionSelect({ label, executions, value, onChange }: {
  label: string; executions: EvaluationBatch[]; value: string; onChange: (id: string) => void;
}) {
  return <label className="sw-field">{label}
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {executions.map(entry => <option key={entry.executionId} value={entry.executionId}>
        {entry.conditions?.strategy ? '策略 ' + entry.conditions.strategy : '策略未知'}
        {' · ' + entry.executionId?.slice(5, 13)}
        {entry.controlState ? ' · ' + states[entry.controlState] : ''}
        {entry.createdAt && ' · ' + new Date(entry.createdAt).toLocaleString('zh-CN')}
        {entry.availability === 'unavailable' && ' · 不可用'}
      </option>)}
    </select>
  </label>;
}

const names = { A: '基础工具', B: '可查原生说明' };
const labels = { rightOnly: '仅 B 对', leftOnly: '仅 A 对', both: '双方都对', neither: '双方都错', unpaired: '不可比' };
const metrics = { input: '输入 token', output: '输出 token', durationMs: '耗时（毫秒）', tools: '工具调用' };
const costKeys = Object.keys(metrics) as (keyof typeof metrics)[];
const ratio = (n: number, d: number) => !d ? '—' : (100 * n / d).toFixed(1) + '%';
const rate = ({ numerator, denominator }: { numerator: number; denominator: number }) =>
  (denominator ? ratio(numerator, denominator) : '— 无有效题') + '（' + numerator + ' / ' + denominator + '）';
type Entry = EvaluationOverview['entries'][number];
type Pair = EvaluationComparison['rows'][number];
export type Drill = 'A' | 'B' | 'pairs' | 'overview';

export function batchStrategies(overview: EvaluationOverview, basis: ComparisonBasis) {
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

function Strategy({ id, entry, planned, open }: {
  id: 'A' | 'B'; entry?: Entry; planned?: number; open: () => void;
}) {
  const batch = entry?.batch, report = entry?.report;
  const summary = report?.summary;
  const status = batch?.availability === 'unavailable' ? '报告不可用' : batch?.controlState ? states[batch.controlState] : '未创建执行';
  const cost = report && reportTotals(report, 'current').cost;
  return <section className="sw-eval-side" aria-label={'策略 ' + id}>
    <header className="sw-eval-action-bar">
      <h4>{id} · {names[id]}</h4>
      <span className="sw-eval-state">{status}</span>
    </header>
    <small>{batch ? '执行 ' + batch.executionId?.slice(5, 13) + ' · ' + (batch.conditions?.model ?? batch.modelLabel ?? '模型未知') : '暂无成绩'}
      {batch?.activeQuestionId !== undefined && ' · 正在处理 #' + batch.activeQuestionId}</small>
    {batch?.message && <p role="alert" className="sw-error">{batch.message}</p>}
    <dl>
      <div><dt>已判分 / 计划</dt><dd>{summary?.graded ?? (batch ? '—' : 0)} / {summary?.planned ?? planned ?? '—'}</dd></div>
      <div><dt>选库准确率</dt><dd>{summary ? rate(summary.selection) : '—'}</dd></div>
      <div><dt>选对库后的 SQL 准确率</dt><dd>{summary ? rate(summary.sql) : '—'}</dd></div>
      <div><dt>端到端 EX</dt><dd><strong>{summary ? rate(summary.endToEnd) : '—'}</strong></dd></div>
    </dl>
    {summary && <>
      <small>已发布评分 {summary.published} · 未完成 {summary.incomplete} · 基础设施失败 {summary.infrastructure}</small>
      <button type="button" className="sw-eval-filter" onClick={open}>查看 {id} 逐题结果</button>
    </>}
    {cost && <dl aria-label="累计用量">{costKeys.map(key =>
      <div key={key}><dt>{metrics[key]}</dt><dd>{cost[key].total?.toLocaleString('zh-CN') ?? '未知'} · {cost[key].count} 题</dd></div>)}</dl>}
    {report?.descriptions && <DescriptionSummary stats={report.descriptions} />}
    {batch?.conditions && report && <details>
      <summary>执行来源与版本</summary>
      <small>{batch.executionId}</small>
      <p>{batch.conditions.provider} · {batch.conditions.model} · {batch.conditions.promptVersion ?? '指令未知'}</p>
      <p>评分版本 {batch.conditions.scorer ?? '未知'}</p>
      {batch.conditions.materialVersion && <p>说明版本 {batch.conditions.materialVersion}</p>}
    </details>}
  </section>;
}

function unpairedReason(pair: Pair) {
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

function Pairs({ report, filter, onFilter, onBasis, drilling }: {
  report: EvaluationComparison; filter: string; onFilter: (filter: string) => void;
  onBasis: (basis: ComparisonBasis) => void; drilling: boolean;
}) {
  const { rows, counts, paired, left, right, net, basis } = report;
  const reasons = new Map<string, number>();
  for (const row of rows) {
    const reason = unpairedReason(row);
    if (reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  const delta = net === null ? '—' : (net > 0 ? '+' : '') + (100 * net / paired).toFixed(1) + ' 个百分点';
  return <>
    <div className="sw-eval-action-bar">
      <h3>同题差异 · B 相对 A</h3>
      <label className="sw-field">配对口径<select value={basis}
        onChange={event => onBasis(event.target.value === 'bird' ? 'bird' : 'current')}>
        <option value="current">当前 EX（同版本）</option><option value="bird">原版 BIRD EX</option>
      </select></label>
    </div>
    <div className="sw-eval-pair-summary">
      <strong>可比 {paired} / {rows.length} 题 · 净变化 {delta}</strong>
      <p>可比题正确率　A {rate({ numerator: left.correct, denominator: paired })} · B {rate({ numerator: right.correct, denominator: paired })}</p>
      <p>各自有效题正确率　A {rate(left.overall)} · B {rate(right.overall)}</p>
      <small>净变化 =（仅 B 对 − 仅 A 对）/ 同口径可比题数{net !== null && ' · ' + net + ' / ' + paired}</small>
    </div>
    <div className="sw-eval-actions" role="group" aria-label="配对分类">
      {['', ...Object.keys(labels)].map(key =>
        <button key={key} type="button" className="sw-eval-filter" aria-pressed={drilling && filter === key}
          onClick={() => onFilter(key)}>
          {key ? labels[key as keyof typeof labels] + ' ' + counts[key as keyof typeof counts] : '全部 ' + rows.length}
        </button>)}
    </div>
    {!!reasons.size && <div className="sw-eval-actions" role="group" aria-label="不可比原因">
      <small>不可比原因</small>
      {[...reasons].map(([reason, count]) => <button key={reason} type="button" className="sw-eval-filter"
        aria-pressed={drilling && filter === reason} onClick={() => onFilter(reason)}>{reason} {count}</button>)}
    </div>}
    {!drilling && <>
      <Conditions a={report.leftBatch.conditions} b={report.rightBatch.conditions} />
      <details>
        <summary>双方均正确的配对成本 · {counts.both} 题</summary>
        <small>各项仅累加两侧记录都完整的同一批题。</small>
        <table className="sw-eval-table" aria-label="配对成本">
          <thead><tr><th>指标</th><th>A 合计</th><th>B 合计</th><th>有效题数</th></tr></thead>
          <tbody>{costKeys.map(key => {
            const value = report.pairedCost[key];
            return <tr key={key}><th scope="row">{metrics[key]}</th><td>{value.left?.toLocaleString() ?? '—'}</td>
              <td>{value.right?.toLocaleString() ?? '—'}</td><td>{value.count}</td></tr>;
          })}</tbody>
        </table>
      </details>
    </>}
  </>;
}

export function BatchOverview({ parent, overview, strategies, drill, onDrill, filter, onFilter, onBasis }: {
  parent: EvaluationBatch; overview: EvaluationOverview; strategies: ReturnType<typeof batchStrategies>;
  drill: Drill; onDrill: (view: Drill) => void; filter: string; onFilter: (filter: string) => void;
  onBasis: (basis: ComparisonBasis) => void;
}) {
  const { A, B, comparison } = strategies;
  const main = drill === 'overview';
  return <section className="sw-index sw-eval-pairs" aria-label={main ? '批次策略总览' : '批次下钻'}>
    <header>
      <h3>{parent.roundId ? '轮次 ' + parent.roundId.slice(-8) + ' · 批次' : '固定批次'} {parent.batchId.slice(6, 14)} · {parent.planned} 题</h3>
      <p>数据集 {overview.datasetLabel} · 模型 {parent.modelLabel} · 正式成绩按当前 EX 统计</p>
      <small>观察时间 {new Date(overview.observedAt).toLocaleString('zh-CN')}</small>
    </header>
    {main ? <>
      <div className="sw-eval-comparison">
        <Strategy id="A" entry={A} planned={parent.planned} open={() => onDrill('A')} />
        <Strategy id="B" entry={B} planned={parent.planned} open={() => onDrill('B')} />
      </div>
      <small>选库按已发布评分统计，SQL 仅计选对库且有 EX 的题。用量含重试，各项附记录完整的题数。</small>
      {!comparison && <p>同题差异需 A 和 B 均有可读报告。</p>}
    </> : <nav className="sw-eval-actions" aria-label="批次结果层级">
      <button type="button" className="sw-eval-filter" onClick={() => onDrill('overview')}>返回批次总览</button>
      {(['A', 'B'] as const).map(id => strategies[id]?.report && <button type="button" key={id}
        className="sw-eval-filter" aria-pressed={drill === id} onClick={() => onDrill(id)}>{id} 逐题结果</button>)}
      {comparison && <button type="button" className="sw-eval-filter" aria-pressed={drill === 'pairs'}
        onClick={() => onDrill('pairs')}>同题差异</button>}
    </nav>}
    {comparison && (main || drill === 'pairs') &&
      <Pairs report={comparison} filter={filter} onFilter={onFilter} onBasis={onBasis} drilling={!main} />}
    {!main && (drill === 'pairs' ? !comparison : !strategies[drill]?.report) &&
      <p role="alert" className="sw-error">所选执行报告暂不可用，请刷新或返回批次总览。</p>}
  </section>;
}

export function PairJudgment({ item, basis }: { item: Pair['left']; basis: ComparisonBasis }) {
  const score = comparisonScore(item, basis);
  return <>
    <strong>{basis === 'bird' ? '原版 BIRD EX' : '当前 EX'} {score ?? '—'} · {score === null ? '无可用判定' : score ? '正确' : '错误'}</strong>
    {basis === 'bird'
      ? <small>当前正式判定 · {item.reason.label} · EX {item.ex ?? '—'}</small>
      : <small>{item.reason.label} · 原版 BIRD EX {item.birdEx ?? '—'}</small>}
  </>;
}

export function Comparison({ report, filter, expanded, onExpand, renderDetail }: {
  report: EvaluationComparison; filter: string; expanded?: number; onExpand: (id?: number) => void;
  renderDetail: (side: 'left' | 'right') => ReactNode;
}) {
  const visible = report.rows.filter(row => inPairFilter(row, filter));
  return <section className="sw-index sw-eval-pairs" aria-label="差异明细">
    <h3>{labels[filter as keyof typeof labels] ?? (filter || '全部题目')} · {visible.length} 题</h3>
    <table className="sw-eval-table" aria-label="逐题比较">
      <thead><tr><th>题号</th><th>A · 基础工具</th><th>B · 可查原生说明</th><th>配对结果</th></tr></thead>
      <tbody>{visible.map(row => {
        const open = expanded === row.questionId;
        return <Fragment key={row.questionId}>
          <tr><th scope="row"><button className="sw-eval-expand" type="button" aria-expanded={open}
            onClick={() => onExpand(open ? undefined : row.questionId)}><span aria-hidden="true">{open ? '▾' : '▸'}</span> #{row.questionId}</button>
            <small>{row.left.targetDb} · {row.left.difficulty}</small></th>
            {(['left', 'right'] as const).map(key => {
              const item = row[key];
              return <td key={key}><PairJudgment item={item} basis={report.basis} />
                <small>{item.predictedDb ?? '未选库'} · {item.scorerVersion ?? '版本未知'}</small>
                <AccessLabel row={item} />
              </td>;
            })}
            <td>{labels[row.outcome]}{row.reason && <small>{unpairedReason(row)}</small>}</td>
          </tr>
          {open && <tr><td className="sw-eval-detail" colSpan={4}><div className="sw-eval-comparison">
            <section aria-label="A 详情"><h4>A · 基础工具</h4><small>{report.leftBatch.executionId}</small>{renderDetail('left')}</section>
            <section aria-label="B 详情"><h4>B · 可查原生说明</h4><small>{report.rightBatch.executionId}</small>{renderDetail('right')}</section>
          </div></td></tr>}
        </Fragment>;
      })}</tbody>
    </table>
    {!visible.length && <p>此类别没有题目。</p>}
  </section>;
}
