import { reviewLabels, type ComparisonBasis, type reportTotals } from '../../semantic-eval/src/report-comparison.ts';
import type { EvaluationReport, EvaluationRow } from '../../semantic-plugin/src/evaluation-api.ts';
import { maintenanceNames } from './evaluation-groups.ts';

export function methodName(basis: ComparisonBasis) {
  return basis === 'current' ? 'EX1' : basis === 'bird' ? 'EX0' : 'Agent 复核';
}

export function VerdictCounts({ counts, selected, filter }: {
  counts: ReturnType<typeof reportTotals>['verdicts']; selected?: string; filter?: (key: string) => void;
}) {
  return <div role="group" aria-label="四类复核结论" className="sw-eval-actions">
    {Object.entries(counts).map(([key, count]) => {
      const label = reviewLabels[key as keyof typeof reviewLabels] + ' ' + count;
      return filter ? <button key={key} type="button" className="sw-eval-filter"
        aria-pressed={selected === key} onClick={() => filter(selected === key ? '' : key)}>{label}</button> :
        <small key={key}>{label}</small>;
    })}
  </div>;
}

export function AccuracyMetrics({ summary, basis }: {
  summary: Pick<EvaluationReport['summary'], 'selection' | 'sql' | 'endToEnd'>; basis: ComparisonBasis;
}) {
  const method = methodName(basis);
  const metrics = [
    ['选库准确率', summary.selection, '选对库 / 已发布评分'],
    ['选对库后的 SQL 准确率', summary.sql, method + ' 正确 / 选对库且有判定'],
    ['端到端准确率', summary.endToEnd, method + ' 正确 / 有判定'],
  ] as const;
  return <div className="sw-eval-metrics">
    {metrics.map(([title, metric, rule]) => <section className="sw-index sw-eval-metric" key={title} aria-label={title}>
      <h3>{title}</h3>
      <strong>{metric.denominator === 0 ? '—' : (100 * metric.numerator / metric.denominator).toFixed(1) + '%'}</strong>
      <small>{metric.numerator.toLocaleString('zh-CN')} / {metric.denominator.toLocaleString('zh-CN')} · {rule}</small>
    </section>)}
  </div>;
}

type GroupRow = { maintenance?: EvaluationRow['maintenance'] };

export function MaintenanceFilter({ rows, group, onChange }: {
  rows: GroupRow[]; group: string; onChange: (group: string) => void;
}) {
  const missing = rows.filter(row => !row.maintenance).length;
  return <label className="sw-field">维护集归属
    <select aria-label="维护集归属" value={group} onChange={event => onChange(event.target.value)}>
      <option value="">全部</option>
      {Object.entries(maintenanceNames).map(([key, name]) =>
        (key !== 'missing' || missing > 0 || group === key) && <option key={key} value={key}>{name}</option>)}
    </select>
    {!!missing && <small>归属不可用 {missing} 题，请核对受管题集与批次摘要。</small>}
  </label>;
}