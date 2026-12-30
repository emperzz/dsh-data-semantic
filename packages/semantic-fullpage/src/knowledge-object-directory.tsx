import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  CALCULATION_TYPES, collectMetricFieldReferences, collectMetricReferences, metricFunction, METRIC_TYPES,
  type CalculationType, type MetricDefinition, type MetricFormula,
} from '../../semantic-core/src/metrics/metric.ts';
import { semanticTypes } from '../../semantic-plugin/src/field-metadata.ts';
import { reviewStatus, useWorkbenchQuery } from '../../semantic-plugin/src/proposal-reviews.tsx';
import { AskAssistant } from './ask-assistant.tsx';
import {
  knowledgeObjectsPath, type ChangeSelection, type KnowledgeObjectDetail, type KnowledgeObjectKind, type KnowledgeObjectSummary,
} from '../../semantic-plugin/src/review-api.ts';
import { WorkbenchEmpty } from '../../semantic-plugin/src/workbench-empty.tsx';
import { assetEditStatus } from './asset-edit-history.tsx';
import {
  array, calculationPreview, cardStatuses, KnowledgeMarkdown, newKnowledgeObject, object, objectLabels, objectName, objectTitles,
  type Reference, type Values,
} from './knowledge-object-fields.tsx';
import { KnowledgeObjectForm } from './knowledge-object-form.tsx';
import { ObjectUsage } from './knowledge-object-usage.tsx';
import { MetricStructureView } from './metric-structure.tsx';
import { MaintenanceActions } from './document-maintenance.tsx';
import type { MaintenanceRecord } from 'dsh-semantic-core';

const defaultChoice = { field: 'semantic_type', domain: 'status', metric: 'type' };
const filterLabels = { field: '语义类型', domain: '状态', metric: '指标类型' };
const classifications: Record<KnowledgeObjectKind, Record<string, string>> = {
  field: semanticTypes, domain: cardStatuses, metric: METRIC_TYPES,
};
const columns = {
  field: ['字段名', '语义类型', '别名', '使用', '描述'],
  domain: ['标题', '状态', '业务域', '标签', '摘要'],
  metric: ['指标名', '类型', '计算口径', '直接依赖', '描述'],
};
const url = (kind: KnowledgeObjectKind) => `${knowledgeObjectsPath}?kind=${kind}`;
const itemId = (document: Values) => String(document.id);
const strings = (values: unknown) => array(values).filter((item): item is string => typeof item === 'string');
const listText = (values: unknown) => strings(values).join('、') || '—';
const asLabel = (value: unknown) => typeof value === 'string' && value ? value : '—';
const textIncludes = (value: unknown, needle: string) => typeof value === 'string' && value.toLocaleLowerCase().includes(needle);
const displayClass = (kind: KnowledgeObjectKind, document: Values) => {
  const value = asLabel(document[defaultChoice[kind]]);
  return classifications[kind][value] ?? value;
};

function formulaLabel(formula: MetricFormula, names: Map<string, string>): string {
  if (formula.kind === 'metric') return names.get(formula.metric_id) ?? formula.metric_id;
  if (formula.kind === 'number') return formula.value;
  return `(${formulaLabel(formula.left, names)} ${formula.operator} ${formulaLabel(formula.right, names)})`;
}

function metricSummary(document: Values, names: Map<string, string>, fields?: Reference[]) {
  const metric = document as unknown as MetricDefinition;
  const dependencies = [...new Set(collectMetricReferences(metric).map(({ metricId }) => metricId))];
  if (metric.type === 'atomic') {
    const { type, expression } = metric.calculation;
    const definition = type === 'row' ? calculationPreview(object(document.calculation), type, fields)
      : metricFunction(type, expression.function_id)?.label ?? expression.function_id;
    return { definition, dependencies };
  }
  if (metric.type === 'composite') return { definition: formulaLabel(metric.formula, names), dependencies };
  return { definition: metric.where ? '父指标及筛选条件' : '父指标聚合', dependencies };
}

function referencedBy(kind: KnowledgeObjectKind, id: string, catalog: readonly KnowledgeObjectSummary[]) {
  return catalog.filter(({ document }) => kind === 'domain' ? strings(document.related_cards).includes(id)
    : kind === 'metric' && collectMetricReferences(document as unknown as MetricDefinition).some(({ metricId }) => metricId === id));
}

function RowCells({ kind, document, names, fields, usageCount }: {
  kind: KnowledgeObjectKind; document: Values; names: Map<string, string>; fields?: Reference[]; usageCount?: number;
}) {
  if (kind === 'domain') return <>
    <td><span className="sw-status" data-status={String(document.status)}>{displayClass(kind, document)}</span></td>
    <td>{asLabel(document.domain)}</td><td>{listText(document.tags)}</td><td>{asLabel(document.summary)}</td>
  </>;
  if (kind === 'metric') {
    const { definition, dependencies } = metricSummary(document, names, fields);
    return <>
      <td><span className="sw-asset-kind">{displayClass(kind, document)}</span></td>
      <td>{definition}</td><td>{listText(dependencies.map((id) => names.get(id) ?? id))}</td><td>{asLabel(document.description)}</td>
    </>;
  }
  return <>
    <td><span className="sw-asset-kind">{displayClass(kind, document)}</span></td>
    <td>{listText(document.aliases)}</td><td>{usageCount ?? '—'}</td><td>{asLabel(document.description)}</td>
  </>;
}

export function KnowledgeObjectDirectory({
  kind, active, selected, onSelect, revision, onOpenChange, onOpenConversation, onOpenAsset,
}: {
  kind: KnowledgeObjectKind; active: boolean; selected: string; onSelect: (id: string) => void; revision: number;
  onOpenChange: (selection: ChangeSelection, kind: KnowledgeObjectKind) => void;
  onOpenConversation: () => void; onOpenAsset: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [classification, setClassification] = useState('');
  const [domain, setDomain] = useState('');
  const [tag, setTag] = useState('');
  const [localRevision, update] = useState(0);
  const [showInspector, setShowInspector] = useState(Boolean(selected));
  const [editor, setEditor] = useState<KnowledgeObjectDetail | 'new'>();
  const [viewingRelated, setViewingRelated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const listBase = useRef<HTMLDivElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const inspectorTitle = useRef<HTMLHeadingElement>(null);
  const previouslyActive = useRef(active);
  const label = objectLabels[kind];
  const title = objectTitles[kind];
  const readRevision = revision + localRevision;
  const list = useWorkbenchQuery<KnowledgeObjectSummary[]>(url(kind), readRevision, undefined, true);
  const detail = useWorkbenchQuery<KnowledgeObjectDetail>(selected ? url(kind) : '', readRevision, selected);
  const available = list.data ?? [];
  const needsFields = kind === 'metric' && (!!editor || available.some(({ document }) => object(document.calculation).type === 'row'));
  const fieldList = useWorkbenchQuery<KnowledgeObjectSummary[]>(needsFields ? url('field') : '', readRevision);
  const fields = fieldList.data?.map(({ document }) => ({ id: itemId(document), name: objectName('field', document), document }));
  const names = new Map(available.map(({ document }) => [itemId(document), objectName(kind, document)]));
  const needle = query.trim().toLocaleLowerCase();
  const visible = available.filter(({ document }) =>
    (!classification || document[defaultChoice[kind]] === classification) &&
    (!domain || document.domain === domain) && (!tag || strings(document.tags).includes(tag)) &&
    (!needle || [document.id, document.name, document.title, document.description, document.summary, document.body,
      ...strings(document.aliases)].some((value) => textIncludes(value, needle))));
  const matches = available.find(({ document }) => itemId(document) === selected);
  const showDetail = Boolean(selected && (viewingRelated || matches || !list.data));
  const current = detail.data?.document.id === selected ? detail.data : undefined;
  const refresh = () => update((value) => value + 1);
  useEffect(() => {
    if (active && !previouslyActive.current) update((value) => value + 1);
    previouslyActive.current = active;
  }, [active]);

  function pick(id: string) {
    setMessage('');
    onSelect(id);
    setShowInspector(true);
    requestAnimationFrame(() => {
      if (backButton.current?.getClientRects().length) backButton.current.focus();
    });
  }

  function closeInspector() {
    setShowInspector(false);
    requestAnimationFrame(() => {
      (listBase.current?.querySelector<HTMLElement>('button[aria-pressed="true"]') ??
        listBase.current?.querySelector<HTMLElement>('input[type="search"]'))?.focus();
    });
  }

  function closeEditor() {
    setEditor(undefined);
    setViewingRelated(false);
    requestAnimationFrame(() => {
      if (editor === 'new') listBase.current?.querySelector<HTMLElement>('input[type="search"]')?.focus();
      else inspectorTitle.current?.focus();
    });
  }

  function openRelated(id: string) {
    setViewingRelated(true);
    pick(id);
  }

  function returnToDraft() {
    setViewingRelated(false);
    if (editor && editor !== 'new') onSelect(itemId(editor.document));
    requestAnimationFrame(() => listBase.current?.parentElement?.querySelector<HTMLElement>('.sw-edit-header h2')?.focus());
  }

  const change = (selection: ChangeSelection) => onOpenChange(selection, kind);
  const editing = !!editor && !viewingRelated;
  return <section className="sw-page sw-catalog sw-knowledge-directory" aria-label={`${label}目录`} data-editing={editing || undefined}>
    {viewingRelated && <div className="sw-actions">
      <Button type="button" size="sm" variant="outline" onClick={returnToDraft}>返回指标草稿</Button>
    </div>}
    <div className="sw-catalog-layout" data-populated={!!available.length || undefined} data-inspector={showInspector && showDetail || undefined}>
      <div className="sw-catalog-list" ref={listBase} hidden={editing}>
        <header className="sw-page-title">
          <h2>{title}</h2>
          <div className="sw-actions">
            <Button type="button" variant="outline" size="sm" disabled={list.refreshing} onClick={refresh}>刷新</Button>
            {kind !== 'metric' && <Button type="button" variant="outline" size="sm" onClick={onOpenConversation}>发起{label}提案</Button>}
            {!viewingRelated && <Button type="button" variant="primary" size="sm"
              onClick={() => { setMessage(''); setEditor('new'); }}>新建{label}</Button>}
          </div>
        </header>
        <div className="sw-catalog-filters">
          <label className="sw-field">搜索{label}
            <input type="search" placeholder="名称、别名、ID 或说明" value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
          <label className="sw-field">{filterLabels[kind]}
            <select value={classification} onChange={(event) => setClassification(event.target.value)}>
              <option value="">全部</option>
              {Object.entries(classifications[kind]).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
            </select>
          </label>
          {kind === 'domain' && <>
            <ClassificationFilter label="业务域" current={domain} onChange={setDomain}
              values={available.flatMap(({ document }) => typeof document.domain === 'string' ? [document.domain] : [])} />
            <ClassificationFilter label="标签" current={tag} onChange={setTag}
              values={available.flatMap(({ document }) => strings(document.tags))} />
          </>}
          {!!(query || classification || domain || tag) && <Button type="button" variant="ghost" size="sm"
            onClick={() => { setQuery(''); setClassification(''); setDomain(''); setTag(''); }}>清除筛选</Button>}
        </div>
        {list.data && <div className="sw-catalog-count">
          <output aria-label={`${label}计数`}>{visible.length} / {available.length} 项{label}</output>
          {showDetail && <button className="sw-inspector-toggle sw-change-link" type="button"
            onClick={() => pick(selected)}>查看选中{label}</button>}
        </div>}
        {list.error && <WorkbenchEmpty title={`无法读取${label}目录。`} description={list.error} error action="重试读取目录" onAction={refresh} />}
        {!list.data && !list.error && <p role="status">正在读取{label}目录…</p>}
        {list.data && !available.length && <WorkbenchEmpty title={`目录尚无${label}。`} />}
        {available.length > 0 && !visible.length && <WorkbenchEmpty title={`没有匹配的${label}。`} />}
        {visible.length > 0 && <div className="sw-changes-table-wrap sw-asset-table-wrap sw-knowledge-table" tabIndex={0}
          role="region" aria-label={`${label}表格滚动区`}>
          <table aria-label={`${label}列表`}>
            <thead><tr>{columns[kind].map((heading) => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
            <tbody>{visible.toSorted((a, b) => objectName(kind, a.document).localeCompare(objectName(kind, b.document), 'zh-CN')).map(({ document, usage_count }) => {
              const id = itemId(document);
              return <tr key={id} data-selected={selected === id || undefined}>
                <th scope="row"><button type="button" className="sw-change-link" aria-pressed={selected === id}
                  onClick={() => pick(id)}>{objectName(kind, document)}</button></th>
                <RowCells kind={kind} document={document} names={names} fields={fields} usageCount={usage_count} />
              </tr>;
            })}</tbody>
          </table>
        </div>}
      </div>
      {editor && <section className="sw-asset-editor" aria-label={`${label}编辑`} hidden={!editing}>
        <ObjectEditor kind={kind} editor={editor} revision={readRevision} active={active && editing} busy={busy} setBusy={setBusy} onCancel={closeEditor}
          fields={fields} onOpenMetric={openRelated}
          onReload={() => { closeEditor(); refresh(); }} onOpenChange={change} onOpenAsset={onOpenAsset}
          onSaved={(id) => { closeEditor(); pick(id); setMessage(`${label}已保存。`); refresh(); }} />
      </section>}
      {!editing && <section className="sw-sheet sw-review-workbench sw-asset-inspector" aria-label={`${label}详情`} hidden={!available.length && !showDetail}>
          <button ref={backButton} className="sw-inspector-toggle sw-change-link" type="button"
            onClick={closeInspector}>返回{label}列表</button>
          {showDetail ? <>
            {detail.error && <WorkbenchEmpty title={`无法读取${label}详情。`} description={detail.error} error
              action="重试读取详情" onAction={refresh} />}
            {!current && !detail.error && <p role="status">正在读取{label}详情…</p>}
            {current && <ObjectInspector kind={kind} detail={current} updatedAt={matches?.updated_at} titleRef={inspectorTitle} fields={fields}
              names={names} incoming={referencedBy(kind, selected, available).map(({ document }) => itemId(document))} message={message}
              onEdit={viewingRelated ? undefined : () => setEditor(current)} onOpenChange={change} onOpenAsset={onOpenAsset} onPick={pick} onReload={refresh}
              onMaintained={(record) => { onSelect(''); refresh(); change(`document-maintenance:${record.id}`); }} />}
          </> : <WorkbenchEmpty title={`选择一项${label}查看详情。`} />}
        </section>}
    </div>
  </section>;
}

function ClassificationFilter({ label, current, values, onChange }: {
  label: string; current: string; values: string[]; onChange: (value: string) => void;
}) {
  const options = [...new Set(current ? [...values, current] : values)].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  return <label className="sw-field">{label}
    <select value={current} onChange={(event) => onChange(event.target.value)}>
      <option value="">全部</option>
      {options.map((value) => <option value={value} key={value}>{value}</option>)}
    </select>
  </label>;
}

function ObjectEditor({ kind, editor, revision, fields, active, busy, setBusy, onCancel, onReload, onSaved, onOpenChange, onOpenAsset, onOpenMetric }: {
  kind: KnowledgeObjectKind; editor: KnowledgeObjectDetail | 'new'; revision: number;
  fields?: Reference[];
  active: boolean; onOpenMetric: (id: string) => void;
  busy: boolean; setBusy: (value: boolean) => void; onCancel: () => void; onReload: () => void;
  onSaved: (id: string) => void; onOpenChange: (selection: ChangeSelection) => void; onOpenAsset: (id: string) => void;
}) {
  const [loadRevision, retry] = useState(0);
  const draft = useWorkbenchQuery<{ editId: string; documentId: string }>(editor === 'new' ? `${url(kind)}&draft=1` : '', loadRevision);
  const metrics = useWorkbenchQuery<KnowledgeObjectSummary[]>(kind === 'metric' ? url('metric') : '', revision);
  const domains = useWorkbenchQuery<KnowledgeObjectSummary[]>(kind === 'domain' ? url('domain') : '', revision);
  const creating = editor === 'new';
  const editId = creating ? draft.data?.editId : editor.editId;
  const documentId = creating ? draft.data?.documentId : itemId(editor.document);
  if (!editId || !documentId) return <>
    {draft.error
      ? <WorkbenchEmpty title="无法打开新建表单。" description={draft.error} error
          action="重试新建" onAction={() => retry((value) => value + 1)} />
      : <p role="status">正在准备新建表单…</p>}
    <Button type="button" variant="outline" onClick={onCancel}>取消编辑</Button>
  </>;
  const initial = creating ? newKnowledgeObject(kind, documentId) : editor.document;
  function options(data: KnowledgeObjectSummary[] | undefined, type: KnowledgeObjectKind) {
    return data?.filter(({ document }) => document.id !== documentId)
      .map(({ document }) => ({ id: itemId(document), name: objectName(type, document), document }));
  }
  const incoming = referencedBy(kind, documentId, (kind === 'domain' ? domains.data : metrics.data) ?? []);
  return <KnowledgeObjectForm key={editId} kind={kind} editId={editId} initial={initial} creating={creating}
    catalogRevision={revision} active={active} onOpenMetric={onOpenMetric}
    references={{ fields, metrics: options(metrics.data, 'metric'),
      domains: options(domains.data, 'domain'), incoming: options(incoming, kind) }}
    busy={busy} setBusy={setBusy} onCancel={onCancel} onSaved={() => onSaved(documentId)} onReload={onReload} onOpenChange={onOpenChange}
    usage={creating || kind === 'domain' ? undefined : <ObjectUsage title={kind === 'field' ? '字段引用' : '结果列'}
      usage={editor.usage} onOpenAsset={onOpenAsset} />} />;
}

function ObjectInspector({ kind, detail, updatedAt, titleRef, names, fields, incoming, message, onEdit, onOpenChange, onOpenAsset, onPick,
  onMaintained, onReload }: {
  kind: KnowledgeObjectKind; detail: KnowledgeObjectDetail; updatedAt?: string; titleRef: RefObject<HTMLHeadingElement>;
  fields?: Reference[];
  names: Map<string, string>; incoming: string[]; message: string; onEdit?: () => void; onOpenChange: (selection: ChangeSelection) => void;
  onOpenAsset: (id: string) => void; onPick: (id: string) => void;
  onMaintained: (record: MaintenanceRecord) => void;
  onReload: () => void;
}) {
  const history = useRef<HTMLHeadingElement>(null);
  const document = detail.document;
  const label = objectLabels[kind];
  const blocking = detail.history.find(({ kind, status }) => kind === 'knowledge-edit' && status === 'applying');
  const classification = displayClass(kind, document);
  const description = kind === 'domain' ? document.summary : document.description;
  const metadata = [
    [filterLabels[kind], classification], ['别名', listText(document.aliases)],
    ...(kind === 'domain' ? [['业务域', asLabel(document.domain)], ['标签', listText(document.tags)]] : []),
  ];
  return <>
    <header className="sw-record-title">
      <div><h3 ref={titleRef} tabIndex={-1}>{objectName(kind, document)}</h3><code>{itemId(document)}</code></div>
    </header>
    {typeof description === 'string' && <p className="sw-description">{description}</p>}
    <dl className="sw-metadata">
      {metadata.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}
      {updatedAt && <div><dt>更新时间</dt><dd><time dateTime={updatedAt}>{new Date(updatedAt).toLocaleString()}</time></dd></div>}
    </dl>
    <div className="sw-actions">
      {onEdit && <Button type="button" variant="primary" size="sm" disabled={Boolean(blocking)} onClick={onEdit}>编辑{label}</Button>}
      <AskAssistant kind={kind} id={itemId(document)} onReload={onReload} />
      <Button type="button" variant="outline" size="sm" onClick={() => history.current?.focus()}>查看{label}历史</Button>
      <MaintenanceActions key={itemId(document)} kind={kind} item={document} label={label}
        onSettled={onMaintained} onOpenChange={onOpenChange} />
    </div>
    {message && <p role="status">{message}</p>}
    {blocking && <p role="status">有待结算的人工编辑。请在历史中打开变更继续保存。</p>}
    {kind === 'field' && <>
      {array(document.enum_values).length > 0 && <section aria-label="枚举取值">
        <h4>枚举取值</h4>
        <dl className="sw-metadata">{array(document.enum_values).map((value, index) =>
          <div key={index}><dt><code>{asLabel(object(value).value)}</code></dt><dd>{asLabel(object(value).label)}</dd></div>)}</dl>
      </section>}
      <ObjectUsage title="资产用法" usage={detail.usage} onOpenAsset={onOpenAsset} />
    </>}
    {kind === 'domain' && <>
      <section aria-label="领域正文">
        <h4>正文</h4>
        <KnowledgeMarkdown value={document.body} />
      </section>
      <ObjectLinks title="关联卡片" ids={strings(document.related_cards)} names={names} onPick={onPick} />
      <ObjectLinks title="被其他卡片引用" ids={incoming} names={names} onPick={onPick} />
    </>}
    {kind === 'metric' && <>
      <MetricDetails document={document} names={names} fields={fields} />
      <ObjectUsage title="结果列" usage={detail.usage} onOpenAsset={onOpenAsset} />
      {detail.metricStructure && <MetricStructureView id={itemId(document)} structure={detail.metricStructure} onPick={onPick} />}
      {!detail.metricStructure && <ObjectLinks title="被其他指标引用" ids={incoming} names={names} onPick={onPick} />}
    </>}
    <section className="sw-history" aria-label={`${label}历史`}>
      <h4 ref={history} tabIndex={-1}>{label}历史</h4>
      {!detail.history.length && <p>暂无变更记录。</p>}
      {detail.history.toSorted((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id)).map((record) => {
        const edited = record.kind === 'knowledge-edit' || (record.kind === 'document-maintenance' && record.origin !== 'agent');
        return <article key={record.id} className="sw-history-entry">
          <strong>{record.kind === 'asset-import' ? '资产依赖包' : record.operation === 'delete' ? edited ? '人工删除' : '删除提案'
            : record.operation === 'create' ? '新建' : '修改'} · <span className="sw-status" data-status={record.status}>
            {edited ? assetEditStatus(record.status) : reviewStatus[record.status]}
          </span></strong>
          <p className="sw-review-subdued">{record.proposer} · <time dateTime={record.created_at}>{new Date(record.created_at).toLocaleString()}</time></p>
          {record.rationale && <p>{record.rationale}</p>}
          <button type="button" className="sw-change-link" onClick={() => onOpenChange(`${record.kind}:${record.id}`)}>
            {record.kind === 'asset-import' ? '查看资产依赖包' : edited ? '查看变更' : '查看提案'}
          </button>
        </article>;
      })}
    </section>
  </>;
}

function ObjectLinks({ title, ids, names, onPick }: {
  title: string; ids: string[]; names: Map<string, string>; onPick: (id: string) => void;
}) {
  return <section aria-label={title}>
    <h4>{title}</h4>
    {!!ids.length ? <ul className="sw-knowledge-references">{ids.map((id) => <li key={id}>
      {names.has(id) ? <button type="button" className="sw-change-link" onClick={() => onPick(id)}>{names.get(id)}</button>
        : <code>{id}</code>}
    </li>)}</ul> : <p>暂无。</p>}
  </section>;
}

function MetricDetails({ document, names, fields }: { document: Values; names: Map<string, string>; fields?: Reference[] }) {
  const { definition } = metricSummary(document, names, fields);
  const fieldIds = [...new Set(collectMetricFieldReferences(document as unknown as MetricDefinition).map(({ fieldId }) => fieldId))];
  const type = object(document.calculation).type as CalculationType | undefined;
  const source = document.type === 'atomic' ? document.calculation : document.type === 'derived' ? document.where : document.formula;
  return <>
    <section aria-label="计算口径">
      <h4>计算口径</h4>
      <p>{type && `${CALCULATION_TYPES[type]} · `}{definition}</p>
      {source !== undefined && <details className="sw-snapshots">
        <summary>查看结构化定义</summary>
        <pre className="sw-review-code" tabIndex={0}>{JSON.stringify(source, null, 2)}</pre>
      </details>}
    </section>
    {!!fieldIds.length && <section aria-label="引用字段"><h4>引用字段</h4>
      <ul className="sw-knowledge-references">{fieldIds.map((id) => <li key={id}><code>{id}</code></li>)}</ul>
    </section>}
  </>;
}
