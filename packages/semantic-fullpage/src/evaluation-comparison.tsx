import { Fragment, useState, type ReactNode } from 'react';
import type { EvaluationBatch, EvaluationComparison, ExecutionConditions } from '../../semantic-plugin/src/evaluation-api.ts';
import { states } from './evaluation-controls.tsx';

export function ExecutionSelect({ label, executions, value, onChange }: {
  label: string; executions: EvaluationBatch[]; value: string; onChange: (id: string) => void;
}) {
  return <label className="sw-field">{label}
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {executions.map((entry, i) => <option key={entry.executionId} value={entry.executionId}>
        {i ? '补跑 ' + i : '原执行 · 正式'} · {entry.conditions?.strategy ?? '策略未知'}
        {entry.controlState ? ' · ' + states[entry.controlState] : ''}
        {entry.createdAt && ' · ' + new Date(entry.createdAt).toLocaleString('zh-CN')}
        {entry.availability === 'unavailable' && ' · 不可用'}
      </option>)}
    </select>
  </label>;
}

const labels = { both: '双方皆对', leftOnly: '仅左对', rightOnly: '仅右对', neither: '双方皆错', unpaired: '不可配对' };
const metrics = { input: '输入 token', output: '输出 token', durationMs: '耗时（毫秒）', tools: '工具调用' };
const conditions = { strategy: '策略', provider: '提供商', model: '模型', maxTokens: '输出上限', contextWindow: '上下文',
  reasoningEffort: '推理强度', retry: '重试与策略指纹', settings: '配置指纹', image: '镜像', promptVersion: '指令版本',
  prompt: '指令原文', scorer: '创建时评分版本' } satisfies Partial<Record<keyof ExecutionConditions, string>>;
const ratio = (n: number | null, d: number) => n === null || !d ? '不可用' : n + ' / ' + d + '（' + (100 * n / d).toFixed(1) + '%）';

function Side({ title, side, batch, paired }: {
  title: string; side: EvaluationComparison['left']; batch: EvaluationBatch; paired: number;
}) {
  return <section className="sw-eval-side">
    <h4>{title} · {batch.executionId === batch.batchId ? '原执行' : '补跑'} · {batch.conditions?.model ?? '模型未知'}</h4>
    <small>{batch.executionId}</small>
    <p>可比题正确 <strong>{ratio(side.correct, paired)}</strong></p>
    <p>全部有效题正确 {ratio(side.overall.numerator, side.overall.denominator)}</p>
    <dl>{(Object.keys(metrics) as (keyof typeof metrics)[]).map(key => {
      const metric = side.cost[key];
      return <div key={key}><dt>{metrics[key]}</dt><dd>{metric.total?.toLocaleString() ?? '未知'} · {metric.count} 题</dd></div>;
    })}</dl>
  </section>;
}

export function Comparison({ report, expanded, onExpand, renderDetail }: {
  report: EvaluationComparison; expanded?: number; onExpand: (id?: number) => void; renderDetail: (side: 'left' | 'right') => ReactNode;
}) {
  const { counts, rows, leftBatch, rightBatch, paired } = report;
  const [filter, setFilter] = useState('');
  const keys = Object.keys(conditions) as (keyof typeof conditions)[];
  const a = leftBatch.conditions, b = rightBatch.conditions;
  const changed = keys.filter(key => a?.[key] !== b?.[key]);
  const unknown = keys.filter(key => a?.[key] === undefined || b?.[key] === undefined);
  const visible = rows.filter(row => !filter || row.outcome === filter);
  return <section className="sw-index sw-eval-pairs" aria-label="执行比较">
    <h3>可比 {paired} / {rows.length} 题 · 配对净变化 {ratio(report.net, paired)}</h3>
    <small>净变化按仅右对减仅左对计算。各项成本累计答题重试，每项单列记录完整的题数。</small>
    <div className="sw-eval-comparison">
      <Side title="左侧" side={report.left} batch={leftBatch} paired={paired} />
      <Side title="右侧" side={report.right} batch={rightBatch} paired={paired} />
    </div>
    <details>
      <summary>运行条件{changed.length > 0 && ' · 差异项 ' + changed.map(key => conditions[key]).join('、')}
        {unknown.length > 0 && ' · 未知项 ' + unknown.map(key => conditions[key]).join('、')}
        {changed.length || unknown.length ? ' · 仅供描述性比较' : ' · 两侧一致'}</summary>
      <table className="sw-eval-table"><thead><tr><th>运行条件</th><th>左侧</th><th>右侧</th></tr></thead>
        <tbody>{keys.map(key => <tr key={key}>
          <th scope="row">{conditions[key]}{changed.includes(key) && '（不同）'}</th>
          <td>{a?.[key] ?? '未知'}</td><td>{b?.[key] ?? '未知'}</td>
        </tr>)}</tbody></table>
    </details>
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
