import type { EvaluationRegrade, EvaluationReport, EvaluationResult } from '../../semantic-plugin/src/evaluation-api.ts';

export function RoundIdentity({ round }: { round: EvaluationResult }) {
  return <small>{round.datasetLabel} · {round.modelLabel}
    {round.completedAt && <> · {new Date(round.completedAt).toLocaleString('zh-CN')} 完成</>}</small>;
}

export function AccuracyMetrics({ summary }: { summary: EvaluationReport['summary'] }) {
  const metrics = [
    ['选库准确率', summary.selection, '选对库 / 已发布评分'],
    ['选对库后的 SQL 准确率', summary.sql, 'EX 为 1 / 选对库且 EX 可用'],
    ['端到端准确率', summary.endToEnd, 'EX 为 1 / EX 可用'],
  ] as const;
  return <div className="sw-eval-metrics">
    {metrics.map(([title, metric, rule]) => <section className="sw-index sw-eval-metric" key={title} aria-label={title}>
      <h3>{title}</h3>
      <strong>{metric.denominator === 0 ? '—' : (100 * metric.numerator / metric.denominator).toFixed(1) + '%'}</strong>
      <small>{metric.numerator.toLocaleString('zh-CN')} / {metric.denominator.toLocaleString('zh-CN')} · {rule}</small>
    </section>)}
  </div>;
}

export function RegradeReport({ report, round }: {
  report: Pick<EvaluationRegrade, 'summary' | 'rows'>; round?: EvaluationResult;
}) {
  const { summary, rows } = report;
  const title = round ? '整轮重评结果' : '独立重评结果';
  return <section className="sw-index sw-eval-regrade-report" aria-label={title}>
    <h3>{title}</h3>
    {round && <RoundIdentity round={round} />}
    <div className="sw-eval-progress">
      <div><p>已重评 {summary.published} / {summary.planned} 题</p>
        <p>{summary.planned} 题 · 有 EX {summary.graded} · 正确 {summary.endToEnd.numerator}</p></div>
      <progress value={summary.published} max={summary.planned || 1} aria-label="已重评题数" />
    </div>
    <AccuracyMetrics summary={summary} />
    {rows.length ? <table className="sw-eval-table" aria-label="逐题重评结果">
      <thead><tr><th scope="col">题号</th><th scope="col">评分结果</th><th scope="col">EX</th></tr></thead>
      <tbody>{rows.map((row) => <tr key={row.questionId}><th scope="row">#{row.questionId}</th>
        <td>{row.label}</td><td>{row.ex ?? '—'}</td></tr>)}</tbody>
    </table> : <p>暂无已发布的重评结果。</p>}
  </section>;
}
