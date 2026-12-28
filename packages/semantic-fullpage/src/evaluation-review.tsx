import { useEffect, useRef, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { reviewFor, reviewLabels, type ComparisonBasis } from '../../semantic-eval/src/report-comparison.ts';
import { strategyIds, type Strategy } from '../../semantic-eval/src/strategies.ts';
import { evaluationSettingsPath, type EvaluationOverview, type EvaluationRow, type EvaluationSettings,
  type ReviewDetail, type ReviewJob, type ReviewSummary, type ReviewTarget } from '../../semantic-plugin/src/evaluation-api.ts';
import { activeJob, EvaluationError, evaluationRequest, jobStates } from './evaluation-controls.tsx';
import { requestId, shortId, timeLabel } from './evaluation-identity.ts';

type Entries = EvaluationOverview['entries'];
type AccessLost = (message: string) => void;
const profileLabel = ({ modelLabel, profile }: ReviewSummary | ReviewJob) => modelLabel + ' · 复核口径 ' + shortId(profile);

export function ReviewMethod({ entries, basis, onChange }: {
  entries: Entries; basis: ComparisonBasis; onChange: (basis: ComparisonBasis) => void;
}) {
  const profiles = new Map<string, string>();
  for (const { report } of entries) for (const row of report?.rows ?? []) {
    for (const review of row.reviews ?? []) profiles.set('review:' + review.profile, profileLabel(review));
  }
  return <label className="sw-field sw-eval-source">判定方法
    <select aria-label="判定方法" value={basis} onChange={event => onChange(event.target.value as ComparisonBasis)}>
      <option value="bird">EX0 原始判定</option>
      <option value="current">EX1 扩展判定</option>
      {!profiles.size && !basis.startsWith('review:') && <option disabled>Agent 复核 · 暂无结论</option>}
      {basis.startsWith('review:') && !profiles.has(basis) && <option value={basis} disabled>所选复核暂无结论</option>}
      {[...profiles].map(([id, label]) => <option key={id} value={id}>Agent 复核 · {label}</option>)}
    </select>
  </label>;
}

const roles: Record<string, string> = { system: '复核指令', user: '题目与评分信息', assistant: '复核模型', tool: '查询结果' };

export function QuestionReview({ question, basis, onAccessLost }: {
  question: EvaluationRow; basis: ComparisonBasis; onAccessLost: AccessLost;
}) {
  const [selected, select] = useState<string>();
  const [result, setResult] = useState<{ jobId: string; questionId: number; detail?: ReviewDetail; error?: string }>();
  const { reviews, questionId } = question;
  const matching = reviewFor(question, basis);
  const jobId = reviews?.find(item => item.jobId === selected)?.jobId ?? matching?.jobId;
  const current = result?.jobId === jobId && result?.questionId === questionId ? result : undefined;
  useEffect(() => {
    if (!jobId) return;
    setResult(undefined);
    const controller = new AbortController();
    const { signal } = controller;
    evaluationRequest<ReviewDetail>({ view: 'review', jobId, questionId: String(questionId) }, signal)
      .then(detail => { if (!signal.aborted) setResult({ jobId, questionId, detail }); })
      .catch(error => {
        if (signal.aborted) return;
        if (error instanceof EvaluationError && error.status === 401) return onAccessLost(error.message);
        setResult({ jobId, questionId, error: error instanceof EvaluationError ? error.message : '无法读取复核详情，请刷新。' });
      });
    return () => controller.abort();
  }, [jobId, questionId, onAccessLost, reviews]);
  if (!reviews?.length) return <small>Agent 复核 · 暂无结论</small>;
  return <section className="sw-eval-access" aria-label="Agent 复核">
    <label className="sw-field">复核历史 · {reviews.length} 次
      <select aria-label="复核历史" value={jobId ?? ''} onChange={event => select(event.target.value)}>
        {!jobId && <option value="" disabled>选择记录查看理由和会话</option>}
        {reviews.map(item => <option key={item.jobId} value={item.jobId}>
          {reviewLabels[item.verdict]} · {profileLabel(item)} · 作业 {shortId(item.jobId)}
        </option>)}
      </select>
    </label>
    {jobId && !current && <p role="status">正在读取复核详情…</p>}
    {current?.error && <p className="sw-error" role="alert">{current.error}</p>}
    {current?.detail && <>
      <p><strong>{reviewLabels[current.detail.verdict]}</strong> · {current.detail.reason}</p>
      {current.detail.trace.length > 0 && <details>
        <summary>复核会话与查询</summary>
        {current.detail.trace.map(({ role, text }, index) => <div key={index}>
          <small>{roles[role] ?? role}</small><pre>{text}</pre>
        </div>)}
      </details>}
    </>}
  </section>;
}

type ReviewCommand = { action: 'review'; modelId: string; targets: ReviewTarget[] } |
  { action: 'pause-review' | 'resume-review'; groupId: string };
type Pending = { request: ReviewCommand & { requestId: string }; label: string };

function readPending(storage: string) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storage) ?? 'null') as Pending | null;
    if (saved?.request?.requestId && ['review', 'pause-review', 'resume-review'].includes(saved.request.action)) return saved;
  } catch { /* Session storage is optional. */ }
}

function ReviewProgress({ jobs, disabled, submit }: {
  jobs: ReviewJob[]; disabled: boolean; submit: (command: ReviewCommand, label: string) => void;
}) {
  const { groupId, createdAt } = jobs[0];
  const active = jobs.some(activeJob);
  const remaining = jobs.find(job => job.state !== 'completed');
  const state = active ? '进行中' : remaining ? jobStates[remaining.state] : '已完成';
  const completed = jobs.reduce((total, job) => total + job.completed, 0);
  const total = jobs.reduce((total, job) => total + job.total, 0);
  const label = active ? '暂停复核' : '继续复核';
  return <div className="sw-eval-review-group">
    <div className="sw-eval-action-bar">
      <strong>{state} · {completed} / {total} 份答卷</strong>
      {remaining && <Button size="sm" variant="outline" disabled={disabled}
        onClick={() => submit({ action: active ? 'pause-review' : 'resume-review', groupId }, label + ' · ' + groupId)}>{label}</Button>}
    </div>
    <progress value={completed} max={total} aria-label="已完成复核" />
    <small>{timeLabel(createdAt)} · {profileLabel(jobs[0])} · 复核 {shortId(groupId)}</small>
    <details open={!!remaining || undefined}>
      <summary>本次共 {jobs.length} 个执行，暂停和继续对整组生效</summary>
      {jobs.map(job => <div key={job.jobId} className="sw-eval-plan-row">
        <b>{job.strategy} · 批次 {shortId(job.batchId)}</b>
        <span title={job.executionId}>执行 {shortId(job.executionId)}</span>
        <span title={job.jobId}>作业 {shortId(job.jobId)}</span>
        <span>{jobStates[job.state]} · {job.completed} / {job.total}</span>
        {job.message && <small>{job.message}</small>}
      </div>)}
    </details>
  </div>;
}

export function ReviewPanel({ scope, entries, jobs, error, initialStrategy, initialQuestion, disabled, onRefresh, onAccessLost }: {
  scope: string; entries: Entries; jobs?: ReviewJob[]; error?: string; initialStrategy?: Strategy; initialQuestion?: number;
  disabled: boolean; onRefresh: (accepted: boolean) => void; onAccessLost: AccessLost;
}) {
  const storage = 'semantic-workbench.review.' + scope;
  const [pending, setPending] = useState(() => readPending(storage));
  const [settings, setSettings] = useState<EvaluationSettings>();
  const [modelId, setModel] = useState('');
  const [selection, setSelection] = useState<Strategy[]>(initialStrategy ? [initialStrategy] : [...strategyIds]);
  const [ids, setIds] = useState(String(initialQuestion ?? ''));
  const [preview, setPreview] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  const submitting = useRef<AbortController>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    evaluationRequest<EvaluationSettings>({}, signal, undefined, evaluationSettingsPath)
      .then(value => { if (!signal.aborted) setSettings(value); })
      .catch(error => {
        if (signal.aborted) return;
        if (error instanceof EvaluationError && error.status === 401) return onAccessLost(error.message);
        setFailure(error instanceof EvaluationError ? error.message : '无法读取 DSH 模型。');
      });
    return () => { controller.abort(); submitting.current?.abort(); };
  }, [onAccessLost]);

  const model = settings?.models.find(model => model.id === modelId);
  const available = entries.flatMap(({ batch, report }) => {
    const strategy = batch.conditions?.strategy;
    if (!strategy || !batch.executionId || !report || batch.availability === 'unavailable') return [];
    const questions = report.rows.filter(row => row.state === 'graded' || row.reason.status === 'reference_sql_error');
    return questions.length ? [{ batchId: batch.batchId, executionId: batch.executionId, strategy, questions }] : [];
  });
  const requested = ids.trim() ? ids.trim().split(/[\s,，、]+/u).map(id => id.replace(/^#/u, '')) : [];
  const include = new Set(requested.map(Number));
  const targets = available.flatMap(({ batchId, executionId, strategy, questions }) => {
    if (!selection.includes(strategy)) return [];
    const questionIds = questions.map(row => row.questionId).filter(id => !include.size || include.has(id));
    return questionIds.length ? [{ batchId, executionId, questionIds }] : [];
  });
  const chosen = new Set(targets.flatMap(target => target.questionIds));
  const invalid = requested.filter(id => !/^\d+$/u.test(id) || !chosen.has(Number(id)));
  const count = targets.reduce((total, target) => total + target.questionIds.length, 0);
  const summary = targets.length + ' 个执行 · ' + count + ' 份答卷';
  const signature = JSON.stringify([modelId, targets]);
  const groups = Map.groupBy(jobs ?? [], job => job.groupId);
  const relevant = [...groups.values()].filter(items => items.some(job => entries.some(e => e.batch.executionId === job.executionId)));
  const conflict = jobs?.some(job => activeJob(job) && targets.some(target => target.executionId === job.executionId));
  const locked = disabled || busy || !!pending || !jobs;
  const canStart = model && !locked && !conflict && targets.length > 0 && !invalid.length;
  function save(next?: Pending) {
    setPending(next);
    try {
      if (next) sessionStorage.setItem(storage, JSON.stringify(next));
      else sessionStorage.removeItem(storage);
    } catch { /* Keep the request ID in memory. */ }
  }
  async function send(command: Pending) {
    if (submitting.current || disabled) return;
    const { signal } = submitting.current = new AbortController();
    setFailure(undefined);
    setBusy(true);
    setPreview(undefined);
    save(command);
    try {
      await evaluationRequest({}, signal, command.request);
      if (signal.aborted) return;
      save();
      onRefresh(true);
    } catch (failure) {
      if (signal.aborted) return;
      if (failure instanceof EvaluationError && failure.status === 401) return onAccessLost(failure.message);
      if (failure instanceof EvaluationError && failure.status < 500) {
        save();
        onRefresh(false);
      }
      setFailure(failure instanceof EvaluationError ? failure.message : '与宿主连接中断，请核对复核记录。');
    } finally {
      submitting.current = undefined;
      if (!signal.aborted) setBusy(false);
    }
  }
  const submit = (command: ReviewCommand, label: string) => send({ request: { ...command, requestId: requestId() }, label });
  function executionList(targets: ReviewTarget[]) {
    return targets.map(({ batchId, executionId, questionIds }) => {
      const source = available.find(item => item.executionId === executionId && item.batchId === batchId);
      return <details key={executionId}>
        <summary>{source?.strategy ?? '来源不可用'} · 批次 {shortId(batchId)} · 执行 {shortId(executionId)} · {questionIds.length} 题</summary>
        <small>{executionId} · #{questionIds.join('、#')}</small>
      </details>;
    });
  }

  return <section className="sw-index sw-eval-pairs" aria-label="Agent 复核">
    <header><h3>Agent 复核</h3>
      <small>在原快照上核对答卷，保留原预测和 EX。默认包含已评分的正确和错误答卷，重复复核会保留历次结论。</small>
    </header>
    {(failure || error) && <p role="alert" className="sw-error">{failure ?? error}</p>}
    {pending && !busy && <div className="sw-eval-confirm">
      <p>回执待确认 · {pending.label}</p>
      {pending.request.action === 'review' && executionList(pending.request.targets)}
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => send(pending)}>重试原复核请求</Button>
    </div>}
    {available.length ? <>
      <div className="sw-eval-options">
        <label className="sw-field">复核模型
          <select aria-label="复核模型" value={modelId} disabled={!settings || locked}
            onChange={event => { setModel(event.target.value); setPreview(undefined); }}>
            <option value="">{!settings ? '读取模型中…' : settings.models.length ? '选择 DSH 模型' : '暂无可用模型'}</option>
            {settings?.models.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
          </select>
        </label>
        <label className="sw-field">复核题号
          <input aria-label="复核题号" value={ids} disabled={locked} placeholder="留空选全部，多题用逗号分隔"
            onChange={event => { setIds(event.target.value); setPreview(undefined); }} />
        </label>
      </div>
      <div className="sw-eval-actions" role="group" aria-label="复核策略">
        {strategyIds.map(id => {
          const count = available.filter(item => item.strategy === id).reduce((total, item) => total + item.questions.length, 0);
          return <label key={id}><input type="checkbox" checked={!!count && selection.includes(id)} disabled={locked || !count}
            onChange={event => { setSelection(event.target.checked ? [...selection, id] : selection.filter(key => key !== id)); setPreview(undefined); }} />
            策略 {id} · 可复核 {count} 题</label>;
        })}
      </div>
      {invalid.length > 0 && <small role="alert" className="sw-error">所选策略没有可复核的题号 #{invalid.join('、#')}。</small>}
      {conflict && <small>所选执行有进行中的复核，请先查看下方进度。</small>}
      <div className="sw-eval-actions">
        <Button size="sm" variant="outline" disabled={!canStart} onClick={() => setPreview(signature)}>预览复核</Button>
        <strong>{summary}</strong>
      </div>
      {preview === signature && canStart && <section className="sw-eval-confirm" aria-label="复核预览">
        <strong>将调用 {model.label}，可能产生费用。最多并行 {settings?.concurrency} 题。</strong>
        {executionList(targets)}
        <div className="sw-eval-actions">
          <Button size="sm" onClick={() => submit({ action: 'review', modelId, targets }, model.label + ' · ' + summary)}>确认启动复核</Button>
          <Button size="sm" variant="outline" onClick={() => setPreview(undefined)}>取消</Button>
        </div>
      </section>}
    </> : <p>当前范围暂无可复核的已评分题。</p>}
    <section className="sw-eval-review-jobs" aria-label="复核记录">
      <h4>复核记录</h4>
      <small>在「查看结果」中选择判定方法并展开题目，可查看逐次结论、理由和会话。</small>
      {!relevant.length && <p>{jobs ? '此范围还没有复核记录。' : '正在读取复核记录…'}</p>}
      {relevant.map(group => <ReviewProgress key={group[0].groupId} jobs={group} disabled={locked} submit={submit} />)}
    </section>
  </section>;
}
