import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { useEffect, useState } from 'react';
import { AssetDiff } from '../../semantic-plugin/src/asset-diff.tsx';
import { resolveAssetPath } from '../../semantic-plugin/src/asset-metadata.ts';
import { ProposalDocument, requestWorkbench, reviewStatus, useWorkbenchQuery } from '../../semantic-plugin/src/proposal-reviews.tsx';
import {
  assetEditsPath, assetsPath, type AssetEditorDetail, type AssetHistoryEntry, type AssetSummary,
} from '../../semantic-plugin/src/review-api.ts';
import { WorkbenchEmpty } from '../../semantic-plugin/src/workbench-empty.tsx';
import { AssetForm, MutationError } from './asset-form.tsx';
import { assetReviewKind } from './asset-reviews.tsx';

type Values = Record<string, unknown>;
const kindLabel: Record<string, string> = { table: '表', view: '视图' };
const assetStatus: Record<string, string> = { active: '有效', draft: '草稿', deprecated: '已废弃' };

export function AssetDirectory({ selected, onSelect, revision, onOpenReview, onOpenConversation }: {
  selected: string;
  onSelect: (id: string) => void;
  revision: number;
  onOpenReview: (selection: string) => void;
  onOpenConversation: () => void;
}) {
  const [query, setQuery] = useState('');
  const [listRevision, setListRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const assets = useWorkbenchQuery<AssetSummary[]>(assetsPath, revision + listRevision);
  const needle = query.trim().toLowerCase();
  const entries = assets.data?.filter((asset) =>
    [asset.id, asset.display_name, asset.description].some((value) => value?.toLowerCase().includes(needle)));
  const hasResults = !!entries?.length;
  const showDetail = hasResults || !!selected && (!assets.data || assets.data.some(({ id }) => id === selected));
  const refresh = () => setListRevision((value) => value + 1);

  return (
    <section className="sw-page" aria-label="资产目录">
      <header className="sw-page-title">
        <h2>资产目录</h2>
        <Button variant="outline" size="sm" disabled={busy} onClick={refresh}>刷新资产列表</Button>
      </header>
      <div className="sw-split" data-empty={!showDetail || undefined}>
        <div className="sw-index">
          <label className="sw-field">搜索资产
            <input type="search" placeholder="名称、ID 或业务说明" value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
          {assets.error && <WorkbenchEmpty title="无法读取资产目录。" description={assets.error} error
            action="重试读取资产" onAction={refresh} disabled={busy} />}
          {!assets.data && !assets.error && <p className="sw-loading" role="status">正在读取资产…</p>}
          {assets.data?.length === 0 && <WorkbenchEmpty title="目录尚无资产。" description="打开原生会话，提交第一条资产提案。"
            action="打开原生会话" onAction={onOpenConversation} />}
          {!!assets.data?.length && !hasResults && <WorkbenchEmpty title="没有匹配的资产。"
            description="清除搜索后查看目录中的资产。" action="清除搜索" onAction={() => setQuery('')} />}
          {hasResults && <ul aria-label="资产列表">
            {entries?.toSorted((a, b) => a.id.localeCompare(b.id)).map((asset) => (
              <li key={asset.id}>
                <button type="button" className="sw-row" aria-pressed={selected === asset.id} disabled={busy} onClick={() => onSelect(asset.id)}>
                  <span className="sw-row-title">
                    <strong>{asset.display_name ?? asset.id}</strong>
                    {selected === asset.id && <span className="sw-row-selected" aria-hidden="true">已选</span>}
                  </span>
                  {asset.display_name && <code>{asset.id}</code>}
                  <span>{kindLabel[asset.kind]}{asset.status && ` · ${assetStatus[asset.status]}`}</span>
                </button>
              </li>
            ))}
          </ul>}
        </div>
        <section className="sw-sheet" aria-label="资产详情" hidden={!showDetail}>
          {selected
            ? <AssetRecord key={selected} id={selected} revision={revision + listRevision} busy={busy} setBusy={setBusy}
                onOpenReview={onOpenReview} onUpdated={refresh} />
            : <p>选择一项资产查看详情。</p>}
        </section>
      </div>
    </section>
  );
}

function AssetRecord({ id, revision, busy, setBusy, onOpenReview, onUpdated }: {
  id: string; revision: number; busy: boolean; setBusy: (value: boolean) => void;
  onOpenReview: (selection: string) => void; onUpdated: () => void;
}) {
  const [viewRevision, setViewRevision] = useState(revision);
  const [reloadRevision, setReloadRevision] = useState(0);
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<Error>();
  const detail = useWorkbenchQuery<AssetEditorDetail>(assetEditsPath, viewRevision + reloadRevision, id);
  const history = useWorkbenchQuery<AssetHistoryEntry[]>(assetsPath, revision, id);
  useEffect(() => {
    if (!editing) setViewRevision(revision);
  }, [editing, revision]);
  const applying = detail.data?.edits.some(({ status }) => status === 'applying') ?? false;
  const finish = (message: string) => {
    setEditing(false);
    setMessage(message);
    onUpdated();
  };

  async function resume(id: string) {
    setBusy(true);
    setError(undefined);
    try {
      await requestWorkbench(new URL(assetEditsPath, document.baseURI), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
      });
      finish('资产编辑已结算。');
    } catch (error) {
      setError(error instanceof Error ? error : new Error('无法继续保存。'));
    } finally {
      setBusy(false);
    }
  }

  if (detail.error) return <p role="alert">{detail.error}</p>;
  if (!detail.data) return <p role="status">正在读取资产详情…</p>;
  const { asset } = detail.data;
  return <>
    <header className="sw-record-title">
      <div><h3>{String(asset.display_name ?? id)}</h3><code>{id}</code></div>
      {!editing && <Button variant="primary" size="sm" disabled={busy || applying} onClick={() => { setEditing(true); setMessage(''); }}>编辑资产</Button>}
    </header>
    {!editing && <dl className="sw-metadata">
      {['kind', 'database', 'table_name', 'source_system', 'schema_version'].map((key) => (
        <div key={key}><dt>{resolveAssetPath(key)?.field.label}</dt><dd>{key === 'kind' ? kindLabel[String(asset[key])] : String(asset[key] ?? '未设置')}</dd></div>
      ))}
    </dl>}
    {message && <p role="status">{message}</p>}
    {editing
      ? <AssetForm key={detail.data.editId} detail={detail.data} busy={busy} setBusy={setBusy} onCancel={() => setEditing(false)}
          onReload={() => { setReloadRevision((value) => value + 1); onUpdated(); }} onSave={() => finish('资产已保存。')} />
      : <AssetDefinition asset={asset} />}
    <section className="sw-history" aria-label="资产历史">
      <h4>资产历史</h4>
      {history.error && <p role="alert">{history.error}</p>}
      {!history.data && !history.error && <p role="status">正在读取历史…</p>}
      {history.data?.length === 0 && <p>暂无资产变更记录。</p>}
      {error && <MutationError error={error} />}
      {history.data?.toSorted((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id)).map((entry) => {
        const edit = detail.data?.edits.find(({ id }) => id === entry.id);
        const label = entry.kind === 'asset-edit' ? '人工编辑' : `${assetReviewKind[entry.kind]}提案`;
        const status = entry.kind === 'asset-edit' ? (entry.status === 'applying' ? '待结算' : '已保存') : reviewStatus[entry.status];
        return <details key={entry.id} className="sw-history-entry">
          <summary><strong>{label} · <span className="sw-status" data-status={entry.status}>{status}</span></strong><span>{entry.proposer}</span>
            <time dateTime={entry.created_at}>{new Date(entry.created_at).toLocaleString()}</time></summary>
          <p className="sw-id"><code>{entry.id}</code></p>
          {entry.rationale && <p>{entry.rationale}</p>}
          {entry.review && <p>{entry.review.by} · <time dateTime={entry.review.at}>{new Date(entry.review.at).toLocaleString()}</time>
            {entry.review.note && <> · {entry.review.note}</>}</p>}
          {edit && <>
            <AssetDiff before={edit.apply.before} after={edit.apply.after} />
            <details className="sw-snapshots"><summary>完整前后像</summary>
              <ProposalDocument title="编辑前" value={edit.apply.before} />
              <ProposalDocument title="保存结果" value={edit.apply.after} />
            </details>
            {edit.status === 'applying' && <Button variant="outline" size="sm" disabled={busy || editing}
              onClick={() => void resume(edit.id)}>继续保存</Button>}
          </>}
          {entry.kind !== 'asset-edit' && <Button variant="outline" size="sm" disabled={busy}
            onClick={() => onOpenReview(`${entry.kind}:${entry.id}`)}>查看提案</Button>}
        </details>;
      })}
    </section>
  </>;
}

function AssetDefinition({ asset }: { asset: Values }) {
  const columns = asset.columns as Values[];
  const describe = ['domain', 'business_process', 'grain', 'status', 'refresh_frequency', 'quality_notes', 'deprecated_at', 'deprecation_reason', 'replaced_by'];
  return <div className="sw-definition">
    {typeof asset.description === 'string' && <p className="sw-description">{asset.description}</p>}
    {Array.isArray(asset.tags) && !!asset.tags.length && <ul className="sw-tags" aria-label="标签">
      {asset.tags.map((tag) => <li key={String(tag)}>{String(tag)}</li>)}
    </ul>}
    <dl className="sw-metadata">
      {describe.filter((key) => typeof asset[key] === 'string').map((key) =>
        <div key={key}><dt>{resolveAssetPath(key)?.field.label}</dt><dd>{key === 'status' ? assetStatus[String(asset[key])] : String(asset[key])}</dd></div>)}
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
