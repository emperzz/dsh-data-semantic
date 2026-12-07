import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { ChangeRecord } from 'dsh-semantic-core';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { formatCatalogYaml } from '../../semantic-core/src/fs/yaml-format.ts';
import { formatJsonPointer, parseJsonPointer } from '../../semantic-core/src/model-path.ts';
import { requestWorkbench, WorkbenchRequestError } from '../../semantic-plugin/src/proposal-reviews.tsx';
import {
  changesPath, knowledgeObjectValidationPath, knowledgeObjectsPath, type ChangeSelection, type KnowledgeObjectKind,
} from '../../semantic-plugin/src/review-api.ts';
import { sameValue } from '../../semantic-plugin/src/review-diff.ts';
import { MutationError, put, TextField } from './asset-form.tsx';
import { AskAssistant } from './ask-assistant.tsx';
import { KnowledgeObjectFields, objectGroups, objectLabels, objectName, type Reference, type Values } from './knowledge-object-fields.tsx';
import { MetricDraftDiscovery, MetricIdenticalMatches, MetricScopePreview, useMetricMatch } from './metric-draft-discovery.tsx';

export function postObject<Value>(path: string, body: Record<string, unknown>, signal?: AbortSignal) {
  return requestWorkbench<Value>(new URL(path, document.baseURI), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
}

export function KnowledgeObjectForm({
  kind, initial, editId, creating, references, onCancel, onSaved, onReload, onOpenChange, busy, setBusy, usage, onOpenMetric,
  catalogRevision, active,
}: {
  kind: KnowledgeObjectKind; initial: Values; editId: string; creating: boolean;
  references: { domains?: Reference[]; fields?: Reference[]; metrics?: Reference[]; incoming?: Reference[] };
  onCancel: () => void; onSaved: () => void; onReload: () => void; onOpenChange: (selection: ChangeSelection) => void;
  busy: boolean; setBusy: (value: boolean) => void;
  catalogRevision: number; active: boolean; onOpenMetric: (id: string) => void;
  usage?: ReactNode;
}) {
  const [values, setValues] = useState(initial);
  const [note, setNote] = useState('');
  const [error, setError] = useState<Error>();
  const [interrupted, setInterrupted] = useState(false);
  const [tab, selectTab] = useState<'validation' | 'yaml'>('validation');
  const [showFeedback, setShowFeedback] = useState(false);
  const [revision, setRevision] = useState(0);
  const [checked, setChecked] = useState<{ values: Values; revision: number; error?: Error }>();
  const form = useRef<HTMLFormElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const label = objectLabels[kind];
  const documentId = String(initial.id);
  const changed = !sameValue(values, initial);
  const before = creating ? undefined : initial;
  const validating = checked?.values !== values || checked.revision !== revision;
  const validationError = validating ? undefined : checked.error;

  useEffect(() => { title.current?.focus(); }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void postObject(knowledgeObjectValidationPath, { kind, documentId, before, after: values }, controller.signal).then(
        () => { if (!controller.signal.aborted) setChecked({ values, revision }); },
        (error: Error) => { if (!controller.signal.aborted) setChecked({ values, revision, error }); },
      );
    }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [before, documentId, kind, revision, values]);

  function fieldForPath(path: string): HTMLElement | null {
    const segments = parseJsonPointer(path);
    if (!segments) return null;
    for (let length = segments.length; length > 0; length--) {
      const selector = `[data-field-path="${CSS.escape(formatJsonPointer(segments.slice(0, length)))}"]`;
      const input = form.current?.querySelector<HTMLElement>(`:is(input, textarea, select, button)${selector}`);
      const element = input ?? form.current?.querySelector<HTMLElement>(selector);
      if (element) return element;
    }
    return null;
  }

  function locate(target: HTMLElement | null) {
    if (!target) return;
    setShowFeedback(false);
    requestAnimationFrame(() => {
      target.scrollIntoView({ block: target.hasAttribute('data-model-group') ? 'start' : 'center' });
      target.focus({ preventScroll: true });
    });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !changed || interrupted) return;
    setBusy(true);
    setError(undefined);
    try {
      await postObject<ChangeRecord>(knowledgeObjectsPath, { kind, id: editId, documentId, before, after: values, note: note.trim() || undefined });
      onSaved();
    } catch (reason) {
      const error = reason instanceof Error ? reason : new Error(`无法保存${label}。`);
      // A failed response can follow a partial settlement. Keep the original intent available through its record.
      const url = new URL(changesPath, document.baseURI);
      url.searchParams.set('id', editId);
      const record = await requestWorkbench<ChangeRecord>(url).catch(() => undefined);
      if (record?.status === 'applied') { onSaved(); return; }
      if (record?.status === 'applying') setInterrupted(true);
      setError(error);
      selectTab('validation');
      setShowFeedback(true);
      requestAnimationFrame(() => feedback.current?.focus());
    } finally {
      setBusy(false);
    }
  }

  const diagnostic = error ?? validationError;
  const duplicateIds = kind === 'metric' && diagnostic instanceof WorkbenchRequestError ?
    [...new Set(diagnostic.diagnostics.flatMap(({ candidate, code, relatedId }) =>
      candidate && code === 'METRIC_DUPLICATE_DERIVATION' && relatedId && relatedId !== documentId ? [relatedId] : []))] : [];
  const scope = kind === 'metric' && values.type === 'derived'
    ? JSON.stringify({ parent_metric_ids: values.parent_metric_ids, where: values.where }) : undefined;
  const scopeKey = `${catalogRevision}:${revision}:${scope}`;
  const editingId = creating ? undefined : documentId;
  const { match, error: matchError, replace } = useMetricMatch(scope, editingId, scopeKey);
  const scopePreview = match?.effective && <MetricScopePreview effective={match.effective} editingId={editingId}
    fields={references.fields} metrics={references.metrics} onOpen={onOpenMetric} />;
  const discovery = scope !== undefined && <MetricDraftDiscovery key={scopeKey} scope={scope} editingId={editingId}
    match={match} error={matchError} onRefresh={replace}
    active={active && !busy && !interrupted} fields={references.fields} metrics={references.metrics}
    onOpen={onOpenMetric} onBind={({ parent_metric_ids, where }) => {
      setValues((current) => put({ ...current, parent_metric_ids }, 'where', where));
      setError(undefined);
    }} />;
  return <form ref={form} className="sw-form sw-edit-form sw-knowledge-form" onSubmit={(event) => void save(event)}>
    <header className="sw-edit-header">
      <div>
        <h2 ref={title} tabIndex={-1}>{creating ? `新建${label}` : `编辑${label} · ${objectName(kind, initial)}`}</h2>
        <p className="sw-edit-state">{changed ? '有未保存的修改' : creating ? '新建草稿' : '当前版本'}</p>
      </div>
      <div className="sw-actions">
        {!creating && <AskAssistant kind={kind} id={documentId} dirty={changed} disabled={busy} onReload={onReload} />}
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>取消编辑</Button>
        <Button type="submit" variant="primary" disabled={busy || !changed || interrupted}>{busy ? '正在保存…' : `保存${label}`}</Button>
      </div>
    </header>
    <div className="sw-edit-layout" data-feedback={showFeedback || undefined}>
      <button type="button" className="sw-inspector-toggle sw-change-link" aria-expanded={showFeedback}
        onClick={() => setShowFeedback(!showFeedback)}>{showFeedback ? '返回表单' : '查看校验或 YAML'}</button>
      <div className="sw-edit-main">
        <MetricIdenticalMatches matches={match?.identical ?? []} disabled={busy} onOpen={onOpenMetric} />
        <nav className="sw-edit-sections" aria-label="编辑分组">
          {objectGroups[kind].map(({ id, label }) => <button key={id} type="button" className="sw-change-link"
            onClick={() => locate(form.current?.querySelector(`[data-model-group="${id}"]`) ?? null)}>{label}</button>)}
        </nav>
        <fieldset disabled={busy || interrupted} className="sw-form-fields">
          <KnowledgeObjectFields kind={kind} values={values} {...references} scopePreview={scopePreview} discovery={discovery} update={(next) => {
            setValues(next);
            setError(undefined);
          }} />
          <TextField label="保存说明（可选）" path="/note" value={note} onChange={setNote} multiline />
        </fieldset>
        {usage}
      </div>
      <aside className="sw-sheet sw-edit-feedback" aria-label="草稿检查">
        <div className="sw-edit-tabs" role="group" aria-label="草稿侧栏视图">
          <button type="button" aria-pressed={tab === 'validation'} onClick={() => selectTab('validation')}>校验</button>
          <button type="button" aria-pressed={tab === 'yaml'} onClick={() => selectTab('yaml')}>YAML 预览</button>
        </div>
        {tab === 'yaml'
          ? <pre aria-label={`${label}草稿 YAML`} tabIndex={0}>{formatCatalogYaml(values, { aliasDuplicateObjects: false })}</pre>
          : <div ref={feedback} className="sw-validation-feedback" tabIndex={-1}>
            {diagnostic ? <MutationError error={diagnostic} fieldForPath={fieldForPath} onLocate={(path) => locate(fieldForPath(path))} />
              : <p className="sw-check-result" data-valid={!validating || undefined} role="status">
                {validating ? '等待校验…' : '结构和目录校验通过。'}
              </p>}
            <div className="sw-actions">
              {duplicateIds.map((id) => <Button key={id} type="button" variant="outline" size="sm" disabled={busy}
                onClick={() => onOpenMetric(id)}>打开同口径指标 {references.metrics?.find((metric) => metric.id === id)?.name ?? id}</Button>)}
              {interrupted
                ? <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(`knowledge-edit:${editId}`)}>查看待结算变更</Button>
                : <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => {
                    setError(undefined);
                    setRevision((value) => value + 1);
                  }}>重新校验</Button>}
              {!creating && error instanceof WorkbenchRequestError &&
                error.diagnostics.some(({ code }) => code?.includes('BASE_CONFLICT')) &&
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onReload}>放弃草稿并读取最新版本</Button>}
            </div>
          </div>}
      </aside>
    </div>
  </form>;
}
