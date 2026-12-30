import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssetEditRecord, ChangeRecord } from 'dsh-semantic-core';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AutomaticReviewDecision, ProposalDetails, ProposalDocument, ProposalSource, ReviewActions,
  reviewFeedback, ReviewStatus, useWorkbenchQuery, type WorkbenchDiagnostic } from '../../semantic-plugin/src/proposal-reviews.tsx';
import {
  changesPath, knowledgeObjectsPath, knowledgeProposalPaths, maintenancePath, proposalPaths,
  type ChangeSelection, type KnowledgeObjectDetail, type WorkbenchChangeSummary,
} from '../../semantic-plugin/src/review-api.ts';
import { ReviewComparison } from '../../semantic-plugin/src/review-comparison.tsx';
import { WorkbenchEmpty } from '../../semantic-plugin/src/workbench-empty.tsx';
import { assetEditStatus, AssetEditSnapshots, resumeAssetEdit } from './asset-edit-history.tsx';
import { AssetReviewFields } from './asset-form.tsx';
import { AssetImportDetails, AssetImportStatus } from './asset-import-review.tsx';
import { postObject } from './knowledge-object-form.tsx';
import { ObjectUsage } from './knowledge-object-usage.tsx';
import { ProposalBatches } from './proposal-batches.tsx';
import { AutoReviewSettings } from './auto-review-policy.tsx';
import { LineageHistory, LineageStatus } from './lineage-attachment.tsx';

const priority = { applying: 0, pending: 1, applied: 2, rejected: 2, withdrawn: 2, superseded: 2 };
const documentTypes = { all: '全部', asset: '资产', field: '字段', domain: '领域卡', metric: '指标' };
const statuses = { all: '全部', pending: '待审', applying: '待结算', applied: '已生效', rejected: '已拒绝',
  withdrawn: '已撤回', superseded: '已替代' };
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });

function formatTime(value: string) {
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? value : dateTime.format(time);
}

export function ChangeList({ active, selected, onSelect, type, setType, status, setStatus, onOpenConversation,
  onOpenSourceSession, onAssetSettled, onObjectSettled, onOpenAsset }: {
  active: boolean; selected: string; onSelect: (value: string) => void;
  type: string; setType: (value: string) => void; status: string; setStatus: (value: string) => void;
  onOpenConversation: () => void; onOpenSourceSession: (id: string) => boolean; onAssetSettled: () => void; onObjectSettled: () => void;
  onOpenAsset: (id: string) => void;
}) {
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [proposer, setProposer] = useState('');
  const [view, setView] = useState<'records' | 'batches' | 'policy'>('records');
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
    (documentType === 'all' || record.document.type === documentType ||
      (record.kind === 'asset-import' && (documentType === 'field' || documentType === 'metric') &&
        (record.memberTypes ?? ['metric']).includes(documentType))) &&
    (recordStatus === 'all' || record.status === recordStatus) &&
    record.proposer.toLowerCase().includes(needle))
    .sort((a, b) => priority[a.status] - priority[b.status] ||
      b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  const [kind, id] = selected.split(':');
  const path = kind === 'field' || kind === 'domain' ? knowledgeProposalPaths[kind]
    : Object.hasOwn(proposalPaths, kind) ? proposalPaths[kind as keyof typeof proposalPaths] : undefined;
  const showDetail = Boolean(id && (path || kind === 'asset-edit' || kind === 'knowledge-edit' ||
    kind === 'asset-import' || kind === 'document-maintenance' || kind === 'lineage-attachment'));

  useLayoutEffect(() => {
    if (showDetail) detailTitle.current?.focus();
    else if (restoreListFocus.current) {
      (lastRow.current?.isConnected ? lastRow.current : listTitle.current)?.focus();
      restoreListFocus.current = false;
    }
  }, [showDetail, selected]);

  const clear = () => { setType('all'); setStatus('all'); setProposer(''); };
  function switchView(next: typeof view) {
    setView(next);
    refresh();
  }
  const settled = (documentType?: ChangeRecord['document']['type']) => {
    refresh();
    if (documentType === 'asset' || kind === 'asset' || kind === 'asset-update' || kind === 'asset-edit') onAssetSettled();
    else onObjectSettled();
  };
  return <section className="sw-page" aria-label="变更">
    <div hidden={showDetail}>
      <p className="sw-eyebrow">Changes</p>
      <header className="sw-changes-header">
        <h2 ref={listTitle} tabIndex={-1}>{recordStatus === 'pending' ? '待审变更' : '变更'}</h2>
        <Button type="button" variant="outline" size="sm" disabled={list.refreshing} onClick={refresh}>刷新</Button>
      </header>
      <nav className="sw-change-views" aria-label="变更视图">
        <Button type="button" variant={view === 'records' ? 'primary' : 'outline'} size="sm"
          aria-pressed={view === 'records'} onClick={() => switchView('records')}>变更记录</Button>
        <Button type="button" variant={view === 'batches' ? 'primary' : 'outline'} size="sm"
          aria-pressed={view === 'batches'} onClick={() => switchView('batches')}>批量提案</Button>
        <Button type="button" variant={view === 'policy' ? 'primary' : 'outline'} size="sm"
          aria-pressed={view === 'policy'} onClick={() => switchView('policy')}>自动审批设置</Button>
      </nav>
      {view === 'batches' && <ProposalBatches revision={revision} onRefresh={refresh} onOpenChange={onSelect} />}
      {view === 'policy' && <AutoReviewSettings revision={revision} onRefresh={refresh} />}
      {view === 'records' && <>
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
                const maintenance = kind === 'document-maintenance';
                const edited = (maintenance && record.origin !== 'agent') || kind === 'asset-edit' || kind === 'knowledge-edit';
                const action = status === 'pending' ? '审核' : status === 'applying' ? '查看结算' : '查看';
                return <tr key={value} data-change={value}>
                  <td><time dateTime={created_at}>{formatTime(created_at)}</time></td>
                  <td className="sw-change-document"><span className="sw-change-operation" data-operation={operation}>
                    {kind === 'lineage-attachment' ? '血缘挂载' : kind === 'asset-import' ? '资产依赖包' : maintenance ? maintenanceLabel(record) : edited
                      ? humanAction(kind === 'asset-edit' && operation === 'create') : operation === 'create' ? '新建' : '修改'}
                  </span> <code>{documentTypes[document.type]} · {document.id}</code></td>
                  <td>{proposer}</td>
                  <td>{kind === 'asset-import' ? <AssetImportStatus status={status} outcome={record.outcome} />
                    : kind === 'lineage-attachment' ? <LineageStatus status={status === 'applying' ? 'applying' : 'applied'} />
                    : edited ? <span className="sw-status" data-status={status}>{assetEditStatus(status)}</span>
                    : <ReviewStatus status={status} />}</td>
                  <td className="sw-change-rationale">{rationale}</td>
                  <td><button className="sw-change-link" type="button" aria-label={`${action} ${document.id}`}
                    onClick={(event) => { lastRow.current = event.currentTarget; onSelect(value); }}>{action}</button></td>
                </tr>;
              })}</tbody>
            </table>
          </div>}
      </>}
    </div>
    {showDetail && <section className="sw-sheet sw-review-workbench" aria-label="提案详情">
      <header className="sw-changes-header">
        <Button ref={detailTitle} type="button" variant="outline" size="sm" disabled={saving}
          onClick={() => { restoreListFocus.current = true; onSelect(''); }}>
          {view === 'batches' ? '返回批量提案' : '返回变更列表'}
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={saving} onClick={refresh}>刷新</Button>
      </header>
      {path
        ? <ProposalDetails key={selected} path={path} id={id} revision={revision}
            onOpenSourceSession={onOpenSourceSession} saving={saving} setSaving={setSaving} refresh={settled}
            renderEditor={kind === 'asset-update' ? (props) => <AssetReviewFields {...props} /> : undefined}
            onOpenRelated={(related) => onSelect(`asset-update:${related}`)}
            renderContext={kind === 'field' ? (record) => <FieldUsage key={record.document.id} id={record.document.id}
              published={record.operation === 'update' || record.status === 'applied'} revision={revision} onOpenAsset={onOpenAsset} /> : undefined} />
        : kind === 'asset-import' ? <AssetImportDetails key={selected} id={id} revision={revision}
            saving={saving} setSaving={setSaving} onRefresh={refresh} onSettled={() => settled('asset')}
            onOpenSourceSession={onOpenSourceSession} />
          : kind === 'lineage-attachment' ? <LineageHistory key={selected} id={id} revision={revision}
            saving={saving} setSaving={setSaving} onRefresh={refresh} onSettled={() => settled('asset')} />
            : <ChangeDetails key={selected} id={id} revision={revision} saving={saving} setSaving={setSaving}
                onOpenSourceSession={onOpenSourceSession} onSettled={settled} />}
    </section>}
  </section>;
}

function FieldUsage({ id, published, revision, onOpenAsset }: {
  id: string; published: boolean; revision: number; onOpenAsset: (id: string) => void;
}) {
  const detail = useWorkbenchQuery<KnowledgeObjectDetail>(published ? `${knowledgeObjectsPath}?kind=field` : '', revision, id, true);
  if (detail.error) return <p role="alert">无法读取当前字段引用。{detail.error}</p>;
  if (published && !detail.data) return <p role="status">正在读取当前字段引用…</p>;
  return <ObjectUsage title="当前字段引用范围" usage={detail.data?.usage ?? []} onOpenAsset={onOpenAsset} />;
}

function ChangeDetails({ id, revision, saving, setSaving, onSettled, onOpenSourceSession }: {
  id: string; revision: number; saving: boolean; setSaving: (value: boolean) => void;
  onOpenSourceSession: (id: string) => boolean;
  onSettled: (type: ChangeRecord['document']['type']) => void;
}) {
  const detail = useWorkbenchQuery<ChangeRecord & { diagnostics?: WorkbenchDiagnostic[] }>(changesPath, revision, id, true);
  const [error, setError] = useState<Error>();
  useEffect(() => setError(undefined), [revision]);
  const readError = detail.error && <p role="alert">无法读取变更记录。{detail.error}</p>;
  if (!detail.data) return readError || <p role="status">正在读取变更记录…</p>;
  const edit = detail.data;
  const type = edit.document.type;
  const maintenance = edit.workflow === 'document-maintenance';
  const deletion = edit.origin === 'agent' && edit.operation === 'delete';
  const before = edit.apply?.before ?? edit.proposal_base;
  async function resume() {
    setSaving(true);
    setError(undefined);
    try {
      if (maintenance) await postObject(maintenancePath, { id });
      else if (type === 'asset') await resumeAssetEdit(id);
      else await postObject(knowledgeObjectsPath, { kind: type, id });
      onSettled(type);
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error('无法继续保存。'));
    } finally {
      setSaving(false);
    }
  }
  return <>
    {readError}
    <h3 className="sw-review-heading">{deletion && `删除${documentTypes[type]} · `}{edit.document.id}</h3>
    <section className="sw-review-bar" aria-label={deletion ? '审阅决定' : '保存记录'}>
      <div>
        <p className="sw-review-text">{maintenance ? maintenanceLabel(edit)
          : humanAction(type === 'asset' && edit.operation === 'create')} · <span className="sw-status" data-status={edit.status}>
            {maintenance && edit.status === 'applied' ? edit.operation === 'delete' ? '已删除' : '已改名'
              : deletion ? statuses[edit.status] : assetEditStatus(edit.status)}
          </span> <code>{edit.id}</code></p>
        <p className="sw-review-text sw-review-subdued">{edit.proposer} · <time dateTime={edit.created_at}>{formatTime(edit.created_at)}</time></p>
        {!deletion && edit.rationale && <p className="sw-review-text">{edit.rationale}</p>}
        {deletion && edit.review && <>
          <p className="sw-review-text">{edit.review.by} · {formatTime(edit.review.at)} {edit.review.note}</p>
          <AutomaticReviewDecision record={edit} />
        </>}
        {deletion && edit.status === 'pending' && <p className="sw-review-text">批准将移除已发布的定义。请核对删除依据和前像。</p>}
      </div>
      {deletion && edit.status === 'pending' && <ReviewActions record={edit} path={maintenancePath}
        blocked={Boolean(detail.error || detail.refreshing)} deletionBlocked={Boolean(edit.diagnostics?.length)}
        onSettled={() => onSettled(type)} onError={setError} saving={saving} setSaving={setSaving} />}
      {edit.status === 'applying' && <Button type="button" variant="outline" size="sm"
        disabled={saving || detail.refreshing || Boolean(detail.error)} onClick={() => void resume()}>
        {maintenance ? '继续结算' : '继续保存'}
      </Button>}
    </section>
    {maintenance ? <>
      {error && <p role="alert" className="sw-maintenance-error">{error.message}</p>}
      {edit.diagnostics?.map(({ message, path }, index) =>
        <p role="alert" className="sw-maintenance-error" key={index}><code>{path}</code> {message}</p>)}
      {deletion && <ProposalSource record={edit} onOpenSourceSession={onOpenSourceSession} />}
      {edit.operation === 'update' && edit.apply?.before &&
        <ReviewComparison type="asset" before={edit.apply.before} after={edit.apply.after} resultLabel="结算结果" documents={null} />}
      <details className="sw-snapshots">
        <summary>{edit.operation === 'delete' ? '完整删除前像' : '完整前后像'}</summary>
        {before && <ProposalDocument title={edit.operation === 'delete' ? '删除前' : '改名前'} value={before} />}
        {edit.operation === 'update' && edit.apply && <ProposalDocument title="改名后" value={edit.apply.after} />}
      </details>
    </> : type === 'asset' ? <AssetEditSnapshots edit={edit as AssetEditRecord} error={error} />
      : <KnowledgeEditSnapshots edit={edit} error={error} />}
  </>;
}

function maintenanceLabel({ operation, origin }: Pick<WorkbenchChangeSummary, 'operation' | 'origin'>) {
  return operation === 'delete' ? origin === 'agent' ? '删除提案' : '人工删除' : '资产改名';
}

function humanAction(creation: boolean) {
  return creation ? '人工创建' : '人工编辑';
}

function KnowledgeEditSnapshots({ edit, error }: { edit: ChangeRecord; error?: Error }) {
  const { apply } = edit;
  if (!apply) return <p role="alert">此记录缺少结算快照。</p>;
  const label = edit.status === 'applying' ? '待结算快照' : '保存结果';
  return <ReviewComparison type={edit.document.type} before={apply.before} after={apply.after} resultLabel={label}
    feedback={reviewFeedback(error)} documents={<details className="sw-snapshots">
      <summary>{apply.before ? '完整前后像' : '完整保存快照'}</summary>
      {apply.before && <ProposalDocument title="编辑前" value={apply.before} />}
      <ProposalDocument title={label} value={apply.after} />
    </details>} />;
}
