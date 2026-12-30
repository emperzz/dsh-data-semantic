import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { useEffect, useRef, useState } from 'react';
import { resolveAssetPath } from '../../semantic-plugin/src/asset-metadata.ts';
import { ProposalDocument, reviewStatus, useWorkbenchQuery } from '../../semantic-plugin/src/proposal-reviews.tsx';
import {
  assetEditsPath, assetsPath, changesPath, isApplyingAssetEdit, type AssetEditorDetail, type AssetHistoryEntry, type AssetSummary, type ChangeSelection,
} from '../../semantic-plugin/src/review-api.ts';
import { WorkbenchEmpty } from '../../semantic-plugin/src/workbench-empty.tsx';
import { AssetForm, initialAssetDraft, MutationError } from './asset-form.tsx';
import { AskAssistant } from './ask-assistant.tsx';
import { assetEditStatus, AssetEditSnapshots, resumeAssetEdit } from './asset-edit-history.tsx';
import { AssetImportStatus } from './asset-import-review.tsx';
import { MaintenanceActions } from './document-maintenance.tsx';
import { AssetLineage, LineageStatus } from './lineage-attachment.tsx';
import type { AssetEditRecord, MaintenanceRecord } from 'dsh-semantic-core';

type Values = Record<string, unknown>;
const kindLabel: Record<string, string> = { table: '表', view: '视图' };
const assetStatus: Record<string, string> = { active: '有效', draft: '草稿', deprecated: '已废弃' };
const historyLabels = {
  asset: '创建提案', 'asset-update': '更新提案', 'asset-edit': '人工编辑', 'asset-import': '资产依赖包', 'document-maintenance': '资产改名',
  'lineage-attachment': '血缘挂载',
};

function UpdatedAt({ value }: { value?: string }) {
  return value ? <time dateTime={value}>{new Date(value).toLocaleString()}</time> : <>未知</>;
}

export function AssetDirectory({ selected, onSelect, revision, onOpenReview, onOpenConversation, inspectorRequest }: {
  selected: string;
  onSelect: (id: string) => void;
  revision: number;
  onOpenReview: (selection: ChangeSelection) => void;
  onOpenConversation: () => void;
  inspectorRequest: number;
}) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  const [editing, setEditing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createdId, setCreatedId] = useState('');
  const [showInspector, setShowInspector] = useState(inspectorRequest > 0);
  const [listRevision, setListRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const catalogList = useRef<HTMLDivElement>(null);
  const inspectorBack = useRef<HTMLButtonElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const assets = useWorkbenchQuery<AssetSummary[]>(assetsPath, revision + listRevision, undefined, true);
  const needle = query.trim().toLowerCase();
  const entries = assets.data?.filter((asset) => (!kind || asset.kind === kind) &&
    (!status || (asset.status ?? 'unknown') === status) &&
    [asset.id, asset.table_name, asset.display_name, asset.description].some((value) => value?.toLowerCase().includes(needle)));
  const summary = assets.data?.find(({ id }) => id === selected);
  const showDetail = !!selected && (summary || !assets.data);
  const justCreated = Boolean(createdId && selected === createdId);
  const refresh = () => setListRevision((value) => value + 1);
  const clear = () => { setQuery(''); setKind(''); setStatus(''); };

  function openInspector() {
    setShowInspector(true);
    requestAnimationFrame(() => {
      const back = inspectorBack.current;
      if (back?.getClientRects().length) back.focus();
    });
  }

  function closeInspector() {
    setShowInspector(false);
    requestAnimationFrame(() => {
      const list = catalogList.current;
      (list?.querySelector<HTMLElement>('button[aria-pressed="true"]') ??
        list?.querySelector<HTMLElement>('input[type="search"]'))?.focus();
    });
  }

  useEffect(() => {
    if (inspectorRequest) openInspector();
  }, [inspectorRequest]);

  function cancelCreation() {
    setCreating(false);
    requestAnimationFrame(() => createButton.current?.focus());
  }

  function finishCreation(id: string) {
    setCreating(false);
    setCreatedId(id);
    clear();
    onSelect(id);
    setShowInspector(true);
    refresh();
  }

  function finishMaintenance(record: MaintenanceRecord) {
    setCreatedId('');
    refresh();
    if (record.operation === 'delete') {
      onSelect('');
      onOpenReview(`document-maintenance:${record.id}`);
    } else {
      clear();
      onSelect(record.document.id);
    }
  }

  return (
    <section className="sw-page sw-catalog" aria-label="资产目录" data-editing={editing || undefined}>
      <div className="sw-catalog-layout" data-populated={!!assets.data?.length || undefined}
        data-inspector={showInspector && !!showDetail || undefined}>
        <div className="sw-catalog-list" ref={catalogList} hidden={editing || creating}>
          <p className="sw-eyebrow">Asset Catalog</p>
          <header className="sw-page-title">
            <h2>资产目录</h2>
            <div className="sw-actions">
              <Button variant="outline" size="sm" disabled={busy || assets.refreshing} onClick={refresh}>刷新资产列表</Button>
              <Button variant="outline" size="sm" onClick={onOpenConversation}>发起资产提案</Button>
              <Button ref={createButton} variant="primary" size="sm" onClick={() => {
                setCreatedId('');
                setCreating(true);
              }}>新建资产</Button>
            </div>
          </header>
          <div className="sw-catalog-filters">
            <label className="sw-field">搜索资产
              <input type="search" placeholder="名称、ID 或业务说明" value={query} onChange={(event) => setQuery(event.target.value)} />
            </label>
            <label className="sw-field">资产类型
              <select value={kind} onChange={(event) => setKind(event.target.value)}>
                <option value="">全部类型</option>
                {Object.entries(kindLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="sw-field">生命周期状态
              <select value={status} onChange={(event) => setStatus(event.target.value)}>
                <option value="">全部状态</option>
                {Object.entries({ ...assetStatus, unknown: '未知' }).map(([value, label]) =>
                  <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            {(query || kind || status) && <Button variant="ghost" size="sm" onClick={clear}>清除筛选</Button>}
          </div>
          {assets.data && <div className="sw-catalog-count">
            <output aria-label="资产计数">{entries?.length} / {assets.data.length} 项资产</output>
            {summary && <button className="sw-inspector-toggle sw-change-link" type="button"
              onClick={openInspector}>查看选中资产</button>}
          </div>}
          {assets.error && <WorkbenchEmpty title="无法读取资产目录。" description={assets.error} error
            action="重试读取资产" onAction={refresh} disabled={busy} />}
          {!assets.data && !assets.error && <p className="sw-loading" role="status">正在读取资产…</p>}
          {assets.data?.length === 0 && <WorkbenchEmpty title="目录尚无资产。" />}
          {!!assets.data?.length && !entries?.length && <WorkbenchEmpty title="没有匹配的资产。"
            description="调整搜索关键字或筛选条件。" />}
          {!!entries?.length && <div className="sw-changes-table-wrap sw-asset-table-wrap" tabIndex={0} role="region" aria-label="资产表格滚动区">
            <table aria-label="资产列表">
              <thead><tr>{['资产 ID', '表名', '类型', '状态', '更新时间'].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
              <tbody>{entries.toSorted((a, b) => a.id.localeCompare(b.id)).map((asset) => (
                <tr key={asset.id} data-selected={selected === asset.id || undefined}>
                  <th scope="row"><button type="button" className="sw-change-link" aria-pressed={selected === asset.id}
                    disabled={busy} onClick={() => { onSelect(asset.id); openInspector(); }}>
                    <code>{asset.id}</code>
                  </button></th>
                  <td>{asset.table_name}</td>
                  <td><span className="sw-asset-kind">{kindLabel[asset.kind] ?? asset.kind}</span></td>
                  <td><span className="sw-status" data-status={asset.status ?? 'unknown'}>{assetStatus[asset.status ?? ''] ?? '未知'}</span></td>
                  <td><UpdatedAt value={asset.updated_at} /></td>
                </tr>
              ))}</tbody>
            </table>
          </div>}
        </div>
        {creating ? <section className="sw-asset-editor" aria-label="资产新建">
          <NewAssetEditor busy={busy} setBusy={setBusy} onSave={finishCreation} onCancel={cancelCreation} />
        </section> : <section className={editing ? 'sw-asset-editor' : 'sw-sheet sw-review-workbench sw-asset-inspector'}
          aria-label={editing ? '资产编辑' : '资产详情'} hidden={!editing && !assets.data?.length && !showDetail}>
          {!editing && <button ref={inspectorBack} type="button" className="sw-inspector-toggle sw-change-link"
            onClick={closeInspector}>返回资产列表</button>}
          {!editing && justCreated && <p role="status">资产已创建。</p>}
          {showDetail || editing
            ? <AssetRecord key={selected} id={selected} updatedAt={summary?.updated_at} revision={revision + listRevision}
                editing={editing} setEditing={setEditing} focusOnLoad={justCreated}
                busy={busy} setBusy={setBusy} onOpenReview={onOpenReview} onUpdated={refresh} onMaintained={finishMaintenance} />
            : <WorkbenchEmpty title="选择一项资产查看详情。" />}
        </section>}
      </div>
    </section>
  );
}

function NewAssetEditor({ busy, setBusy, onSave, onCancel }: {
  busy: boolean; setBusy: (value: boolean) => void; onSave: (id: string) => void; onCancel: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const draft = useWorkbenchQuery<Pick<AssetEditorDetail, 'editId'>>(`${assetEditsPath}?draft=1`, attempt);
  if (!draft.data) return <>
    <Button variant="outline" size="sm" onClick={onCancel}>取消新建</Button>
    {draft.error
      ? <WorkbenchEmpty title="无法打开新建表单。" description={draft.error} error
          action="重试" onAction={() => setAttempt((value) => value + 1)} />
      : <p role="status">正在准备新建表单…</p>}
  </>;
  return <AssetForm detail={{ asset: initialAssetDraft, editId: draft.data.editId, history: [] }}
    creating busy={busy} setBusy={setBusy} onSave={onSave} onCancel={onCancel} />;
}

function AssetRecord({ id, updatedAt, revision, editing, setEditing, focusOnLoad, busy, setBusy, onOpenReview, onUpdated, onMaintained }: {
  id: string; updatedAt?: string; revision: number; editing: boolean; setEditing: (value: boolean) => void;
  focusOnLoad: boolean; busy: boolean; setBusy: (value: boolean) => void;
  onOpenReview: (selection: ChangeSelection) => void; onUpdated: () => void;
  onMaintained: (record: MaintenanceRecord) => void;
}) {
  const [viewRevision, setViewRevision] = useState(revision);
  const [reloadRevision, setReloadRevision] = useState(0);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<Error>();
  const recordHeading = useRef<HTMLHeadingElement>(null);
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const detail = useWorkbenchQuery<AssetEditorDetail>(assetEditsPath, viewRevision + reloadRevision, id, true);
  const ready = Boolean(detail.data);
  useEffect(() => {
    if (!editing) setViewRevision(revision);
  }, [editing, revision]);
  useEffect(() => {
    if (focusOnLoad && ready) recordHeading.current?.focus();
  }, [focusOnLoad, ready]);
  const applying = detail.data?.history.some(isApplyingAssetEdit);
  const leaveEditor = () => {
    setEditing(false);
    requestAnimationFrame(() => recordHeading.current?.focus());
  };
  const finish = (message: string) => {
    leaveEditor();
    setMessage(message);
    onUpdated();
  };
  const reload = () => {
    if (editing) setReloadRevision((value) => value + 1);
    onUpdated();
  };

  async function resume(id: string) {
    setBusy(true);
    setError(undefined);
    try {
      await resumeAssetEdit(id);
      finish('资产编辑已结算。');
    } catch (error) {
      setError(error instanceof Error ? error : new Error('无法继续保存。'));
    } finally {
      setBusy(false);
    }
  }

  if (!detail.data) return detail.error
    ? <WorkbenchEmpty title="无法读取资产详情。" description={detail.error} error action="重试读取详情" onAction={reload} />
    : <p role="status">正在读取资产详情…</p>;
  const { asset, history, editId } = detail.data;
  if (editing) {
    return <AssetForm key={detail.data.editId} detail={detail.data} busy={busy} setBusy={setBusy} onCancel={leaveEditor}
      reloading={detail.refreshing} reloadError={detail.error} onReload={reload} onSave={() => finish('资产已保存。')} />;
  }
  return <>
    <header className="sw-record-title">
      <div><p className="sw-eyebrow">{kindLabel[String(asset.kind)]} · 资产摘要</p>
        <h3 ref={recordHeading} tabIndex={-1}>{String(asset.display_name ?? id)}</h3><code>{id}</code></div>
    </header>
    {typeof asset.description === 'string' && <p className="sw-description">{asset.description}</p>}
    <dl className="sw-metadata">
      {['table_name', 'database', 'status', 'source_system'].map((key) => (
        <div key={key}><dt>{resolveAssetPath(key)?.field.label}</dt>
          <dd>{key === 'status' ? assetStatus[String(asset[key])] ?? '未知' : String(asset[key] ?? '未设置')}</dd></div>
      ))}
      <div><dt>更新时间</dt><dd><UpdatedAt value={updatedAt} /></dd></div>
    </dl>
    <div className="sw-actions">
      <Button variant="primary" size="sm" disabled={busy || applying || detail.refreshing || !!detail.error}
        onClick={() => { setEditing(true); setMessage(''); }}>编辑资产</Button>
      <AskAssistant kind="asset" id={id} disabled={busy || detail.refreshing} onReload={reload} />
      <Button variant="outline" size="sm" onClick={() => historyHeading.current?.focus()}>查看资产历史</Button>
      <MaintenanceActions kind="asset" item={asset} label="资产" disabled={busy || detail.refreshing || !!detail.error}
        onSettled={onMaintained} onOpenChange={onOpenReview} />
    </div>
    {detail.error && <WorkbenchEmpty title="无法刷新资产详情。" description={detail.error} error action="重试读取详情" onAction={reload} />}
    {message && <p role="status">{message}</p>}
    <AssetDefinition asset={asset} />
    <AssetLineage asset={asset} disabled={busy || detail.refreshing === true || Boolean(detail.error)}
      onUpdated={onUpdated} onOpenChange={onOpenReview} />
    <section className="sw-history" aria-label="资产历史">
      <h4 ref={historyHeading} tabIndex={-1}>资产历史</h4>
      {history.length === 0 && <p>暂无资产变更记录。</p>}
      {error && <MutationError error={error} />}
      {history.toSorted((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id)).map((entry) =>
        <HistoryItem key={entry.id} entry={entry} editId={editId} busy={busy}
          canResume={!detail.refreshing && !detail.error} resume={resume} onOpenReview={onOpenReview} />)}
    </section>
  </>;
}

function HistoryItem({ entry, editId, busy, canResume, resume, onOpenReview }: {
  entry: AssetHistoryEntry; editId: string; busy: boolean; canResume: boolean; resume: (id: string) => void;
  onOpenReview: (selection: ChangeSelection) => void;
}) {
  const [open, setOpen] = useState(false);
  const label = entry.operation === 'delete' ? entry.origin === 'agent' ? '删除提案' : '人工删除'
    : entry.kind === 'asset-edit' && entry.operation === 'create' ? '人工创建' : historyLabels[entry.kind];
  const status = entry.kind === 'asset-edit' || (entry.kind === 'document-maintenance' && entry.origin !== 'agent')
    ? assetEditStatus(entry.status) : reviewStatus[entry.status];
  return <details className="sw-history-entry" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary><strong>{label} · {entry.kind === 'asset-import' ? <AssetImportStatus status={entry.status} outcome={entry.review?.outcome} />
      : entry.kind === 'lineage-attachment' ? <LineageStatus status={entry.status === 'applying' ? 'applying' : 'applied'} />
      : <span className="sw-status" data-status={entry.status}>{status}</span>}</strong><span>{entry.proposer}</span>
      <time dateTime={entry.created_at}>{new Date(entry.created_at).toLocaleString()}</time></summary>
    <p className="sw-id"><code>{entry.id}</code></p>
    {entry.rationale && <p>{entry.rationale}</p>}
    {entry.review && <p>{entry.review.by} · <time dateTime={entry.review.at}>{new Date(entry.review.at).toLocaleString()}</time>
      {entry.review.note && <> · {entry.review.note}</>}</p>}
    {open && entry.kind === 'asset-edit' &&
      <EditSnapshot key={editId} entry={entry} resume={resume} disabled={busy || !canResume} />}
    <Button variant="outline" size="sm" disabled={busy} onClick={() => onOpenReview(`${entry.kind}:${entry.id}`)}>
      {entry.kind === 'asset-import' ? '查看资产依赖包'
        : entry.kind === 'lineage-attachment' ? '查看血缘挂载'
        : entry.kind === 'asset-edit' || entry.kind === 'document-maintenance' ? '查看变更' : '查看提案'}
    </Button>
  </details>;
}

function EditSnapshot({ entry, resume, disabled }: {
  entry: AssetHistoryEntry; resume: (id: string) => void; disabled: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  const { data, error } = useWorkbenchQuery<AssetEditRecord>(changesPath, attempt, entry.id);
  if (data?.id === entry.id && data.workflow === 'asset-edit' && data.status === entry.status) {
    return <>
      <AssetEditSnapshots edit={data} />
      {data.status === 'applying' && <Button variant="outline" size="sm" disabled={disabled}
        onClick={() => resume(data.id)}>继续保存</Button>}
    </>;
  }
  if (!error && !data) return <p role="status">正在读取编辑快照…</p>;
  return <WorkbenchEmpty title="无法读取编辑快照。" description={error ?? '记录已变化，请刷新资产列表。'} error
    action="重试读取快照" onAction={() => setAttempt((value) => value + 1)} />;
}

function AssetDefinition({ asset }: { asset: Values }) {
  const columns = asset.columns as Values[];
  const describe = ['domain', 'business_process', 'grain', 'refresh_frequency', 'quality_notes', 'deprecated_at', 'deprecation_reason', 'replaced_by'];
  return <div className="sw-definition">
    {Array.isArray(asset.tags) && !!asset.tags.length && <ul className="sw-tags" aria-label="标签">
      {asset.tags.map((tag) => <li key={String(tag)}>{String(tag)}</li>)}
    </ul>}
    <dl className="sw-metadata">
      {describe.filter((key) => typeof asset[key] === 'string').map((key) =>
        <div key={key}><dt>{resolveAssetPath(key)?.field.label}</dt><dd>{String(asset[key])}</dd></div>)}
    </dl>
    <h4>{resolveAssetPath('columns')?.field.label}</h4>
    <div className="sw-column-table">
      <table aria-label="资产列">
        <thead><tr>
          <th scope="col">{resolveAssetPath('columns[].name')?.field.label}</th>
          <th scope="col">{resolveAssetPath('columns[].data_type')?.field.label}</th>
          <th scope="col">绑定</th>
          <th scope="col">{resolveAssetPath('columns[].notes')?.field.label}</th>
        </tr></thead>
        <tbody>{columns.map((column) => <tr key={String(column.name)}>
          <th scope="row"><code>{String(column.name)}</code></th>
          <td>{String(column.data_type)}</td>
          <td><span>{column.metric_id ? '指标' : '字段'}</span> <code>{String(column.metric_id ?? column.field_id)}</code></td>
          <td>{String(column.notes ?? '')}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <details className="sw-snapshots"><summary>完整资产定义</summary><ProposalDocument title="资产定义" value={asset} /></details>
  </div>;
}
