import { Fragment, type ReactNode } from 'react';
import { reportTotals, comparisonScore, type ComparisonBasis } from '../../semantic-eval/src/report-comparison.ts';
import type { EvaluationBatch, EvaluationComparison, EvaluationOverview } from '../../semantic-plugin/src/evaluation-api.ts';
import { comparisonPairs, type ComparisonPair, strategies as definitions, strategyIds, type Strategy as StrategyId } from '../../semantic-eval/src/strategies.ts';
import { type batchStrategies, type Drill } from './evaluation-strategies.ts';
import { dimensions, inPairFilter, maintenanceSummary, maintenanceText, unpairedReason, type Analysis, type groupAnalysis, type GroupSelection, type Segment } from './evaluation-groups.ts';
import { states } from './evaluation-controls.tsx';
import { batchLabel, shortId, timeLabel } from './evaluation-identity.ts';

export function ExecutionSelect({ label, executions, value, onChange }: {
  label: string; executions: EvaluationBatch[]; value: string; onChange: (id: string) => void;
}) {
  return <label className="sw-field">{label}
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {executions.map(entry => <option key={entry.executionId} value={entry.executionId}>
        {entry.conditions?.strategy ? '策略 ' + entry.conditions.strategy : '策略未知'}
        {entry.executionId && ' · 执行 ' + shortId(entry.executionId)}
        {entry.controlState ? ' · ' + states[entry.controlState] : ''}
        {entry.createdAt && ' · ' + timeLabel(entry.createdAt)}
        {entry.availability === 'unavailable' && ' · 不可用'}
      </option>)}
    </select>
  </label>;
}

export function pairLabels({ left, right }: ComparisonPair) {
  return { rightOnly: '仅 ' + right + ' 对', leftOnly: '仅 ' + left + ' 对', both: '双方都对', neither: '双方都错', unpaired: '不可比' };
}

const pairKey = (pair: ComparisonPair) => pair.left + '/' + pair.right;
const metrics = { input: '输入 token', output: '输出 token', durationMs: '耗时（毫秒）' };
const costKeys = Object.keys(metrics) as (keyof typeof metrics)[];
const ratio = (n: number, d: number) => !d ? '—' : (100 * n / d).toFixed(1) + '%';
export const rate = ({ numerator, denominator }: { numerator: number; denominator: number }) =>
  (denominator ? ratio(numerator, denominator) : '— 无有效题') + '（' + numerator + ' / ' + denominator + '）';
type Entry = EvaluationOverview['entries'][number];
type Pair = EvaluationComparison['rows'][number];
export function Cost({ cost, strategy }: { cost: ReturnType<typeof reportTotals>['cost']; strategy?: StrategyId }) {
  return <details>
    <summary>{strategy && strategy + ' · '}每题平均与累计用量</summary>
    <table className="sw-eval-table" aria-label="含重试的策略用量">
      <thead><tr><th>指标</th><th>每题平均</th><th>合计</th><th>有效题数</th></tr></thead>
      <tbody>{costKeys.map(key => {
        const { count, total, average } = cost[key];
        return <tr key={key}><th scope="row">{metrics[key]}</th>
          <td>{average?.toLocaleString('zh-CN') ?? '—'}</td><td>{total?.toLocaleString('zh-CN') ?? '—'}</td><td>{count}</td></tr>;
      })}</tbody>
    </table>
    <small>每项按记录完整的题计算，含重试。</small>
  </details>;
}

function Strategy({ id, entry, planned, open }: {
  id: StrategyId; entry?: Entry; planned?: number; open: () => void;
}) {
  const batch = entry?.batch, report = entry?.report;
  const summary = report?.summary;
  const status = batch?.availability === 'unavailable' ? '报告不可用' : batch?.controlState ? states[batch.controlState] : '未创建执行';
  const cost = report && reportTotals(report, 'current').cost;
  return <section className="sw-eval-side" aria-label={'策略 ' + id}>
    <header className="sw-eval-action-bar">
      <h4>{id} · {definitions[id].name}</h4>
      <span className="sw-eval-state">{status}</span>
    </header>
    <small>{batch?.executionId ? '执行 ' + shortId(batch.executionId) + ' · ' + (batch.conditions?.model ?? batch.modelLabel ?? '模型未知') : '暂无成绩'}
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
    {cost && <Cost cost={cost} />}
    {batch?.conditions && report && <details>
      <summary>执行来源与版本</summary>
      <small>{batch.executionId}</small>
      <p>{batch.conditions.provider} · {batch.conditions.model} · {batch.conditions.promptVersion ?? '指令未知'}</p>
      <p>评分版本 {batch.conditions.scorer ?? '未知'}</p>
      {batch.conditions.materialVersion && <p>{id === 'C' ? '知识版本' : '说明版本'} {batch.conditions.materialVersion}</p>}
    </details>}
  </section>;
}

type Groups = ReturnType<typeof groupAnalysis>;
const signed = (value: number | null) => value === null ? '—' : (value > 0 ? '+' : '') + value.toLocaleString('zh-CN');
const difference = ({ left, right }: EvaluationComparison['pairedCost']['input']) =>
  signed(left === null || right === null ? null : right - left);
const change = ({ net, paired }: Analysis['comparison']) =>
  net === null ? '—' : (net > 0 ? '+' : '') + (100 * net / paired).toFixed(1);

function GroupTable({ pair, groups, selection, onSelect }: {
  pair: ComparisonPair;
  groups: Groups; selection: GroupSelection; onSelect: (selection: GroupSelection, filter?: string) => void;
}) {
  const { left: baseline, right: candidate } = pair;
  const labels = pairLabels(pair);
  const metric = selection.metric ?? 'input';
  if (selection.dimension !== 'maintenance' && !groups.some(group => group.segments.some(segment => segment.rows.length))) {
    return <section className="sw-eval-groups" aria-label="分组对照">
      {groups.map(({ key, label, comparison }) => <button key={key} type="button" className="sw-eval-filter"
        onClick={() => onSelect({ ...selection, key }, 'unpaired')}>{label} · 不可比 {comparison.counts.unpaired}</button>)}
    </section>;
  }
  return <section className="sw-eval-groups" aria-label="分组对照">
    <div className="sw-eval-action-bar">
      <div><h4>按{selection.dimension && dimensions(pair)[selection.dimension]}分组 · {groups.length} 组</h4>
        <small>点击组名或题数查看明细。成本变化只计双方都对且该项记录齐全的题。</small></div>
      <label className="sw-field">分组成本
        <select aria-label="分组成本" value={metric} onChange={event => onSelect({ ...selection, metric: event.target.value as typeof metric })}>
          {costKeys.map(key => <option key={key} value={key}>{metrics[key]}</option>)}
        </select>
      </label>
    </div>
    <div className="sw-eval-group-row" aria-hidden="true">
      <span>分组</span><span>可比 / 总数</span><span>改善 · {labels.rightOnly}</span><span>退化 · {labels.leftOnly}</span>
      <span>净变化（百分点）</span><span>不可比</span><span>成本变化 / 样本</span>
    </div>
    {groups.map(({ key, label, comparison }) => {
      const { counts, paired, pairedCost, left, right } = comparison;
      if (!paired && !counts.unpaired) return <div key={key} className="sw-eval-group-row" role="group" aria-label={label}>
        <strong>{label}</strong><span>0 题 · 无样本</span>
      </div>;
      const select = (filter = '') => onSelect({ ...selection, key }, filter);
      const link = (filter: 'rightOnly' | 'leftOnly' | 'unpaired') => counts[filter] ?
        <button type="button" className="sw-eval-group-link" onClick={() => select(filter)}
          aria-label={label + ' · ' + labels[filter] + ' ' + counts[filter]}>{counts[filter]}</button> : 0;
      return <div key={key} className="sw-eval-group-row" role="group" aria-label={label}>
        <button type="button" className="sw-eval-group-link" onClick={() => select()}>{label}</button>
        <span><small>可比 / 总数</small>{paired} / {paired + counts.unpaired}
          <small className="sw-eval-group-scores">{paired ? baseline + ' 对 ' + left.correct + ' · ' + candidate + ' 对 ' + right.correct : '无可比题'}</small></span>
        <span><small>改善</small>{link('rightOnly')}</span>
        <span><small>退化</small>{link('leftOnly')}</span>
        <span><small>净变化（百分点）</small><b>{change(comparison)}</b></span>
        <span><small>不可比</small>{link('unpaired')}</span>
        <span><small>{metrics[metric]}变化</small>{difference(pairedCost[metric])} / {pairedCost[metric].count} 题</span>
      </div>;
    })}
  </section>;
}

function MaintenanceScope({ scope, selected }: { scope: Analysis; selected: boolean }) {
  const { versions, assigned, exposed, missing } = maintenanceSummary(scope.segments);
  const { pair, comparison } = scope;
  const percents = [...new Set(versions.values())].sort((a, b) => a - b);
  if (!versions.size && !missing) return <p>当前组没有可核实的题目，请返回分组核对冻结范围。</p>;
  return <>
    <div className="sw-eval-condition-note">
      {versions.size > 0 && <>
        <strong>{versions.size > 1 ? '混合范围 · ' + versions.size + ' 份划分或开放记录' : 'C 冻结范围'}
          {' · 维护比例 ' + percents.map(n => n + '%').join('、')}</strong>
        <p>按各批 C 冻结时的题号归属对照。未授权库也参与划分。曾开放表示维护端曾获授权，无法证明模型读过该题。</p>
        {!!assigned && <small>维护集 {assigned} 题 · 曾开放 {exposed} 题 · 未开放 {assigned - exposed} 题</small>}
      </>}
      {!!missing && <p>归属不可用 {missing} 题。该范围缺少可核实的同批 C 划分，保留原有成绩。</p>}
    </div>
    {selected && scope.segments.some(segment => segment.rows.length > 0) && <>
      <h4>组内正式成绩 · 当前 EX</h4>
      <table className="sw-eval-table" aria-label="组内正式成绩">
        <thead><tr><th>策略</th><th>选库准确率</th><th>选对库后的 SQL 准确率</th><th>端到端 EX</th></tr></thead>
        <tbody>{(['left', 'right'] as const).map(side => {
          const { formal } = comparison[side];
          return <tr key={side}><th scope="row">{pair[side]}</th><td>{rate(formal.selection)}</td>
            <td>{rate(formal.sql)}</td><td>{rate(formal.endToEnd)}</td></tr>;
        })}</tbody>
      </table>
      {(['left', 'right'] as const).map(side =>
        <Cost key={side} strategy={pair[side]} cost={comparison[side].cost} />)}
    </>}
  </>;
}

function IncrementalCost({ scope }: { scope: Analysis }) {
  const { comparison: report, pair: { left: baseline, right: candidate } } = scope;
  const { tokens, paired, net } = report;
  const reason = !paired ? '没有可比题' : net === null || net <= 0 ? '正确题数没有净增' :
    '输入或输出记录不全，双侧完整 ' + tokens.complete + ' / ' + paired + ' 题';
  return <details className="sw-eval-incremental">
    <summary>每净新增一道正确题的额外 token　{tokens.perGain === null ? '— ' + reason : signed(tokens.perGain)}</summary>
    <small>仅用当前范围的全部 {paired} 道可比题。两侧含重试的输入和输出均完整，且净改善为正时，
      以 {candidate} 总 token 减 {baseline} 总 token，再除以净改善题数。负值表示节约。</small>
    {tokens.perGain !== null && <p>{signed(tokens.difference)} token ÷ {net} 题 = {signed(tokens.perGain)} token / 题</p>}
  </details>;
}

export function Pairs({ scope, groups, selection, onSelect, filter, onFilter, onBasis, onPair, drilling, children }: {
  onPair: (pair: ComparisonPair) => void;
  scope: Analysis; groups: Groups; selection: GroupSelection; onSelect: (selection: GroupSelection, filter?: string) => void;
  filter: string; onFilter: (filter: string) => void; onBasis: (basis: ComparisonBasis) => void;
  drilling: boolean; children?: ReactNode;
}) {
  const { comparison: report, reasons, pair } = scope;
  const { left: baseline, right: candidate } = pair;
  const labels = pairLabels(pair);
  const { counts, paired, left, right, net, basis } = report;
  const total = paired + counts.unpaired;
  const delta = change(report) + (net === null ? '' : ' 个百分点');
  const selected = groups.find(group => group.key === selection.key);
  const hasRows = scope.segments.some(segment => segment.rows.length);
  return <>
    <div className="sw-eval-action-bar">
      <h3>{hasRows ? '同题差异' : '覆盖缺口'} · {candidate} 相对 {baseline}</h3>
      <div className="sw-eval-actions">
        <label className="sw-field">对照策略<select aria-label="对照策略" value={pairKey(pair)}
          onChange={event => {
            const next = comparisonPairs.find(option => pairKey(option) === event.target.value);
            if (next) onPair(next);
          }}>
          {comparisonPairs.map(option => <option key={pairKey(option)} value={pairKey(option)}>
            {option.right} 相对 {option.left}
          </option>)}
        </select></label>
        <label className="sw-field">配对口径<select value={basis}
          onChange={event => onBasis(event.target.value === 'bird' ? 'bird' : 'current')}>
          <option value="current">当前 EX（同版本）</option><option value="bird">原版 BIRD EX</option>
        </select></label>
        <label className="sw-field">分组分析<select aria-label="分组分析" value={selection.dimension}
          onChange={event => onSelect({ dimension: event.target.value as GroupSelection['dimension'] })}>
          <option value="">不分组</option>
          {Object.entries(dimensions(pair)).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
      </div>
    </div>
    {selection.key && <div className="sw-eval-actions">
      <button type="button" className="sw-eval-filter" onClick={() => onSelect({ ...selection, key: undefined })}>返回分组</button>
      <strong>{selection.dimension && dimensions(pair)[selection.dimension]} · {selected?.label ?? '该组已无匹配题目'}</strong>
    </div>}
    {hasRows ? <section className="sw-eval-pair-summary" aria-label="同题结论">
      <strong>可比 {paired} / {total} 题 · 净变化 {delta}</strong>
      {paired ? <>
        <p>改善 {counts.rightOnly} 题 · 退化 {counts.leftOnly} 题 · <b>净改善 {signed(net)} 题</b></p>
        <p>可比题正确率　<span>{baseline} {rate({ numerator: left.correct, denominator: paired })} · {candidate} {rate({ numerator: right.correct, denominator: paired })}</span></p>
      </> : <p>尚无共同有效判分，请核对下方不可比原因。</p>}
      <small>各自有效题正确率（仅供核对覆盖）　<span>{baseline} {left.overall.denominator ? rate(left.overall) : '—'} · {candidate} {right.overall.denominator ? rate(right.overall) : '—'}</span></small>
    </section> : !!total && <p>范围内 {total} 题暂无可读摘要，无法配对。</p>}
    {paired > 0 && (baseline === 'B' || candidate === 'B') &&
      <small>B 可查阅原生说明，并接收本题的非空提示。策略间的差异无法单独归因于说明或提示。</small>}
    {selection.dimension === 'evidence' && <small>按题集是否提供非空 evidence 分组。仅 B 随题接收提示。</small>}
    {selection.dimension === 'maintenance' && <MaintenanceScope scope={scope} selected={!!selected} />}
    {(selection.dimension === 'left' || selection.dimension === 'right') &&
      <small>分组依据是该策略的当前正式判定和运行状态，切换原版 EX 只改变同题比较。</small>}
    {selection.dimension && !selection.key && <GroupTable pair={pair} groups={groups} selection={selection} onSelect={onSelect} />}
    {hasRows && <div className="sw-eval-actions" role="group" aria-label="配对分类">
      {['', ...Object.keys(labels)].map(key =>
        <button key={key} type="button" className="sw-eval-filter" aria-pressed={drilling && filter === key}
          onClick={() => onFilter(key)}>
          {key ? labels[key as keyof typeof labels] + ' ' + counts[key as keyof typeof counts] : '全部 ' + total}
        </button>)}
    </div>}
    {!!reasons.size && <div className="sw-eval-actions" role="group" aria-label="不可比原因">
      <small>不可比原因</small>
      {[...reasons].map(([reason, count]) => <button key={reason} type="button" className="sw-eval-filter"
        aria-pressed={drilling && filter === reason} onClick={() => onFilter(reason)}>{reason} {count}</button>)}
    </div>}
    {hasRows && (!drilling || selection.key) && <IncrementalCost scope={scope} />}
    {!drilling && children}
    {hasRows && (!drilling || selection.key) && <details>
      <summary>双方均正确的配对成本 · {counts.both} 题</summary>
      <small>含重试。各项只计双侧记录都完整的题，变化为 {candidate} 减 {baseline}。</small>
      <table className="sw-eval-table" aria-label="配对成本">
        <thead><tr><th>指标</th><th>{baseline} 合计</th><th>{candidate} 合计</th><th>变化</th><th>有效题数</th></tr></thead>
        <tbody>{costKeys.map(key => {
          const value = report.pairedCost[key];
          return <tr key={key}><th scope="row">{metrics[key]}</th><td>{value.left?.toLocaleString() ?? '—'}</td>
            <td>{value.right?.toLocaleString() ?? '—'}</td><td>{difference(value)}</td><td>{value.count}</td></tr>;
        })}</tbody>
      </table>
    </details>}
  </>;
}

export function BatchOverview({ parent, overview, strategies, drill, onDrill, panel }: {
  parent: EvaluationBatch; overview: EvaluationOverview; strategies: ReturnType<typeof batchStrategies>;
  drill: Drill; onDrill: (view: Drill) => void; panel: ReactNode;
}) {
  const { comparison, pair: { left: baseline, right: candidate } } = strategies;
  const main = drill === 'overview';
  return <section className="sw-index sw-eval-pairs" aria-label={main ? '批次策略总览' : '批次下钻'}>
    <header>
      <h3>{batchLabel(parent)}</h3>
      <p>数据集 {overview.datasetLabel} · 模型 {parent.modelLabel}</p>
      <small>{parent.createdAt && '创建 ' + timeLabel(parent.createdAt) + ' · '}观察时间 {timeLabel(overview.observedAt)}</small>
    </header>
    {main ? <>
      {panel}
      {!comparison && <p>{baseline} 和 {candidate} 均有可读报告时才能计算同题变化。</p>}
      {!!overview.questionIds?.length && !overview.entries.some(entry => entry.report) &&
        <small>已冻结题号 {overview.questionIds.map(id => '#' + id).join('、')}</small>}
      <h3>各策略正式成绩 · 当前 EX</h3>
      <div className="sw-eval-comparison">
        {strategyIds.map(id => <Strategy key={id} id={id} entry={strategies[id]} planned={parent.planned} open={() => onDrill(id)} />)}
      </div>
      <small>选库按已发布评分统计，SQL 仅计选对库且有 EX 的题。用量含重试，各项附记录完整的题数。</small>
    </> : <nav className="sw-eval-actions" aria-label="批次结果层级">
      <button type="button" className="sw-eval-filter" onClick={() => onDrill('overview')}>返回批次总览</button>
      {strategyIds.map(id => strategies[id]?.report && <button type="button" key={id}
        className="sw-eval-filter" aria-pressed={drill === id} onClick={() => onDrill(id)}>{id} 逐题结果</button>)}
      {panel && <button type="button" className="sw-eval-filter" aria-pressed={drill === 'pairs'}
        onClick={() => onDrill('pairs')}>同题差异</button>}
    </nav>}
    {drill === 'pairs' && panel}
    {!main && (drill === 'pairs' ? !panel : !strategies[drill]?.report) &&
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

export function Comparison({ report, basis, filter, expanded, onExpand, renderDetail }: {
  report: Segment; basis: ComparisonBasis; filter: string; expanded?: number; onExpand: (id?: number) => void;
  renderDetail: (side: 'left' | 'right') => ReactNode;
}) {
  const { left: baseline, right: candidate } = report.pair;
  const labels = pairLabels(report.pair);
  const visible = report.rows.filter(row => inPairFilter(row, filter, report.pair));
  return <section className="sw-index sw-eval-pairs" aria-label="差异明细">
    <h3>{labels[filter as keyof typeof labels] ?? (filter || '全部题目')} · {visible.length} 题</h3>
    <table className="sw-eval-table" aria-label="逐题比较">
      <thead><tr><th>题号</th><th>{baseline} · {definitions[baseline].name}</th><th>{candidate} · {definitions[candidate].name}</th><th>配对结果</th></tr></thead>
      <tbody>{visible.map(row => {
        const open = expanded === row.questionId;
        const question = row.left ?? row.right;
        return <Fragment key={row.questionId}>
          <tr><th scope="row"><button className="sw-eval-expand" type="button" aria-expanded={open}
            onClick={() => onExpand(open ? undefined : row.questionId)}><span aria-hidden="true">{open ? '▾' : '▸'}</span> #{row.questionId}</button>
            <small>{question.targetDb} · {question.origin?.split ?? question.difficulty}</small>
            {question.maintenance && <small>{maintenanceText(question.maintenance)}</small>}</th>
            {(['left', 'right'] as const).map(key => {
              const item = row[key];
              if (!item) return <td key={key}>—</td>;
              return <td key={key}><PairJudgment item={item} basis={basis} />
                <small>{item.predictedDb ?? '未选库'} · {item.scorerVersion ?? '版本未知'}</small>
              </td>;
            })}
            <td>{labels[row.outcome]}{row.reason && <small>{unpairedReason(row, report.pair)}</small>}</td>
          </tr>
          {open && <tr><td className="sw-eval-detail" colSpan={4}>
            {row.outcome === 'both' && <p>同题用量变化（{candidate} 减 {baseline}，含重试） · {costKeys.map(key => {
              const a = row.left.cost[key], b = row.right.cost[key];
              return metrics[key] + ' ' + signed(a == null || b == null ? null : b - a);
            }).join(' · ')}</p>}
            <div className="sw-eval-comparison">
            {(['left', 'right'] as const).map(side => {
              const id = report.pair[side], source = side === 'left' ? report.leftBatch : report.rightBatch;
              return source && <section key={side} aria-label={id + ' 详情'}><h4>{id} · {definitions[id].name}</h4>
                <small>{source.executionId}</small>{renderDetail(side)}</section>;
            })}
          </div></td></tr>}
        </Fragment>;
      })}</tbody>
    </table>
    {!visible.length && <p>此类别没有题目。</p>}
  </section>;
}
