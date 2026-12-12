import type { EvaluationAllocations, EvaluationRegrade, EvaluationReport, EvaluationResult } from '../../semantic-plugin/src/evaluation-api.ts';

export function roundSource(round: EvaluationResult) {
  if (round.unstarted) return '未运行';
  const strategy = round.strategy && '策略 ' + round.strategy;
  return [strategy, round.historicalOriginal && '历史原执行'].filter(Boolean).join(' · ') || '策略未知';
}

export function RoundIdentity({ round }: { round: EvaluationResult }) {
  return <small>{round.datasetLabel} · {round.modelLabel} · {roundSource(round)} · {round.resultId.slice(-8)}
    {round.completedAt && <> · {new Date(round.completedAt).toLocaleString('zh-CN')} 完成</>}</small>;
}

export function AllocationReport({ round, report }: { round: EvaluationResult; report: EvaluationAllocations }) {
  return <section className="sw-index sw-eval-progress" aria-label="整轮进度">
    <div><h3>整轮进度</h3><strong>{report.assigned} / {report.total}</strong> 题已分配</div>
    <p>尚未运行策略，暂无成绩。</p>
    <RoundIdentity round={round} />
    {report.allocations.map(({ batchId, questionIds }) => <small key={batchId}>
      批次 {batchId.slice(6, 14)} · 已冻结题号 {questionIds.map(id => '#' + id).join('、')}
    </small>)}
  </section>;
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
  const mixed = new Set(rows.map(({ scorerVersion }) => scorerVersion)).size > 1;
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
    {mixed && <p>这份报告包含不同评分口径。</p>}
    {rows.length ? <table className="sw-eval-table" aria-label="逐题重评结果">
      <thead><tr><th scope="col">题号</th><th scope="col">评分结果</th><th scope="col">重评 EX</th><th scope="col">原版 BIRD EX</th>
        <th scope="col">评分口径</th></tr></thead>
      <tbody>{rows.map((row) => <tr key={row.questionId}><th scope="row">#{row.questionId}</th>
        <td>{row.label}</td><td>{row.ex ?? '—'}</td><td>{row.birdEx ?? '—'}</td>
        <td>{row.scorerVersion === 'bird-column-projection-ex-v1' ? '列映射' : '原版 BIRD'}</td></tr>)}</tbody>
    </table> : <p>暂无已发布的重评结果。</p>}
  </section>;
}
