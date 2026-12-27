import { useEffect, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { evaluationControlPath, evaluationNonce, environmentsPath, type EvaluationEntry, type EvaluationEnvironment } from '../../semantic-plugin/src/evaluation-api.ts';
import { datasetsPath, type DatasetStatus } from '../../semantic-plugin/src/evaluation-api.ts';
import { EvaluationError, evaluationRequest, pollWhileVisible } from './evaluation-controls.tsx';
import type { ResetScope, ResetSummary } from '../../semantic-plugin/src/evaluation-api.ts';
import { strategies, strategyIds } from '../../semantic-eval/src/strategies.ts';

const states = { stopped: '已停止', starting: '启动中', running: '运行中', stopping: '停止中', failed: '无法确认' };
const message = (error: unknown) => error instanceof EvaluationError ? error.message : '无法连接评测环境，请刷新后重试。';
const phases = { missing: '未下载', downloading: '下载中', checking: '正在校验', extracting: '解压并检查内容', ready: '已就绪', failed: '未就绪' };
const transferring = ({ state }: DatasetStatus) => ['downloading', 'checking', 'extracting'].includes(state);
const size = (bytes: number) => bytes >= 1e9 ? Number((bytes / 1e9).toFixed(2)) + ' GB' : Number((bytes / 1e6).toFixed(2)) + ' MB';

function DatasetDetails({ item, onChange }: { item: DatasetStatus; onChange: () => void }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const active = transferring(item);
  async function download() {
    setSending(true);
    setError('');
    try {
      await evaluationRequest({}, undefined, { action: 'download', id: item.id }, datasetsPath);
      onChange();
    } catch (cause) { setError(message(cause)); }
    finally { setSending(false); }
  }
  return <div className="sw-eval-dataset">
    <header className="sw-eval-action-bar">
      <div className="sw-eval-actions">
        <h3>{item.label}</h3>
        <span role="status" data-state={item.state}>{phases[item.state]}</span>
      </div>
      {!active && item.state !== 'ready' &&
        <Button type="button" size="sm" variant="outline" disabled={sending} onClick={() => void download()}>
          {sending ? '正在提交…' : item.state === 'failed' ? '重试下载' : '下载'} · {size(item.bytes)}
        </Button>}
    </header>
    <p>{item.summary}</p>
    <small><a href={item.source} target="_blank" rel="noreferrer">来源 · {item.version}</a> · {item.license}
      {item.state !== 'ready' && <> · 预留 {size(item.space)}</>}</small>
    {active && <>
      <progress aria-label={item.label + ' 下载进度'} max={item.bytes} value={item.received ?? 0} />
      <small>{item.file} {size(item.received ?? 0)} / {size(item.bytes)} · 请保持正式宿主运行</small>
    </>}
    {(error || item.message) && <p role="alert" className="sw-error">{error || [item.file, item.message].filter(Boolean).join(' · ')}</p>}
  </div>;
}

function resetLabel(scope: ResetScope) {
  if (scope === 'knowledge') return '知识与维护会话';
  if (scope === 'results') return '全部策略结果';
  return '策略 ' + scope + ' · ' + strategies[scope].name;
}

function ResetPanel({ item, busy, setBusy, close }: {
  item: EvaluationEnvironment; busy: boolean; setBusy: (busy: boolean) => void; close: () => void;
}) {
  const [summary, show] = useState<ResetSummary>();
  const [error, report] = useState('');
  const [choice, choose] = useState('');
  const [strategy, select] = useState('');
  const scope = choice === 'single' ? strategy : choice;
  const preview = summary?.state === 'preview';
  async function request(action: 'reset-preview' | 'reset-confirm' | 'reset-last') {
    report('');
    setBusy(true);
    const body = { id: item.id, action, ...(action !== 'reset-last' && { scope }),
      ...(action === 'reset-confirm' && { operation: summary?.operation }) };
    show(undefined);
    try {
      const result = await evaluationRequest<ResetSummary | null>({}, undefined, body, environmentsPath);
      if (result) show(result);
      else report('尚无初始化记录。');
    } catch (cause) {
      report(message(cause) + (action === 'reset-confirm' ? ' 请先查看上次记录，核对操作编号 ' + summary?.operation : ''));
    } finally { setBusy(false); }
  }
  return <section className="sw-eval-reset" aria-label={item.label + ' 初始化'}>
    <h3>初始化 · {item.label}</h3>
    <div className="sw-eval-actions">
      <select aria-label="初始化范围" disabled={busy} value={choice}
        onChange={event => { choose(event.target.value); select(''); show(undefined); report(''); }}>
        <option value="">选择初始化范围</option>
        <option value="knowledge">知识与维护会话</option>
        <option value="results">全部策略结果</option>
        <option value="single">单个策略结果</option>
      </select>
      {choice === 'single' && <select aria-label="初始化策略" disabled={busy} value={strategy}
        onChange={event => { select(event.target.value); show(undefined); report(''); }}>
        <option value="">选择策略</option>
        {strategyIds.map(id => <option key={id} value={id}>{resetLabel(id)}</option>)}
      </select>}
      <Button type="button" size="sm" variant="outline" disabled={busy || !scope}
        onClick={() => void request('reset-preview')}>预览影响</Button>
    </div>
    {busy && <p role="status">正在处理，请稍候…</p>}
    {summary && <>
      <strong>{preview ? '影响预览' : summary.state === 'completed' ? '初始化完成' : '初始化已回滚'} · {resetLabel(summary.scope)}</strong>
      {summary.scope === 'knowledge' ? <>
        <p>知识 {summary.documents} 条 · 提案批次 {summary.proposals} 个 · 变更 {summary.changes} 条 · 维护会话 {summary.sessions} 个</p>
        <small>清空知识、提案、变更与维护会话，保留所有评测结果和答题回放。</small>
        {summary.pausedC && <p>暂停的 C 将保留旧预测，继续时可能使用新知识。整批重跑请另行初始化 C 并重新预检。</p>}
      </> : <>
        <p>所有模型、所有轮次和固定批次中涉及 {summary.batches} 批 · {strategyIds.filter(id => summary.scope === 'results' || id === summary.scope)
          .map(id => id + ' 执行 ' + summary.executions[id] + ' 次').join(' · ')} · 重评 {summary.regrades} 次 · 答题回放 {summary.sessions} 个</p>
        <small>清空所选执行、预测、评分、重评及回放。保留轮次、题单、知识、维护会话和未选策略。重新答题须另行确认。</small>
      </>}
      {summary.empty ? <p>没有需要初始化的内容。</p> : <>
        <small>保留数据集、配置与授权历史。旧数据保存在本机私有备份中，仍占用磁盘空间。</small>
        <small>操作编号 · {summary.operation}</small>
      </>}
    </>}
    {error && <p role="alert" className="sw-error">{error}</p>}
    <div className="sw-eval-actions">
      {preview && !summary.empty && <Button type="button" variant="outline" size="sm" disabled={busy}
        onClick={() => void request('reset-confirm')}>确认初始化</Button>}
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={close}>{preview ? '取消' : '关闭'}</Button>
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void request('reset-last')}>查看上次记录</Button>
    </div>
  </section>;
}

export function EvaluationEnvironments({ active }: { active: boolean }) {
  const [list, setList] = useState<EvaluationEnvironment[]>();
  const [readError, setReadError] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState<{ id: string; action: 'enter' | 'stop' | 'reset' }>();
  const [reset, setReset] = useState('');
  const [refresh, reload] = useState(0);
  const [resources, setResources] = useState<DatasetStatus[]>([]);
  const [resourceError, setResourceError] = useState('');
  const refreshList = () => reload(value => value + 1);

  useEffect(() => {
    if (!active) return;
    return pollWhileVisible(async signal => {
      try {
        const result = await evaluationRequest<DatasetStatus[]>({}, signal, undefined, datasetsPath);
        if (!signal.aborted) { setResources(result); setResourceError(''); }
        return result.some(transferring) ? 1000 : 5000;
      } catch (cause) {
        if (!signal.aborted) { setResources([]); setResourceError(message(cause)); }
      }
    });
  }, [active, refresh]);

  useEffect(() => {
    if (!active || pending) return;
    return pollWhileVisible(async signal => {
      try {
        const result = await evaluationRequest<EvaluationEnvironment[]>({}, signal, undefined, environmentsPath);
        if (!signal.aborted) { setList(result); setReadError(''); }
        return result.some(item => item.state === 'starting' || item.state === 'stopping') ? 1000 : 5000;
      } catch (cause) {
        if (!signal.aborted) { setList(undefined); setReadError(message(cause)); }
      }
    });
  }, [active, pending, refresh]);

  async function enter({ id, label }: EvaluationEnvironment, trigger: HTMLElement) {
    // Reserve the tab during user activation, before the host finishes starting.
    const tab = window.open('about:blank', '_blank');
    if (!tab) { setError('浏览器拦截了新标签页。请允许弹出窗口后重新进入。'); return; }
    tab.opener = null;
    tab.document.title = label + ' 评测';
    const theme = getComputedStyle(trigger);
    Object.assign(tab.document.body.style, {
      display: 'grid', placeItems: 'center', margin: '0', minHeight: '100vh', fontFamily: theme.fontFamily,
      color: theme.getPropertyValue('--sw-text'), background: theme.getPropertyValue('--sw-bg'),
    });
    tab.document.body.setAttribute('role', 'status');
    tab.document.body.textContent = '正在连接 ' + label + ' 评测环境…';
    setError('');
    setPending({ id, action: 'enter' });
    try {
      const { port, ticket } = await evaluationRequest<EvaluationEntry>({}, undefined, { action: 'enter', id }, environmentsPath);
      if (!Number.isInteger(port) || port < 1 || port > 65535 || !evaluationNonce.test(ticket)) {
        throw new EvaluationError(400, '评测入口无效，请刷新后重试。');
      }
      if (tab.closed) throw new EvaluationError(400, '新标签页已关闭。请重新进入。');
      tab.location.replace('http://127.0.0.1:' + port + evaluationControlPath + '?ticket=' + ticket);
    } catch (cause) {
      tab.close();
      setError(message(cause));
    } finally { setPending(undefined); }
  }

  async function stop({ id, revision, label }: EvaluationEnvironment) {
    if (!window.confirm('停止 ' + label + '？所有评测标签页将断开，已保存的知识、会话和批次会保留。')) return;
    setError('');
    setPending({ id, action: 'stop' });
    try {
      await evaluationRequest({}, undefined, { action: 'stop', id, revision }, environmentsPath);
    } catch (cause) { setError(message(cause)); }
    finally { setPending(undefined); }
  }

  return <section className="sw-page sw-evaluation" aria-label="评测环境">
    <header className="sw-page-title">
      <h2>评测环境</h2>
      <Button type="button" variant="outline" size="sm" disabled={!!pending}
        onClick={() => { setError(''); setReadError(''); reload(value => value + 1); }}>{readError ? '重试' : '刷新'}</Button>
    </header>
    {resourceError && <p role="alert" className="sw-error">{resourceError}</p>}
    {!list && !readError && <p role="status">正在读取评测环境…</p>}
    {list?.map(item => {
      const action = pending?.id === item.id && pending.action;
      const state = action === 'stop' ? 'stopping' : action === 'enter' && item.state !== 'running' ? 'starting' : item.state;
      const running = state === 'running';
      const resource = resources.find(entry => entry.id === item.id);
      return <article className="sw-index sw-eval-environment" key={item.id} aria-label={item.label}>
        {resource ? <DatasetDetails item={resource} onChange={refreshList} /> : <h3>{item.label}</h3>}
        <header className="sw-eval-action-bar sw-eval-launch">
          <div className="sw-eval-actions">
            <strong>独立工作台</strong>
            <span role="status" data-state={state}>{states[state]}</span>
          </div>
          <div className="sw-eval-actions">
            {state === 'stopped' && reset !== item.id && <Button type="button" size="sm" variant="outline"
              disabled={!!pending} onClick={() => { setError(''); setReset(item.id); }}>初始化</Button>}
            {running && <Button type="button" size="sm" variant="outline" disabled={!!pending}
              onClick={() => void stop(item)}>停止</Button>}
            <Button type="button" size="sm" variant="primary" disabled={!!pending || state === 'starting' || state === 'stopping'}
              onClick={event => { setReset(''); void enter(item, event.currentTarget); }}>
              {action === 'enter' ? '正在进入…' : running ? '再次进入' : state === 'failed' ? '重试进入' : '进入'}
            </Button>
          </div>
        </header>
        <small>{running ? '关闭标签页后作业会继续运行。初始化前请先暂停答题并停止环境。' : '在新标签页维护知识、运行评测并查看结果。重开时保留会话和批次。'}</small>
        {state === 'stopped' && reset === item.id && <ResetPanel item={item} busy={!!pending} close={() => setReset('')}
          setBusy={busy => setPending(busy ? { id: item.id, action: 'reset' } : undefined)} />}
        {item.message && !error && <p className="sw-error" role="alert">{item.message}</p>}
      </article>;
    })}
    {(readError || error) && <p className="sw-error" role="alert">{readError || error}</p>}
  </section>;
}
