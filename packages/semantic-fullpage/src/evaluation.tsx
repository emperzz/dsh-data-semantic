import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { useSelection } from '../../semantic-plugin/src/browser-state.ts';
import { type EvaluationBatch, type EvaluationBatches, type EvaluationEvidence, type EvaluationQuestion,
  type EvaluationReport, type EvaluationResult, type EvaluationResultRegrade, type EvaluationResultReport, type EvaluationResults,
  type EvaluationRow } from '../../semantic-plugin/src/evaluation-api.ts';
import { EvaluationControls, EvaluationError, evaluationRequest as request, useEvaluationProgress,
  type EvaluationScreen } from './evaluation-controls.tsx';
import { EvaluationSettingsPane } from './evaluation-settings.tsx';
import { AccuracyMetrics, RegradeReport, RoundIdentity } from './evaluation-report.tsx';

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
        if (!signal.aborted && document.visibilityState === 'visible') timer = setTimeout(read, managed ? 2000 : pollMs);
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
  const [scopeBatchId, selectScopeBatch] = useState('');
  const [runBatchId, selectRunBatch] = useSelection('evaluation-batch');
  const batchId = screen === 'model' ? runBatchId : scopeBatchId;
  const [criteria, setCriteria] = useState(emptyFilters);
  const [expanded, setExpanded] = useState<number>();
  const [replaySession, setReplaySession] = useState<string>();
  const data = useEvaluation(active, batchId, expanded);
  const selected = data.batches?.batches.find((batch) => batch.batchId === batchId);
  const report = data.report?.batch.batchId === batchId ? data.report : undefined;
  const reportError = data.reportError?.batchId === batchId ? data.reportError.message : undefined;
  const showRound = active && !settingsOpen && screen !== 'model' && !batchId && !!data.batches?.configured && !data.listError;
  const catalog = useEvaluationProgress<EvaluationResults>(showRound ? resultsParams : undefined, data.revision, pollMs);
  const completed = catalog?.value?.completed ?? [];
  const round = completed.find(({ unavailable }) => !unavailable) ?? catalog?.value?.current ?? completed[0];
  const roundId = round && !round.unavailable ? round.resultId : undefined;
  const roundParams = useMemo(() => roundId && screen === 'report' ? { view: 'result', resultId: roundId } : undefined, [roundId, screen]);
  const regradeParams = useMemo(() => roundId && screen === 'regrade' ?
    { view: 'result-regrade', resultId: roundId } : undefined, [roundId, screen]);
  const roundReport = useEvaluationProgress<EvaluationResultReport>(roundParams, data.revision, completedResultPollMs);
  const regradeReport = useEvaluationProgress<EvaluationResultRegrade>(regradeParams, data.revision, pollMs);
  const detailBatch = roundReport?.value?.rows.find(({ questionId }) => questionId === expanded)?.batchId;
  const roundDetailParams = useMemo(() => detailBatch && expanded !== undefined ?
    { view: 'question', batchId: detailBatch, questionId: String(expanded) } : undefined, [detailBatch, expanded]);
  const roundDetail = useEvaluationProgress<EvaluationQuestion>(roundDetailParams, data.revision, completedResultPollMs);
  const detail = batchId ? data.detail?.batchId === batchId && data.detail.question.questionId === expanded ? data.detail : undefined :
    roundDetail?.value;
  const detailError = batchId ?
    data.detailError?.batchId === batchId && data.detailError.questionId === expanded ? data.detailError.message : undefined :
    roundDetail?.error;
  const replayAvailable = active && !settingsOpen && !!replaySession && (detail?.answer?.sessionId === replaySession ||
    detail?.attempts.some(({ evidence }) => evidence?.sessionId === replaySession));
  useEffect(() => {
    if (!replayAvailable) setReplaySession(undefined);
  }, [replayAvailable]);
  function resetReportSelection() {
    setExpanded(undefined);
    setCriteria(emptyFilters);
  }

  function chooseBatch(id: string) {
    if (screen === 'model') selectRunBatch(id);
    selectScopeBatch(id);
    resetReportSelection();
  }

  function changeScreen(next: EvaluationScreen) {
    if (next === screen) return;
    if (next === 'model' && scopeBatchId) selectRunBatch(scopeBatchId);
    resetReportSelection();
    setScreen(next);
  }

  const roundQuery = screen === 'regrade' ? regradeReport : roundReport;
  const visibleReport = screen === 'regrade' ? undefined : batchId ?
    (selected?.controlState !== 'preparing' ? report : undefined) : roundReport?.value;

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
    <div className="sw-index sw-eval-selector">
      <label className="sw-field">评测批次
        <select aria-label="评测批次" value={selected?.batchId ?? ''} disabled={!data.batches?.batches.length}
          onChange={(event) => chooseBatch(event.target.value)}>
          <option value="">{screen === 'model' ? '选择批次' : '整轮'}</option>
          {data.batches?.batches.map((batch) => <option value={batch.batchId} key={batch.batchId}>
            {batchOptionLabel(batch)}{batch.availability === 'unavailable' ? '（不可用）' : ''}
          </option>)}
        </select>
      </label>
      <Button size="sm" type="button" variant="outline" onClick={data.retry}>刷新评测</Button>
      {selected && <small className="sw-field-description">{selected.origin === 'cli' ? 'CLI 批次' : '工作台批次'} · {selected.createdAt ? date(selected.createdAt) : selected.batchId}</small>}
    </div>
    {active && data.batches?.configured && <EvaluationControls batch={selected} report={report} disabled={!!data.listError}
      screen={screen} onScreenChange={changeScreen} settingsRevision={settingsRevision} reportRevision={data.revision}
      onAccepted={(id) => { if (screen === 'model') selectRunBatch(id); data.retry(); }} />}
    {!data.batches && !data.listError && <p className="sw-loading" role="status">正在读取评测批次…</p>}
    {data.listError && <p className="sw-error" role="alert">{report && '上次数据已过时。'}{data.listError}</p>}
    {data.batches && !data.batches.configured && <div className="sw-index sw-eval-empty">
      <h3>尚未配置评测</h3><p>打开「评测设置」登记 BIRD 数据集和模型。</p>
    </div>}
    {data.batches?.configured && !data.batches.batches.length && <div className="sw-index sw-eval-empty">
      <h3>没有登记批次</h3><p>选择「运行模型」创建批次。也可以在宿主登记已有 CLI 批次。</p>
    </div>}
    {showRound && <>
      {(!catalog || (roundId && !roundQuery)) && <p className="sw-loading" role="status">正在读取整轮报告…</p>}
      {catalog?.value && !round && !!data.batches?.batches.length && <p className="sw-loading">暂无可查看的整轮评测。</p>}
      {round?.unavailable && <p className="sw-error" role="alert">整轮评测的批次记录不可用。</p>}
      {(catalog?.error || roundQuery?.error) && <p className="sw-error" role="alert">{catalog?.error ?? roundQuery?.error}</p>}
      {screen === 'regrade' && round && regradeReport?.value && <RegradeReport report={regradeReport.value} round={round} />}
    </>}
    {selected && !report && !(reportError || data.listError) && <p className="sw-loading" role="status">正在读取批次报告…</p>}
    {reportError && <p className="sw-error" role="alert">{report && '上次数据已过时。'}{reportError}</p>}
    {visibleReport && <Report report={visibleReport} round={batchId ? undefined : round} criteria={criteria}
        onFilter={setCriteria} expanded={expanded} onExpand={setExpanded} detail={detail} detailError={detailError}
        retry={data.retry} onReplay={setReplaySession} />}
    </div>
    {replayAvailable && renderReplay(replaySession, () => setReplaySession(undefined))}
  </section>;
}

function Report({ report, round, criteria, onFilter, expanded, onExpand, detail, detailError, retry, onReplay }: {
  report: EvaluationReport | EvaluationResultReport; round?: EvaluationResult;
  criteria: typeof emptyFilters; onFilter: (criteria: typeof emptyFilters) => void;
  expanded?: number; onExpand: (id?: number) => void; detail?: EvaluationQuestion; detailError?: string; retry: () => void; onReplay: ReplayAction;
}) {
  const { rows, summary } = report;
  const visible = rows.filter((row) => filterKeys.every((key) => !criteria[key] || filters[key].value(row) === criteria[key]));
  const title = round ? '整轮进度' : '批次进度';
  const published = round ? summary.graded : summary.published;
  return <>
    <section className="sw-index sw-eval-progress" aria-label={title}>
      <div><h3>{title}</h3><strong>{published} / {summary.planned}</strong> {round ? '题已正式判分' : '题已发布评分'}</div>
      <div><progress value={published} max={summary.planned || 1} aria-label="已发布评分题数" />
        <p>有 EX {summary.graded} · 未完成 {summary.incomplete} · 基础设施失败 {summary.infrastructure}</p></div>
      {round && <RoundIdentity round={round} />}
      {'mixedVersions' in report && report.mixedVersions && <small>本轮使用了不同版本的答题指令或评分规则。</small>}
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
                <td data-outcome={row.verdict ?? row.state}><span>{row.reason.label}</span>
                  <small>EX {row.ex ?? '—'}{row.ex !== row.birdEx && <> · 原版 BIRD EX {row.birdEx ?? '—'}</>}</small></td>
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
    <p>{states[question.state]} · {question.reason.label} · EX {question.ex ?? '—'}
      {question.ex !== question.birdEx && <> · 原版 BIRD EX {question.birdEx ?? '—'}</>}</p>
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
