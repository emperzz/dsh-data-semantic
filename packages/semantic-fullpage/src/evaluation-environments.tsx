import { useEffect, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { birdControlPath, birdNonce, environmentsPath, type EvaluationEntry, type EvaluationEnvironment } from '../../semantic-plugin/src/evaluation-api.ts';
import { datasetsPath, type DatasetStatus } from '../../semantic-plugin/src/evaluation-api.ts';
import { EvaluationError, evaluationRequest, pollWhileVisible } from './evaluation-controls.tsx';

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

export function EvaluationEnvironments({ active }: { active: boolean }) {
  const [list, setList] = useState<EvaluationEnvironment[]>();
  const [readError, setReadError] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState<'enter' | 'stop'>();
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
    setPending('enter');
    try {
      const { port, ticket } = await evaluationRequest<EvaluationEntry>({}, undefined, { action: 'enter', id }, environmentsPath);
      if (!Number.isInteger(port) || port < 1 || port > 65535 || !birdNonce.test(ticket)) {
        throw new EvaluationError(400, '评测入口无效，请刷新后重试。');
      }
      if (tab.closed) throw new EvaluationError(400, '新标签页已关闭。请重新进入。');
      tab.location.replace('http://127.0.0.1:' + port + birdControlPath + '?ticket=' + ticket);
    } catch (cause) {
      tab.close();
      setError(message(cause));
    } finally { setPending(undefined); }
  }

  async function stop({ id, revision, label }: EvaluationEnvironment) {
    if (!window.confirm('停止 ' + label + '？所有评测标签页将断开，已保存的知识、会话和批次会保留。')) return;
    setError('');
    setPending('stop');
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
      const state = pending === 'stop' ? 'stopping' : pending && item.state !== 'running' ? 'starting' : item.state;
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
            {running && <Button type="button" size="sm" variant="outline" disabled={!!pending}
              onClick={() => void stop(item)}>停止</Button>}
            <Button type="button" size="sm" variant="primary" disabled={!!pending || state === 'starting' || state === 'stopping'}
              onClick={event => void enter(item, event.currentTarget)}>
              {pending === 'enter' ? '正在进入…' : running ? '再次进入' : state === 'failed' ? '重试进入' : '进入'}
            </Button>
          </div>
        </header>
        <small>{running ? '关闭标签页后作业会继续运行。停止前请先暂停答题。' : '在新标签页维护知识、运行评测并查看结果。重开时保留会话和批次。'}</small>
        {item.message && !error && <p className="sw-error" role="alert">{item.message}</p>}
      </article>;
    })}
    {resources.filter(item => item.id !== 'bird-dev').map(item =>
      <article className="sw-index sw-eval-environment" key={item.id} aria-label={item.label}>
        <DatasetDetails item={item} onChange={refreshList} />
        <small>仅提供数据下载</small>
      </article>)}
    {(readError || error) && <p className="sw-error" role="alert">{readError || error}</p>}
  </section>;
}
