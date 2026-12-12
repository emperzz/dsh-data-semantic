import { Fragment, useState, type ReactNode } from 'react';
import type { EvaluationBatch, EvaluationComparison } from '../../semantic-plugin/src/evaluation-api.ts';
import { AccessLabel, Conditions, DescriptionSummary } from './evaluation-descriptions.tsx';
import { states } from './evaluation-controls.tsx';

export function ExecutionSelect({ label, executions, value, onChange }: {
  label: string; executions: EvaluationBatch[]; value: string; onChange: (id: string) => void;
}) {
  return <label className="sw-field">{label}
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {executions.map(entry => <option key={entry.executionId} value={entry.executionId}>
        {entry.conditions?.strategy ? '策略 ' + entry.conditions.strategy : '策略未知'}
        {entry.executionId === entry.batchId ? ' · 历史原执行' : ' · ' + entry.executionId?.slice(5, 13)}
        {entry.controlState ? ' · ' + states[entry.controlState] : ''}
        {entry.createdAt && ' · ' + new Date(entry.createdAt).toLocaleString('zh-CN')}
        {entry.availability === 'unavailable' && ' · 不可用'}
      </option>)}
    </select>
  </label>;
}

const labels = { both: '双方皆对', leftOnly: '仅左对', rightOnly: '仅右对', neither: '双方皆错', unpaired: '不可配对' };
const metrics = { input: '输入 token', output: '输出 token', durationMs: '耗时（毫秒）', tools: '工具调用' };
const ratio = (n: number | null, d: number) => n === null || !d ? '不可用' : n + ' / ' + d + '（' + (100 * n / d).toFixed(1) + '%）';

function Side({ title, side, batch, paired }: {
  title: string; side: EvaluationComparison['left']; batch: EvaluationBatch; paired: number;
}) {
  return <section className="sw-eval-side">
    <h4>{title} · 策略 {batch.conditions?.strategy ?? '未知'} · {batch.conditions?.model ?? '模型未知'}</h4>
    <small>{batch.executionId}</small>
    {batch.message && <p role="alert">{batch.message}</p>}
    <p>可比题正确 <strong>{ratio(side.correct, paired)}</strong></p>
    <p>全部有效题正确 {ratio(side.overall.numerator, side.overall.denominator)}</p>
    <dl>{(Object.keys(metrics) as (keyof typeof metrics)[]).map(key => {
      const metric = side.cost[key];
      return <div key={key}><dt>{metrics[key]}</dt><dd>{metric.total?.toLocaleString() ?? '未知'} · {metric.count} 题</dd></div>;
    })}</dl>
    {side.descriptions && <DescriptionSummary stats={side.descriptions} />}
  </section>;
}

export function Comparison({ report, expanded, onExpand, renderDetail }: {
  report: EvaluationComparison; expanded?: number; onExpand: (id?: number) => void; renderDetail: (side: 'left' | 'right') => ReactNode;
}) {
  const { counts, rows, leftBatch, rightBatch, paired } = report;
  const [filter, setFilter] = useState('');
  const visible = rows.filter(row => !filter || row.outcome === filter);
  return <section className="sw-index sw-eval-pairs" aria-label="执行比较">
    <h3>可比 {paired} / {rows.length} 题 · 配对净变化 {ratio(report.net, paired)}</h3>
    <small>净变化按仅右对减仅左对计算。各项成本累计答题重试，每项单列记录完整的题数。</small>
    <div className="sw-eval-comparison">
      <Side title="左侧" side={report.left} batch={leftBatch} paired={paired} />
      <Side title="右侧" side={report.right} batch={rightBatch} paired={paired} />
    </div>
    <Conditions a={leftBatch.conditions} b={rightBatch.conditions} />
    <section>
      <h4>双方均正确的配对成本</h4>
      <small>各项仅累加两侧记录都完整的同一批题。</small>
      <table className="sw-eval-table" aria-label="配对成本">
        <thead><tr><th>指标</th><th>左侧合计</th><th>右侧合计</th><th>有效题数</th></tr></thead>
        <tbody>{(Object.keys(metrics) as (keyof typeof metrics)[]).map(key => {
          const value = report.pairedCost[key];
          return <tr key={key}><th scope="row">{metrics[key]}</th><td>{value.left?.toLocaleString() ?? '—'}</td>
            <td>{value.right?.toLocaleString() ?? '—'}</td><td>{value.count}</td></tr>;
        })}</tbody>
      </table>
    </section>
    <div className="sw-eval-actions">{['', ...Object.keys(labels)].map(key =>
      <button key={key} type="button" className="sw-eval-filter" aria-pressed={filter === key}
        onClick={() => { setFilter(key); onExpand(); }}>
        {key ? labels[key as keyof typeof labels] + ' ' + counts[key as keyof typeof counts] : '全部 ' + rows.length}
      </button>)}</div>
    <table className="sw-eval-table" aria-label="逐题比较">
      <thead><tr><th>题号</th><th>左侧</th><th>右侧</th><th>配对结果</th></tr></thead>
      <tbody>{visible.map(row => {
        const open = expanded === row.questionId;
        return <Fragment key={row.questionId}>
          <tr><th scope="row"><button className="sw-eval-expand" type="button" aria-expanded={open}
            onClick={() => onExpand(open ? undefined : row.questionId)}>{open ? '▾' : '▸'} #{row.questionId}</button></th>
            {(['left', 'right'] as const).map(key => {
              const item = row[key];
              return <td key={key}>{item.reason.label} · {item.predictedDb ?? '未选库'}
                <small>当前 EX {item.ex ?? '—'} · 原版 {item.birdEx ?? '—'}</small>
                <small>{item.scorerVersion ?? '版本未知'}</small>
                <AccessLabel row={item} />
              </td>;
            })}
            <td>{labels[row.outcome]}{row.reason && <small>{row.reason}</small>}</td>
          </tr>
          {open && <tr><td className="sw-eval-detail" colSpan={4}><div className="sw-eval-comparison">
            <section aria-label="左侧详情"><h4>左侧</h4>{renderDetail('left')}</section>
            <section aria-label="右侧详情"><h4>右侧</h4>{renderDetail('right')}</section>
          </div></td></tr>}
        </Fragment>;
      })}</tbody>
    </table>
    {!visible.length && <p>此类别没有题目。</p>}
  </section>;
}
