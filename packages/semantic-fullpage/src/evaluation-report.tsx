import { useState } from 'react';
import { formalAccuracy } from '../../semantic-eval/src/report-comparison.ts';
import type { EvaluationAllocations, EvaluationRegrade, EvaluationReport, EvaluationResult, EvaluationResultRegrade } from '../../semantic-plugin/src/evaluation-api.ts';
import { roundLabel, scopeId, shortId, timeLabel } from './evaluation-identity.ts';
import { maintenanceNames, maintenanceText } from './evaluation-groups.ts';

export function roundSource(round: EvaluationResult) {
  if (round.unstarted) return '未运行';
  return '策略 ' + round.strategy;
}

export function RoundIdentity({ round }: { round: EvaluationResult }) {
  return <small>{roundLabel(scopeId(round))} · {round.total} 题 · {round.datasetLabel} · {round.modelLabel} · {roundSource(round)}
    {round.resultId.startsWith('exec-') && ' · 执行 ' + shortId(round.resultId)}
    {round.completedAt && ' · 正式判完 ' + timeLabel(round.completedAt)}</small>;
}

export function AllocationReport({ round, report }: { round: EvaluationResult; report: EvaluationAllocations }) {
  return <section className="sw-index sw-eval-progress" aria-label="整轮进度">
    <div><h3>整轮进度</h3><strong>{report.assigned} / {report.total}</strong> 题已分配</div>
    <p>尚未运行策略，暂无成绩。</p>
    <RoundIdentity round={round} />
    {report.allocations.map(({ batchId, questionIds }) => <small key={batchId}>
      批次 {shortId(batchId)} · 已冻结题号 {questionIds.map(id => '#' + id).join('、')}
    </small>)}
  </section>;
}

export function AccuracyMetrics({ summary }: { summary: Pick<EvaluationReport['summary'], 'selection' | 'sql' | 'endToEnd'> }) {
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

export function RegradeReport({ report, round, strategy = round?.strategy }: {
  report: EvaluationRegrade | EvaluationResultRegrade; round?: EvaluationResult; strategy?: EvaluationResult['strategy'];
}) {
  const [group, setGroup] = useState('');
  const { summary } = report;
  const split = strategy === 'C' && report.rows.length > 0;
  const rows: Array<(typeof report.rows)[number]> = split && group ?
    report.rows.filter(row => (row.maintenance?.group ?? 'missing') === group) : report.rows;
  const title = round ? '整轮重评结果' : '独立重评结果';
  return <section className="sw-index sw-eval-regrade-report" aria-label={title}>
    <h3>{title}</h3>
    {round && <>
      <RoundIdentity round={round} />
      <small>每批仅采用该策略最近成功的独立重评。未重评题不计入准确率。</small>
    </>}
    <div className="sw-eval-progress">
      <div><p>已重评 {summary.published} / {summary.planned} 题</p>
        <p>{summary.planned} 题 · 有 EX {summary.graded} · 正确 {summary.endToEnd.numerator}</p></div>
      <progress value={summary.published} max={summary.planned || 1} aria-label="已重评题数" />
    </div>
    {split && <div className="sw-eval-action-bar">
      <label className="sw-field">维护集归属
        <select aria-label="维护集归属" value={group} onChange={event => setGroup(event.target.value)}>
          <option value="">全部</option>
          {Object.entries(maintenanceNames).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </label>
      <small>以下按各批 C 冻结时的归属统计 · 已重评 {rows.length} / {summary.published} 题
        {new Set(report.rows.flatMap(row => row.maintenance?.version ?? [])).size > 1 && ' · 混合范围'}
        {report.rows.some(row => !row.maintenance) && ' · 部分或全部归属不可用'}</small>
    </div>}
    <AccuracyMetrics summary={split && group ? formalAccuracy(rows) : summary} />
    {rows.length ? <table className="sw-eval-table" aria-label="逐题重评结果">
      <thead><tr><th scope="col">题号</th><th scope="col">评分结果</th><th scope="col">重评 EX</th><th scope="col">原版 BIRD EX</th>
        <th scope="col">评分口径</th></tr></thead>
      <tbody>{rows.map((row) => <tr key={row.questionId}><th scope="row">#{row.questionId}
        {strategy === 'C' && <small>{maintenanceText(row.maintenance)}</small>}</th>
        <td>{row.label}{'jobId' in row &&
          <small>批次 {shortId(row.batchId)} · 执行 {shortId(row.executionId)} · 重评 {shortId(row.jobId)}</small>}</td>
        <td>{row.ex ?? '—'}</td><td>{row.birdEx ?? '—'}</td>
        <td>{row.scorerVersion === 'bird-column-projection-ex-v1' ? '列映射' : row.scorerVersion}</td></tr>)}</tbody>
    </table> : <p>{split ? '该组暂无重评样本。' : '暂无已发布的重评结果。'}</p>}
  </section>;
}
