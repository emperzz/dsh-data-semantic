import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { useEffect, useRef, useState } from 'react';
import { ProposalDetails, ReviewStatus, useWorkbenchQuery } from '../../semantic-plugin/src/proposal-reviews.tsx';
import {
  assetCreationsPath, assetUpdatesPath, type AssetCreationSummary, type AssetUpdateSummary,
} from '../../semantic-plugin/src/review-api.ts';
import { WorkbenchEmpty } from '../../semantic-plugin/src/workbench-empty.tsx';

export const assetReviewKind = { asset: '创建', 'asset-update': '更新' };
const priority = { applying: 0, pending: 1, applied: 2, rejected: 2 };
const reviewPaths = { asset: assetCreationsPath, 'asset-update': assetUpdatesPath };
const filters = { all: '全部', open: '待审及待结算', closed: '已结算' };

export function AssetReviews({ active, selected, onSelect, onSettled, onOpenConversation }: {
  active: boolean;
  selected: string;
  onSelect: (value: string) => void;
  onSettled: () => void;
  onOpenConversation: () => void;
}) {
  const [filter, setFilter] = useState<keyof typeof filters>('all');
  const [listRevision, setListRevision] = useState(0);
  const [detailRevision, setDetailRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) {
      setListRevision((revision) => revision + 1);
      setDetailRevision((revision) => revision + 1);
    }
    wasActive.current = active;
  }, [active]);
  const creations = useWorkbenchQuery<AssetCreationSummary[]>(assetCreationsPath, listRevision);
  const updates = useWorkbenchQuery<AssetUpdateSummary[]>(assetUpdatesPath, listRevision);
  const records = [
    ...(creations.data ?? []).map((record) => ({ ...record, kind: 'asset' as const })),
    ...(updates.data ?? []).map((record) => ({ ...record, kind: 'asset-update' as const })),
  ].filter((record) => filter === 'all' || (filter === 'open'
    ? record.status === 'pending' || record.status === 'applying'
    : record.status === 'applied' || record.status === 'rejected'))
    .sort((a, b) => priority[a.status] - priority[b.status] || b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  const [kind, id] = selected.split(':');
  const path = kind === 'asset' || kind === 'asset-update' ? reviewPaths[kind] : undefined;
  const refresh = () => {
    setListRevision((revision) => revision + 1);
    setDetailRevision((revision) => revision + 1);
  };
  const loading = !creations.error && !creations.data || !updates.error && !updates.data;
  const errors = [creations.error && `创建提案：${creations.error}`, updates.error && `更新提案：${updates.error}`].filter(Boolean);
  const showDetail = records.length > 0 || !!(path && id && (loading || errors.length));

  return (
    <section className="sw-page" aria-label="资产审批">
      <header className="sw-page-title">
        <h2>资产审批</h2>
        <Button variant="outline" size="sm" disabled={saving} onClick={refresh}>刷新提案</Button>
      </header>
      <div className="sw-split" data-empty={!showDetail || undefined}>
        <div className="sw-index">
          <label className="sw-field">审批状态
            <select value={filter} onChange={(event) => setFilter(event.target.value as keyof typeof filters)}>
              {Object.entries(filters).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {!!errors.length && <WorkbenchEmpty title="无法读取资产提案。" description={errors.join('\n')} error
            action="重试读取提案" onAction={refresh} disabled={saving} />}
          {loading && <p className="sw-loading" role="status">正在读取提案…</p>}
          {!loading && !errors.length && !records.length && (filter === 'all'
            ? <WorkbenchEmpty title="暂无资产提案。" description="在原生会话中提交资产创建或更新提案。"
                action="打开原生会话" onAction={onOpenConversation} />
            : <WorkbenchEmpty title="没有符合条件的提案。" description={`当前筛选为「${filters[filter]}」。`}
                action="查看全部提案" onAction={() => setFilter('all')} />)}
          {!!records.length && <ul aria-label="资产提案列表">
            {records.map((record) => {
              const value = `${record.kind}:${record.id}`;
              return <li key={record.id}>
                <button type="button" className="sw-row" aria-pressed={selected === value} disabled={saving}
                  onClick={() => selected === value ? setDetailRevision((revision) => revision + 1) : onSelect(value)}>
                  <span className="sw-row-title">
                    <strong>{record.document.id}</strong>
                    {selected === value && <span className="sw-row-selected" aria-hidden="true">已选</span>}
                  </span>
                  <span>{assetReviewKind[record.kind]} · <ReviewStatus status={record.status} /></span>
                  <time dateTime={record.created_at}>{new Date(record.created_at).toLocaleString()}</time>
                </button>
              </li>;
            })}
          </ul>}
        </div>
        <section className="sw-sheet" aria-label="提案详情" hidden={!showDetail}>
          {path && id
            ? <ProposalDetails key={selected} path={path} id={id} revision={detailRevision} showAssetDiff saving={saving}
                setSaving={setSaving} refresh={() => { refresh(); onSettled(); }} />
            : <p>选择一条提案查看详情。</p>}
        </section>
      </div>
    </section>
  );
}
