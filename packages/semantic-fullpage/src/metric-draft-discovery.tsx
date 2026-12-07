import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { useEffect, useRef, useState } from 'react';
import { requestWorkbench } from '../../semantic-plugin/src/proposal-reviews.tsx';
import { metricMatchPath, type MetricMatch } from '../../semantic-plugin/src/review-api.ts';
import { sameValue } from '../../semantic-plugin/src/review-diff.ts';
import { calculationPreview, filterPreview, type Reference } from './knowledge-object-fields.tsx';

type Parent = MetricMatch['parents'][number];
type Scope = NonNullable<Parent['binding']>;

function requestMatch(scope: string, editingId: string | undefined, signal: AbortSignal) {
  return requestWorkbench<MetricMatch>(new URL(metricMatchPath, document.baseURI), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ draft: JSON.parse(scope), editing_id: editingId }), signal,
  });
}

export function useMetricMatch(scope: string | undefined, editingId: string | undefined, key: string) {
  const [state, setState] = useState<{ key: string; match?: MetricMatch; error?: string }>();
  useEffect(() => {
    if (scope === undefined) return;
    const request = new AbortController();
    const timer = window.setTimeout(() => {
      void requestMatch(scope, editingId, request.signal).then(
        (match) => { if (!request.signal.aborted) setState({ key, match }); },
        (error: Error) => { if (!request.signal.aborted) setState({ key, error: error.message }); },
      );
    }, 300);
    return () => { window.clearTimeout(timer); request.abort(); };
  }, [editingId, key, scope]);
  return { ...(scope !== undefined && state?.key === key ? state : undefined),
    replace: (match: MetricMatch) => setState({ key, match }) };
}

export function MetricIdenticalMatches({ matches, disabled, onOpen }: {
  matches: MetricMatch['identical']; disabled: boolean; onOpen: (id: string) => void;
}) {
  if (!matches.length) return null;
  return <section className="sw-metric-match-card sw-metric-identical" aria-label="同口径指标">
    <h4>已存在同口径指标</h4>
    <ul className="sw-metric-relations">{matches.map(({ id, name }) => <li key={id}>
      <button type="button" className="sw-change-link" disabled={disabled} onClick={() => onOpen(id)}>{name}</button><code>{id}</code>
    </li>)}</ul>
  </section>;
}

export function MetricScopePreview({ effective, editingId, fields, metrics, onOpen }: {
  effective: NonNullable<MetricMatch['effective']>; editingId?: string;
  fields?: Reference[]; metrics?: Reference[]; onOpen: (id: string) => void;
}) {
  const name = (id: string) => metrics?.find((metric) => metric.id === id)?.name ?? id;
  const inherited = effective.effective_where.filter(({ metric_id }) => metric_id !== (editingId ?? ''));
  const describe = (where: NonNullable<Scope['where']>) => filterPreview({ ...where }, fields);
  const expression = calculationPreview({ ...effective.effective_calculation }, effective.effective_calculation.type, fields);
  return <section className="sw-metric-scope" aria-label="有效口径">
    <div className="sw-sheet sw-knowledge-preview">
      <strong>有效口径</strong>
      <code>{expression}</code>
      {!!effective.effective_where.length &&
        <code>WHERE {effective.effective_where.map(({ where }) => `(${describe(where)})`).join(' AND ')}</code>}
    </div>
    <section className="sw-sheet sw-metric-match-card" aria-label="继承条件">
      <h4>继承口径</h4>
      <ul className="sw-metric-relations">
        <li><button type="button" className="sw-change-link" onClick={() => onOpen(effective.atomic_metric_id)}>
          {name(effective.atomic_metric_id)}</button><code>{expression}</code></li>
        {inherited.map(({ metric_id, where }) => <li key={metric_id}>
          <button type="button" className="sw-change-link" onClick={() => onOpen(metric_id)}>{name(metric_id)}</button>
          <code>{describe(where)}</code>
        </li>)}
      </ul>
    </section>
  </section>;
}

export function MetricDraftDiscovery({ scope, editingId, active, fields, metrics, match, error: requestError, onRefresh, onBind, onOpen }: {
  scope: string; editingId?: string; active: boolean; fields?: Reference[]; metrics?: Reference[];
  match?: MetricMatch; error?: string; onRefresh: (result: MetricMatch) => void;
  onBind: (scope: Scope) => void; onOpen: (id: string) => void;
}) {
  const [error, setError] = useState<string>();
  const [selected, setSelected] = useState<Parent>();
  const [checking, setChecking] = useState(false);
  const confirmation = useRef<AbortController>();
  const name = (id: string) => metrics?.find((metric) => metric.id === id)?.name ?? id;

  useEffect(() => {
    return () => confirmation.current?.abort();
  }, [active]);

  async function bind(parent: Parent) {
    if (checking || !active) return;
    const request = new AbortController();
    confirmation.current = request;
    setChecking(true);
    setError(undefined);
    try {
      const latest = await requestMatch(scope, editingId, request.signal);
      if (request.signal.aborted) return;
      const verified = latest.parents.find(({ id }) => id === parent.id);
      if (!verified?.binding || !sameValue(parent, verified) || !sameValue(match?.effective, latest.effective)) {
        onRefresh(latest);
        setSelected(undefined);
        setError('来源口径已更新，请核对当前匹配后重新选择。');
        return;
      }
      onBind(verified.binding);
    } catch (reason) {
      if (!request.signal.aborted) setError(reason instanceof Error ? reason.message : '无法确认上级口径。');
    } finally {
      if (confirmation.current === request) {
        confirmation.current = undefined;
        setChecking(false);
      }
    }
  }

  const describe = (where: NonNullable<Scope['where']>) => filterPreview({ ...where }, fields);
  return <section className="sw-metric-discovery" aria-label="指标口径匹配">
    {(error || requestError) && <p role="alert">{error ?? requestError}</p>}
    {!match && !requestError && <p role="status">正在匹配已发布指标…</p>}
    {match?.status === 'unresolved' && <>
      <p role="status">当前草稿口径无法解析。请检查来源和本层条件。</p>
      {!!match.issues.length && <details className="sw-snapshots">
        <summary>查看口径问题</summary>
        <ul>{match.issues.map(({ code, message, path }, index) =>
          <li key={`${path}:${code}:${index}`}><code>{path}</code> {message}</li>)}</ul>
      </details>}
    </>}
    {match?.status === 'ready' && !match.identical.length && !match.parents.length &&
      <p role="status">未找到同口径指标或可证明的上级。</p>}
    {!!match?.parents.length && <section aria-label="可选上级">
      <h4>可选上级</h4>
      <ul className="sw-metric-relations">{match.parents.map((parent) => <li key={parent.id}>
        <button type="button" className="sw-change-link" onClick={() => onOpen(parent.id)}>{parent.name}</button>
        <span className="sw-review-subdued">匹配 {parent.conditions} 项条件</span>
        {parent.binding && <Button type="button" size="sm" variant="outline" disabled={checking}
          onClick={() => setSelected(parent)}>选择上级 {parent.name}</Button>}
      </li>)}</ul>
    </section>}
    {selected?.binding && <section className="sw-sheet sw-metric-match-card" aria-label="确认上级口径">
      <h4>继承「{selected.name}」的条件</h4>
      <ul className="sw-metric-relations">{selected.inherited.map(({ metric_id, where }) => <li key={metric_id}>
        <span>{name(metric_id)}</span><code>{describe(where)}</code>
      </li>)}</ul>
      <p>本层保留 {selected.binding.where ? <code>{describe(selected.binding.where)}</code> : '无条件'}</p>
      <p>当前有效口径一致。绑定后将跟随上级指标的定义变化。</p>
      <div className="sw-actions">
        <Button type="button" size="sm" variant="primary" disabled={checking}
          onClick={() => void bind(selected)}>{checking ? '正在核对…' : '确认绑定'}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={checking} onClick={() => setSelected(undefined)}>取消绑定</Button>
      </div>
    </section>}
    {!!match?.diagnostics.length && <details className="sw-snapshots">
      <summary>目录诊断（{match.diagnostics.length}）</summary>
      <ul>{match.diagnostics.map(({ source, path, message }, index) =>
        <li key={index}>{source} <code>{path}</code> {message}</li>)}</ul>
    </details>}
  </section>;
}
