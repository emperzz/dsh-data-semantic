import { useEffect, useRef, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { ComparisonBasis } from '../../semantic-eval/src/report-comparison.ts';
import { strategyIds, type Strategy } from '../../semantic-eval/src/strategies.ts';
import { evaluationSettingsPath, type EvaluationOverview, type EvaluationSettings,
  type ReviewJob, type ReviewSummary, type ReviewTarget } from '../../semantic-plugin/src/evaluation-api.ts';
import { activeJob, EvaluationError, evaluationRequest, jobStates } from './evaluation-controls.tsx';
import { activeQuestions, requestId, shortId, timeLabel } from './evaluation-identity.ts';

type Entries = EvaluationOverview['entries'];
type AccessLost = (message: string) => void;
export const profileLabel = ({ modelLabel, profile }: ReviewSummary | ReviewJob) => modelLabel + ' · 复核口径 ' + shortId(profile);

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

type ReviewCommand = { action: 'review'; modelId: string; targets: ReviewTarget[]; onlyMissing?: true } |
  { action: 'pause-review' | 'resume-review'; groupId: string; jobId?: string };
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
  const unfinished = jobs.filter(job => job.state !== 'completed');
  const failed = unfinished.some(job => job.state === 'failed');
  const state = active ? '进行中' : !unfinished.length ? '已完成' :
    failed && unfinished.some(job => job.state === 'paused') ? '已暂停，部分失败' :
    failed ? '失败' : jobStates[unfinished[0].state];
  const completed = jobs.reduce((total, job) => total + job.completed, 0);
  const total = jobs.reduce((total, job) => total + job.total, 0);
  const label = active ? '暂停复核' : failed ? '继续全部未完成' : '继续复核';
  const groupAction = unfinished.length > 1 || (unfinished.length === 1 && !failed);
  return <div className="sw-eval-review-group">
    <div className="sw-eval-action-bar">
      <strong>{state} · {completed} / {total} 份答卷</strong>
      {groupAction && <Button size="sm" variant="outline" disabled={disabled}
        onClick={() => submit({ action: active ? 'pause-review' : 'resume-review', groupId }, label + ' · ' + groupId)}>{label}</Button>}
    </div>
    <progress value={completed} max={total} aria-label="已完成复核" />
    <small>{timeLabel(createdAt)} · {profileLabel(jobs[0])} · 复核 {shortId(groupId)}</small>
    <details open={!!unfinished.length || undefined}>
      <summary>本次共 {jobs.length} 个执行，暂停和继续对整组生效，重试仅处理对应作业的缺口</summary>
      {jobs.map(job => <div key={job.jobId} className="sw-eval-plan-row">
        <b>{job.strategy} · 批次 {shortId(job.batchId)}</b>
        <span title={job.executionId}>执行 {shortId(job.executionId)}</span>
        <span title={job.jobId}>作业 {shortId(job.jobId)}</span>
        <span>{jobStates[job.state]} · {job.completed} / {job.total}</span>
        {!!job.activeQuestionIds?.length && <small>{activeQuestions(job.activeQuestionIds)}</small>}
        {(job.message || job.state === 'failed') && <small className="sw-eval-action-bar">
          {job.message}
          {job.state === 'failed' && <Button size="sm" variant="outline" disabled={disabled}
            onClick={() => submit({ action: 'resume-review', groupId, jobId: job.jobId }, '重试失败作业 · ' + job.jobId)}>
            重试未完成的 {job.total - job.completed} 题
          </Button>}
        </small>}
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
  const [repeat, setRepeat] = useState(false);
  function resetSelection() {
    setRepeat(false);
    setPreview(undefined);
  }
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
  const candidates = available.flatMap(({ batchId, executionId, strategy, questions }) => {
    if (!selection.includes(strategy)) return [];
    return [{ batchId, executionId, rows: questions.filter(row => !include.size || include.has(row.questionId)) }];
  });
  const rows = candidates.flatMap(target => target.rows);
  const reviewed = rows.filter(row => row.reviews?.length).length;
  const targets = candidates.flatMap(({ batchId, executionId, rows }) => {
    const questionIds = rows.filter(row => repeat || !row.reviews?.length).map(row => row.questionId);
    return questionIds.length ? [{ batchId, executionId, questionIds }] : [];
  });
  const chosen = new Set(rows.map(row => row.questionId));
  const invalid = requested.filter(id => !/^\d+$/u.test(id) || !chosen.has(Number(id)));
  const count = targets.reduce((total, target) => total + target.questionIds.length, 0);
  const summary = targets.length + ' 个执行 · ' + count + ' 份答卷';
  const signature = JSON.stringify([modelId, targets, reviewed, repeat, settings?.concurrency]);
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
      if (command.request.action === 'review') setRepeat(false);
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
      <small>在原快照上核对答卷，保留原预测和 EX。默认只补没有复核结论的答卷。暂停或失败后，请在下方原记录继续或重试。</small>
    </header>
    {settings && <small>评测设置 · 每个执行最多并行 {settings.concurrency} 题，启动或继续时生效。各执行依次排队。</small>}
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
            onChange={event => { setIds(event.target.value); resetSelection(); }} />
        </label>
      </div>
      <div className="sw-eval-actions" role="group" aria-label="复核策略">
        {strategyIds.map(id => {
          const count = available.filter(item => item.strategy === id).reduce((total, item) => total + item.questions.length, 0);
          return <label key={id}><input type="checkbox" checked={!!count && selection.includes(id)} disabled={locked || !count}
            onChange={event => { setSelection(event.target.checked ? [...selection, id] : selection.filter(key => key !== id)); resetSelection(); }} />
            策略 {id} · 可复核 {count} 题</label>;
        })}
      </div>
      {reviewed > 0 && <label><input type="checkbox" checked={repeat} disabled={locked}
        onChange={event => { setRepeat(event.target.checked); setPreview(undefined); }} />
        同时重新复核已有结论的 {reviewed} 份答卷（含其他模型）</label>}
      {invalid.length > 0 && <small role="alert" className="sw-error">所选策略没有可复核的题号 #{invalid.join('、#')}。</small>}
      {conflict && <small>所选执行有进行中的复核，请先查看下方进度。</small>}
      <div className="sw-eval-actions">
        <Button size="sm" variant="outline" disabled={!canStart} onClick={() => setPreview(signature)}>预览复核</Button>
        <strong>{summary}</strong>
      </div>
      {preview === signature && canStart && <section className="sw-eval-confirm" aria-label="复核预览">
        <strong>将调用 {model.label}，可能产生费用。最多并行 {settings?.concurrency} 题。</strong>
        {repeat && reviewed > 0 && <small>同一模型配置和规则按最近受理且有结论的记录计分，旧记录保留。</small>}
        {executionList(targets)}
        <div className="sw-eval-actions">
          <Button size="sm" onClick={() => submit({ action: 'review', modelId, targets, onlyMissing: repeat && reviewed ? undefined : true }, model.label + ' · ' + summary)}>确认启动复核</Button>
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
