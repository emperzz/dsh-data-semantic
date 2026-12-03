import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssetEditRecord } from 'dsh-semantic-core';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ProposalDetails, ReviewStatus, useWorkbenchQuery } from '../../semantic-plugin/src/proposal-reviews.tsx';
import { changesPath, proposalPaths, type ChangeSelection, type WorkbenchChangeSummary } from '../../semantic-plugin/src/review-api.ts';
import { WorkbenchEmpty } from '../../semantic-plugin/src/workbench-empty.tsx';
import { assetEditStatus, AssetEditSnapshots, resumeAssetEdit } from './asset-edit-history.tsx';

const priority = { applying: 0, pending: 1, applied: 2, rejected: 2 };
const documentTypes = { all: '全部', asset: '资产', metric: '指标' };
const statuses = { all: '全部', pending: '待审', applying: '待结算', applied: '已生效', rejected: '已拒绝' };
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });

function formatTime(value: string) {
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? value : dateTime.format(time);
}

export function ChangeList({ active, selected, onSelect, type, setType, status, setStatus, onOpenConversation,
  onOpenSourceSession, onAssetSettled }: {
  active: boolean; selected: string; onSelect: (value: string) => void;
  type: string; setType: (value: string) => void; status: string; setStatus: (value: string) => void;
  onOpenConversation: () => void; onOpenSourceSession: (id: string) => boolean; onAssetSettled: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [proposer, setProposer] = useState('');
  const listTitle = useRef<HTMLHeadingElement>(null);
  const detailTitle = useRef<HTMLButtonElement>(null);
  const lastRow = useRef<HTMLButtonElement | null>(null);
  const restoreListFocus = useRef(false);
  const wasActive = useRef(active);
  const refresh = () => setRevision((value) => value + 1);
  useEffect(() => {
    if (active && !wasActive.current) refresh();
    wasActive.current = active;
  }, [active]);

  const list = useWorkbenchQuery<WorkbenchChangeSummary[]>(changesPath, revision, undefined, true);
  const documentType = Object.hasOwn(documentTypes, type) ? type as keyof typeof documentTypes : 'all';
  const recordStatus = Object.hasOwn(statuses, status) ? status as keyof typeof statuses : 'all';
  const actorFilter = proposer.trim();
  const needle = actorFilter.toLowerCase();
  const records = list.data?.filter((record) =>
    (documentType === 'all' || record.document.type === documentType) &&
    (recordStatus === 'all' || record.status === recordStatus) &&
    record.proposer.toLowerCase().includes(needle))
    .sort((a, b) => priority[a.status] - priority[b.status] || b.id.localeCompare(a.id));
  const [kind, id] = selected.split(':');
  const path = Object.hasOwn(proposalPaths, kind) ? proposalPaths[kind as keyof typeof proposalPaths] : undefined;
  const showDetail = Boolean(id && (path || kind === 'asset-edit'));

  useLayoutEffect(() => {
    if (showDetail) detailTitle.current?.focus();
    else if (restoreListFocus.current) {
      (lastRow.current?.isConnected ? lastRow.current : listTitle.current)?.focus();
      restoreListFocus.current = false;
    }
  }, [showDetail, selected]);

  const clear = () => { setType('all'); setStatus('all'); setProposer(''); };
  const settled = () => {
    refresh();
    if (kind !== 'metric') onAssetSettled();
  };
  return <section className="sw-page" aria-label="变更">
    <div hidden={showDetail}>
      <p className="sw-eyebrow">Changes</p>
      <header className="sw-changes-header">
        <h2 ref={listTitle} tabIndex={-1}>{recordStatus === 'pending' ? '待审变更' : '变更'}</h2>
        <Button type="button" variant="outline" size="sm" disabled={list.refreshing} onClick={refresh}>刷新</Button>
      </header>
      <div className="sw-changes-filters">
        <label className="sw-field">文档类型
          <select value={documentType} onChange={(event) => setType(event.target.value)}>
            {Object.entries(documentTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="sw-field">记录状态
          <select value={recordStatus} onChange={(event) => setStatus(event.target.value)}>
            {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="sw-field">提案人或操作者
          <input type="search" value={proposer} onChange={(event) => setProposer(event.target.value)} />
        </label>
      </div>
      {list.error ? <WorkbenchEmpty title="无法读取变更。" description={list.error} error
        action="重试读取变更" onAction={refresh} />
        : !records ? <p className="sw-loading" role="status">正在读取变更…</p>
        : records.length === 0 ? documentType !== 'all' || recordStatus !== 'all' || needle
          ? <WorkbenchEmpty title="没有符合条件的变更。"
              description={`文档类型「${documentTypes[documentType]}」，记录状态「${statuses[recordStatus]}」${actorFilter ? `，提案人或操作者包含「${actorFilter}」` : ''}。`}
              action="清除筛选" onAction={clear} />
          : <WorkbenchEmpty title="暂无变更。" description="从原生会话提交提案后，可在这里查看。"
              action="打开原生会话" onAction={onOpenConversation} />
        : <div className="sw-changes-table-wrap" tabIndex={0} role="region" aria-label="变更列表">
            <table aria-label="变更记录">
              <thead><tr>
                <th scope="col">提交时间</th><th scope="col">文档</th><th scope="col">提案人或操作者</th>
                <th scope="col">状态</th><th scope="col">理由</th><th scope="col" aria-label="操作" />
              </tr></thead>
              <tbody>{records.map((record) => {
                const { id, kind, status, document, operation, created_at, proposer, rationale } = record;
                const value: ChangeSelection = `${kind}:${id}`;
                const action = status === 'pending' ? '审核' : status === 'applying' ? '查看结算' : '查看';
                return <tr key={value} data-change={value}>
                  <td><time dateTime={created_at}>{formatTime(created_at)}</time></td>
                  <td className="sw-change-document"><span className="sw-change-operation" data-operation={operation}>
                    {kind === 'asset-edit' ? '人工编辑' : operation === 'create' ? '新建' : '修改'}
                  </span> <code>{documentTypes[document.type]} · {document.id}</code></td>
                  <td>{proposer}</td>
                  <td>{kind === 'asset-edit' ? <span className="sw-status" data-status={status}>{assetEditStatus(status)}</span>
                    : <ReviewStatus status={status} />}</td>
                  <td className="sw-change-rationale">{rationale}</td>
                  <td><button className="sw-change-link" type="button" aria-label={`${action} ${document.id}`}
                    onClick={(event) => { lastRow.current = event.currentTarget; onSelect(value); }}>{action}</button></td>
                </tr>;
              })}</tbody>
            </table>
          </div>}
    </div>
    {showDetail && <section className="sw-sheet sw-review-workbench" aria-label="提案详情">
      <header className="sw-changes-header">
        <Button ref={detailTitle} type="button" variant="outline" size="sm" disabled={saving}
          onClick={() => { restoreListFocus.current = true; onSelect(''); }}>返回变更列表</Button>
        <Button type="button" variant="outline" size="sm" disabled={saving} onClick={refresh}>刷新</Button>
      </header>
      {path
        ? <ProposalDetails key={selected} path={path} id={id} revision={revision}
            onOpenSourceSession={onOpenSourceSession} saving={saving} setSaving={setSaving} refresh={settled} />
        : <AssetEditDetails key={selected} id={id} revision={revision} saving={saving} setSaving={setSaving} onSettled={settled} />}
    </section>}
  </section>;
}

function AssetEditDetails({ id, revision, saving, setSaving, onSettled }: {
  id: string; revision: number; saving: boolean; setSaving: (value: boolean) => void; onSettled: () => void;
}) {
  const detail = useWorkbenchQuery<AssetEditRecord>(changesPath, revision, id, true);
  const [error, setError] = useState<Error>();
  async function resume() {
    setSaving(true);
    setError(undefined);
    try {
      await resumeAssetEdit(id);
      onSettled();
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error('无法继续保存。'));
    } finally {
      setSaving(false);
    }
  }
  const readError = detail.error && <p role="alert">无法读取资产编辑记录。{detail.error}</p>;
  if (!detail.data) return readError || <p role="status">正在读取资产编辑记录…</p>;
  const edit = detail.data;
  return <>
    {readError}
    <h3 className="sw-review-heading">{edit.document.id}</h3>
    <section className="sw-review-bar" aria-label="保存记录">
      <div>
        <p className="sw-review-text">人工编辑 · <span className="sw-status" data-status={edit.status}>{assetEditStatus(edit.status)}</span> <code>{edit.id}</code></p>
        <p className="sw-review-text sw-review-subdued">{edit.proposer} · <time dateTime={edit.created_at}>{formatTime(edit.created_at)}</time></p>
        {edit.rationale && <p className="sw-review-text">{edit.rationale}</p>}
      </div>
      {edit.status === 'applying' && <Button type="button" variant="outline" size="sm"
        disabled={saving || detail.refreshing || Boolean(detail.error)} onClick={() => void resume()}>继续保存</Button>}
    </section>
    <AssetEditSnapshots edit={edit} error={error} />
  </>;
}
