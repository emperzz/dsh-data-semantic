import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { useSelection } from '../../semantic-plugin/src/browser-state.ts';
import { type EvaluationBatch, type EvaluationBatches, type EvaluationEvidence, type EvaluationQuestion,
  type EvaluationReport, type EvaluationResultReport, type EvaluationResults, type EvaluationRow } from '../../semantic-plugin/src/evaluation-api.ts';
import { EvaluationControls, EvaluationError, evaluationRequest as request, useEvaluationProgress,
  type EvaluationScreen } from './evaluation-controls.tsx';
import { EvaluationSettingsPane } from './evaluation-settings.tsx';

const pollMs = 5_000;
const completedResultPollMs = 10_000;
const resultsParams = { view: 'results' };
const missing = '未取得';
const verdicts = { correct: '正确', incorrect: '错误', ungraded: '未判定' };
const states = { pending: '待答题', awaiting_score: '待评分', infrastructure_failure: '基础设施失败', graded: '已判定' };
const attemptStates = { scored: '已发布评分', interrupted: '执行中断', host_error: '宿主故障', model_error: '模型故障' };
const stages: Record<string, string> = { answer: '答题', score: '评分', prediction: '预测 SQL', reference: '参考 SQL', infrastructure: '基础设施' };
const count = (value?: number) => value?.toLocaleString('zh-CN') ?? missing;
const elapsed = (value?: number) => value === undefined ? missing : (value / 1000).toFixed(2) + ' 秒';
const date = (value?: string) => value ? new Date(value).toLocaleString('zh-CN') : missing;

function batchOptionLabel(batch: EvaluationBatch) {
  if (batch.origin === 'cli') return batch.label;
  const shortId = batch.batchId.replace(/^batch-/u, '').slice(0, 8);
  const identity = batch.createdAt ? `${date(batch.createdAt)} · ${shortId}` : shortId;
  return `${identity} · ${batch.label}`;
}

const unauthorized = (error: unknown) => error instanceof EvaluationError && [401, 403].includes(error.status);
const unavailable = (error: unknown) => error instanceof EvaluationError && [404, 422].includes(error.status);
const message = (error: unknown) => error instanceof EvaluationError ? error.message : '暂时无法读取评测，请重试。';

type QueryData = {
  batches?: EvaluationBatches;
  report?: EvaluationReport;
  detail?: EvaluationQuestion;
  listError?: string;
  reportError?: { batchId: string; message: string };
  detailError?: { batchId: string; questionId: number; message: string };
};

function useEvaluation(active: boolean, batchId: string, questionId: number | undefined) {
  const [data, setData] = useState<QueryData>({});
  const [revision, setRevision] = useState(0);
  const selected = data.batches?.batches.find((batch) => batch.batchId === batchId);
  const managed = selected?.controlState && ['preparing', 'queued', 'running', 'pause_requested'].includes(selected.controlState);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    let current: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = (change: (previous: QueryData) => QueryData) => {
      if (!signal.aborted) setData(change);
    };
    const clearAccess = (error: unknown) => update(() => ({ listError: message(error) }));
    async function refresh() {
      try {
        const batches = await request<EvaluationBatches>({ view: 'batches' }, signal);
        const registered = batches.batches.some((batch) => batch.batchId === batchId);
        update((previous) => ({
          ...previous, batches, listError: undefined,
          ...(!registered && { report: undefined, detail: undefined, reportError: undefined, detailError: undefined }),
        }));
        if (!registered) return;
      } catch (error) {
        if (unauthorized(error)) { clearAccess(error); return; }
        update((previous) => ({ ...previous, listError: message(error) }));
        return;
      }

      try {
        const report = await request<EvaluationReport>({ view: 'report', batchId }, signal);
        update((previous) => ({ ...previous, report, reportError: undefined }));
      } catch (error) {
        if (unauthorized(error)) { clearAccess(error); return; }
        update((previous) => ({
          ...previous, reportError: { batchId, message: message(error) },
          ...(unavailable(error) && { report: undefined, detail: undefined, detailError: undefined }),
        }));
        return;
      }
      if (questionId === undefined) return;
      try {
        const detail = await request<EvaluationQuestion>({ view: 'question', batchId, questionId: String(questionId) }, signal);
        update((previous) => ({ ...previous, detail, detailError: undefined }));
      } catch (error) {
        if (unauthorized(error)) { clearAccess(error); return; }
        update((previous) => ({
          ...previous, detailError: { batchId, questionId, message: message(error) },
          ...(unavailable(error) && { detail: undefined }),
        }));
      }
    }
    function read() {
      clearTimeout(timer);
      if (current || signal.aborted || document.visibilityState !== 'visible') return;
      current = refresh().finally(() => {
        current = undefined;
        if (!signal.aborted && batchId && document.visibilityState === 'visible') timer = setTimeout(read, managed ? 2000 : pollMs);
      });
    }
    read();
    window.addEventListener('focus', read);
    document.addEventListener('visibilitychange', read);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener('focus', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, [active, batchId, questionId, revision, managed]);
  return { ...data, revision, retry: () => setRevision((value) => value + 1) };
}

const filters = {
  target: { label: '目标库', value: (row: EvaluationRow) => row.targetDb, text: (row: EvaluationRow) => row.targetDb },
  difficulty: { label: '难度', value: (row: EvaluationRow) => row.difficulty, text: (row: EvaluationRow) => row.difficulty },
  verdict: { label: '判定', value: (row: EvaluationRow) => row.verdict ?? 'ungraded',
    text: (row: EvaluationRow) => verdicts[row.verdict ?? 'ungraded'] },
  reason: { label: '失败原因', value: (row: EvaluationRow) => row.ex === 0 || row.state === 'infrastructure_failure' ? row.reason.key : '',
    text: (row: EvaluationRow) => row.reason.label },
};
type Filter = keyof typeof filters;
const filterKeys = Object.keys(filters) as Filter[];
const emptyFilters = { target: '', difficulty: '', verdict: '', reason: '' };

type ReplayAction = (sessionId: string) => void;

export function EvaluationPane({ active, renderReplay }: {
  active: boolean; renderReplay: (sessionId: string, onClose: () => void) => ReactNode;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [screen, setScreen] = useState<EvaluationScreen>('report');
  const [batchId, selectBatch] = useSelection('evaluation-batch');
  const [criteria, setCriteria] = useState(emptyFilters);
  const [expanded, setExpanded] = useState<number>();
  const [replaySession, setReplaySession] = useState<string>();
  const data = useEvaluation(active, batchId, expanded);
  const selected = data.batches?.batches.find((batch) => batch.batchId === batchId);
  const report = data.report?.batch.batchId === batchId ? data.report : undefined;
  const reportError = data.reportError?.batchId === batchId ? data.reportError.message : undefined;
  const detail = data.detail?.batchId === batchId && data.detail.question.questionId === expanded ? data.detail : undefined;
  const detailError = data.detailError?.batchId === batchId && data.detailError.questionId === expanded ? data.detailError.message : undefined;
  const replayAvailable = active && !settingsOpen && !!replaySession && (detail?.answer?.sessionId === replaySession ||
    detail?.attempts.some(({ evidence }) => evidence?.sessionId === replaySession));
  useEffect(() => {
    if (!replayAvailable) setReplaySession(undefined);
  }, [replayAvailable]);
  function chooseBatch(id: string) {
    if (id === batchId) return;
    selectBatch(id);
    setExpanded(undefined);
    setCriteria(emptyFilters);
  }

  return <section className="sw-page sw-evaluation" aria-label="BIRD 评测">
    <header className="sw-page-title sw-eval-action-bar">
      <h2>BIRD 评测</h2>
      <Button size="sm" type="button" variant="outline" onClick={() => setSettingsOpen((open) => !open)}>
        {settingsOpen ? '返回评测' : '评测设置'}
      </Button>
    </header>
    {settingsOpen && active && <EvaluationSettingsPane onSaved={() => {
      setSettingsRevision((value) => value + 1);
      data.retry();
    }} onRun={() => { setScreen('model'); setSettingsOpen(false); }} />}
    <div hidden={settingsOpen}>
    {active && !settingsOpen && screen === 'report' && data.batches?.configured && !data.listError &&
      <OverallResults batches={data.batches.batches} batchId={batchId} revision={data.revision} onSelect={chooseBatch} />}
    <div className="sw-index sw-eval-selector">
      <label className="sw-field">评测批次
        <select aria-label="评测批次" value={selected?.batchId ?? ''} disabled={!data.batches?.batches.length}
          onChange={(event) => chooseBatch(event.target.value)}>
          <option value="">选择批次</option>
          {data.batches?.batches.map((batch) => <option value={batch.batchId} key={batch.batchId}>
            {batchOptionLabel(batch)}{batch.availability === 'unavailable' ? '（不可用）' : ''}
          </option>)}
        </select>
      </label>
      <Button size="sm" type="button" variant="outline" onClick={data.retry}>刷新评测</Button>
      {selected && <small className="sw-field-description">{selected.origin === 'cli' ? 'CLI 批次' : '工作台批次'} · {selected.createdAt ? date(selected.createdAt) : selected.batchId}</small>}
    </div>
    {active && data.batches?.configured && <EvaluationControls batch={selected} report={report} disabled={!!data.listError}
      screen={screen} onScreenChange={setScreen} settingsRevision={settingsRevision}
      onAccepted={(id) => { chooseBatch(id); data.retry(); }} />}
    {!data.batches && !data.listError && <p className="sw-loading" role="status">正在读取评测批次…</p>}
    {data.listError && <p className="sw-error" role="alert">{report && '上次数据已过时。'}{data.listError}</p>}
    {data.batches && !data.batches.configured && <div className="sw-index sw-eval-empty">
      <h3>尚未配置评测</h3><p>打开「评测设置」登记 BIRD 数据集和模型。</p>
    </div>}
    {data.batches?.configured && !data.batches.batches.length && <div className="sw-index sw-eval-empty">
      <h3>没有登记批次</h3><p>选择「运行模型」创建批次。也可以在宿主登记已有 CLI 批次。</p>
    </div>}
    {Boolean(data.batches?.batches.length) && !selected && <p className="sw-loading">选择一个批次以查看进度和逐题记录。</p>}
    {selected && !report && !(reportError || data.listError) && <p className="sw-loading" role="status">正在读取批次报告…</p>}
    {reportError && <p className="sw-error" role="alert">{report && '上次数据已过时。'}{reportError}</p>}
    {selected && report && selected.controlState !== 'preparing' && <Report report={report} criteria={criteria} onFilter={setCriteria} expanded={expanded}
      onExpand={setExpanded} detail={detail} detailError={detailError} retry={data.retry} onReplay={setReplaySession} />}
    </div>
    {replayAvailable && renderReplay(replaySession, () => setReplaySession(undefined))}
  </section>;
}

function OverallResults({ batches, batchId, revision, onSelect }: {
  batches: EvaluationBatch[]; batchId: string; revision: number; onSelect: (id: string) => void;
}) {
  const [historyId, selectHistory] = useSelection('evaluation-result');
  const catalog = useEvaluationProgress<EvaluationResults>(resultsParams, revision, pollMs);
  const completed = catalog?.value?.completed ?? [];
  const current = catalog?.value?.current;
  const latest = completed.find((entry) => !entry.unavailable) ?? completed[0];
  const selected = completed.find(({ resultId }) => resultId === historyId) ?? latest;
  const selectedId = selected && !selected.unavailable ? selected.resultId : undefined;
  const params = useMemo(() => selectedId ? { view: 'result', resultId: selectedId } : undefined, [selectedId]);
  const report = useEvaluationProgress<EvaluationResultReport>(params, revision, completedResultPollMs);
  const currentBatch = current?.batchIds.at(-1);
  return <>
    <section className="sw-index sw-eval-overall" aria-label="整体结果">
      <header className="sw-eval-action-bar">
        <h3>整体结果</h3>
        {completed.length > 1 && <label className="sw-field">完整评测记录
          <select value={historyId && selected?.resultId === historyId ? historyId : ''} onChange={(event) => {
            const id = event.target.value;
            selectHistory(id);
            const result = completed.find(({ resultId }) => resultId === id) ?? latest;
            if (batchId && !result?.batchIds.includes(batchId)) onSelect('');
          }}>
            <option value="">最近完成</option>
            {completed.map((entry) => <option key={entry.resultId} value={entry.resultId}>
              {entry.datasetLabel} · {entry.modelLabel} · {entry.completedAt ? date(entry.completedAt) : '不可用'} · {entry.resultId.slice(0, 8)}
            </option>)}
          </select>
        </label>}
      </header>
      {!catalog && <p role="status">正在读取完整评测…</p>}
      {catalog?.error && <p role="alert" className="sw-error">{catalog.error}</p>}
      {catalog?.value && !selected && <p>暂无完整评测</p>}
      {selected && <>
        <div className="sw-eval-result-meta">
          <strong>{selected.datasetLabel} · {selected.modelLabel}</strong>
          <small>{count(selected.total)} 题 · {count(selected.batchIds.length)} 个批次
            {selected.completedAt && <> · {date(selected.completedAt)} 完成</>}</small>
        </div>
        {selected.unavailable && <p role="alert" className="sw-error">完整评测的批次记录不可用。</p>}
        {selectedId && !report && <p role="status">正在读取整体统计…</p>}
        {report?.error && <p role="alert" className="sw-error">{report.error}</p>}
        {report?.value && <>
          {report.value.mixedVersions && <p>此评测的批次使用了不同版本的答题指令或评分规则。</p>}
          <AccuracyMetrics summary={report.value.summary} overall />
        </>}
        <details key={selected.resultId} className="sw-eval-result-batches">
          <summary>本次评测的批次</summary>
          <ul>
            {selected.batchIds.map((id) => {
              const batch = batches.find(({ batchId }) => batchId === id);
              return <li key={id}><Button type="button" size="sm" variant="outline" aria-pressed={batchId === id}
                disabled={!batch} onClick={() => onSelect(id)}>
                {batch ? batchOptionLabel(batch) : id.slice(0, 14) + ' · 批次不可用'}
              </Button></li>;
            })}
          </ul>
        </details>
      </>}
    </section>
    {current && <section className="sw-index sw-eval-progress" aria-label="当前轮进度">
      <div><h3>当前轮进度</h3><p>已正式判分 {count(current.graded)} / {count(current.total)} 题</p></div>
      <div>
        <progress max={current.total} value={current.graded} aria-label="当前轮已正式判分题数" />
        <p>{current.datasetLabel} · {current.modelLabel}</p>
      </div>
      {currentBatch && <Button size="sm" type="button" variant="outline" disabled={batchId === currentBatch}
        onClick={() => onSelect(currentBatch)}>查看当前轮最近批次</Button>}
    </section>}
  </>;
}

function AccuracyMetrics({ summary, overall = false }: { summary: EvaluationReport['summary']; overall?: boolean }) {
  const metrics = [
    ['端到端准确率', summary.endToEnd, 'EX 为 1 / EX 可用'],
    ['选库准确率', summary.selection, '选对库 / 已发布评分'],
    ['选对库后的 SQL 准确率', summary.sql, 'EX 为 1 / 选对库且 EX 可用'],
  ] as const;
  const ordered = overall ? metrics : [metrics[1], metrics[2], metrics[0]];
  return <div className="sw-eval-metrics">
    {ordered.map(([title, metric, rule]) => <section className="sw-index sw-eval-metric" key={title}
      aria-label={overall ? '整体' + title : title}>
      <h3>{title}</h3>
      <strong>{metric.denominator === 0 ? '—' : (100 * metric.numerator / metric.denominator).toFixed(1) + '%'}</strong>
      <small>{count(metric.numerator)} / {count(metric.denominator)} · {rule}</small>
    </section>)}
  </div>;
}

function Report({ report, criteria, onFilter, expanded, onExpand, detail, detailError, retry, onReplay }: {
  report: EvaluationReport; criteria: typeof emptyFilters; onFilter: (criteria: typeof emptyFilters) => void;
  expanded?: number; onExpand: (id?: number) => void; detail?: EvaluationQuestion; detailError?: string; retry: () => void; onReplay: ReplayAction;
}) {
  const { rows, summary } = report;
  const visible = rows.filter((row) => filterKeys.every((key) => !criteria[key] || filters[key].value(row) === criteria[key]));
  return <>
    <section className="sw-index sw-eval-progress" aria-label="批次进度">
      <div><h3>批次进度</h3><strong>{summary.published} / {summary.planned}</strong> 题已发布评分</div>
      <div><progress value={summary.published} max={summary.planned || 1} aria-label="已发布评分题数" />
        <p>有 EX {summary.graded} · 未完成 {summary.incomplete} · 基础设施失败 {summary.infrastructure}</p></div>
      <small>观察时间 {date(report.observedAt)}</small>
    </section>
    <AccuracyMetrics summary={summary} />
    <section className="sw-index sw-eval-records" aria-label="逐题记录">
      <header><h3>逐题记录</h3><p role="status">{visible.length} / {rows.length} 题</p></header>
      <div className="sw-eval-filters">
        {filterKeys.map((key) => {
          const filter = filters[key];
          const values = new Map(rows.flatMap((row) => filter.value(row) ? [[filter.value(row), filter.text(row)] as const] : []));
          if (criteria[key] && !values.has(criteria[key])) values.set(criteria[key], '当前筛选（无匹配）');
          return <label key={key} className="sw-field">{filter.label}
            <select aria-label={filter.label} value={criteria[key]} onChange={(event) => onFilter({ ...criteria, [key]: event.target.value })}>
              <option value="">全部</option>
              {[...values].sort((a, b) => a[1].localeCompare(b[1], 'zh-CN')).map(([value, label]) =>
                <option key={value} value={value}>{label}</option>)}
            </select>
          </label>;
        })}
      </div>
      {!visible.length ? <p className="sw-loading">没有符合筛选条件的题目。</p> :
        <table className="sw-eval-table" aria-label="逐题结果">
          <thead><tr><th scope="col">题号</th><th scope="col">数据库</th><th scope="col">难度</th><th scope="col">判定</th><th scope="col">预测</th></tr></thead>
          <tbody>{visible.map((row) => {
            const open = expanded === row.questionId;
            const detailId = 'sw-eval-question-' + row.questionId;
            return <Fragment key={row.questionId}>
              <tr>
                <th scope="row"><button type="button" className="sw-eval-expand" aria-expanded={open}
                  aria-controls={open ? detailId : undefined} onClick={() => onExpand(open ? undefined : row.questionId)}>
                  <span aria-hidden="true">{open ? '▾' : '▸'}</span> #{row.questionId}
                </button></th>
                <td><code>{row.targetDb}</code>{row.predictedDb && <small>预测 {row.predictedDb}</small>}</td>
                <td>{row.difficulty}</td>
                <td data-outcome={row.verdict ?? row.state}><span>{row.reason.label}</span><small>EX {row.ex ?? '—'}</small></td>
                <td>{row.predictionSaved ? '已保存' : '未保存'}</td>
              </tr>
              {open && <tr><td colSpan={5} className="sw-eval-detail">
                <div id={detailId}>
                  {detailError && <p className="sw-error" role="alert">{detail && '上次详情已过时。'}{detailError}{' '}
                    <Button size="sm" variant="outline" onClick={retry}>重试详情</Button></p>}
                  {!detail && !detailError && <p className="sw-loading" role="status">正在读取题目详情…</p>}
                  {detail && <Question detail={detail} onReplay={onReplay} />}
                </div>
              </td></tr>}
            </Fragment>;
          })}</tbody>
        </table>}
    </section>
  </>;
}

function Evidence({ evidence, onReplay }: { evidence: EvaluationEvidence; onReplay: ReplayAction }) {
  const { usage, diagnostic, sessionId } = evidence;
  return <>
    {diagnostic && <p>{diagnostic}</p>}
    <p>Token 输入 {count(usage.input)} · 输出 {count(usage.output)}
      {usage.cacheApplicable && <> · 缓存创建 {count(usage.cacheCreation)} · 缓存读取 {count(usage.cacheRead)}</>}</p>
    <p>用量上报 {count(usage.requestsWithUsage)} / {count(usage.requests)} 次请求</p>
    {sessionId ? <Button type="button" size="sm" variant="outline" onClick={() => onReplay(sessionId)}>打开原生会话</Button> :
      <p>未记录答题过程。</p>}
  </>;
}

function Question({ detail, onReplay }: { detail: EvaluationQuestion; onReplay: ReplayAction }) {
  const { question, answer, result, attempts } = detail;
  return <>
    <h4>题目 #{question.questionId}</h4>
    <p>{question.text}</p>
    <p>{states[question.state]} · {question.reason.label} · EX {question.ex ?? '—'}</p>
    {result?.stage && <p>评分阶段 {stages[result.stage]}</p>}
    <div className="sw-eval-comparison">
      <section><h5>预测 SQL</h5><p>预测库 <code>{question.predictedDb ?? missing}</code></p>
        {answer?.discoveryId && <p><code>{answer.discoveryId}</code></p>}
        <pre>{answer?.sql ?? '无有效 SQL 提交'}</pre></section>
      <section><h5>参考 SQL</h5><p>目标库 <code>{question.targetDb}</code></p>
        {question.targetDiscoveryId && <p><code>{question.targetDiscoveryId}</code></p>}
        <pre>{question.referenceSql}</pre></section>
    </div>
    <h5>答题过程与用量</h5>
    <p>答题耗时 {elapsed(answer?.durationMs)}{answer?.startedAt && <> · {date(answer.startedAt)} → {date(answer.endedAt)}</>}</p>
    {answer ? <Evidence evidence={answer} onReplay={onReplay} /> : <p>预测尚未保存。</p>}
    <h5>尝试记录</h5>
    {attempts.length ? <ol className="sw-eval-attempts">{attempts.map((attempt) => <li key={attempt.number}>
      <strong>尝试 {attempt.number} · {attempt.kind === 'score' ? '补评分' : '答题'}</strong>
      <p>{attempt.status ? attemptStates[attempt.status] : '尚无结束记录'}{attempt.stage && <> · {stages[attempt.stage]}</>}
        {attempt.code && <> · <code>{attempt.code}</code></>}</p>
      <p>{date(attempt.startedAt)}{attempt.endedAt && <> → {date(attempt.endedAt)} · {elapsed(attempt.durationMs)}</>}</p>
      {attempt.evidence && <Evidence evidence={attempt.evidence} onReplay={onReplay} />}
    </li>)}</ol> : <p>尚无尝试</p>}
  </>;
}
