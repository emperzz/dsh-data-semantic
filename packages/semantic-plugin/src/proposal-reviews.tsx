import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssetCreationRecord } from 'dsh-semantic-core';
import { useEffect, useState, type CSSProperties } from 'react';
import { AssetDiff } from './asset-diff.tsx';
import { readSelection, writeSelection } from './browser-state.ts';
import {
  assetCreationsPath, assetUpdatesPath, metricProposalsPath, type AssetCreationSummary, type AssetUpdateDetail,
  type AssetUpdateSummary, type MetricProposalDetail, type MetricProposalSummary, type ReviewDecision, type ReviewRequest,
} from './review-api.ts';
import { WorkbenchEmpty } from './workbench-empty.tsx';

export const reviewStatus = { pending: '待审', applying: '批准待结算', applied: '已批准', rejected: '已拒绝' };
const priority = { applying: 0, pending: 1, applied: 2, rejected: 2 };
const line = '1px solid var(--sw-border)';
const subdued = 'var(--sw-muted)';
const heading: CSSProperties = { fontSize: '1.15em', fontWeight: 600, margin: '0 0 12px' };
const label: CSSProperties = { fontWeight: 600, margin: '16px 0 4px' };
const text: CSSProperties = { margin: 0, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' };

type ReadState<Value> = (
  { data: Value; error?: never } | { data?: never; error: string } | { data?: never; error?: never }
) & { refreshing?: boolean };
type ProposalSummary = AssetCreationSummary | AssetUpdateSummary | MetricProposalSummary;
type ProposalDetail = AssetCreationRecord | AssetUpdateDetail | MetricProposalDetail;
const panels = {
  asset: { path: assetCreationsPath, title: '资产创建提案', region: '资产创建审阅', list: '创建提案列表' },
  'asset-update': { path: assetUpdatesPath, title: '资产更新提案', region: '资产更新审阅', list: '资产更新提案列表' },
  metric: { path: metricProposalsPath, title: '指标提案', region: '指标提案审阅', list: '指标提案列表' },
};

export interface WorkbenchDiagnostic {
  code?: string;
  source?: string;
  path?: string;
  message: string;
}

export class WorkbenchRequestError extends Error {
  constructor(message: string, readonly diagnostics: WorkbenchDiagnostic[]) { super(message); }
}

export async function requestWorkbench<Value>(url: URL, init?: RequestInit): Promise<Value> {
  const response = await fetch(url, { cache: 'no-store', ...init });
  if (response.ok) return await response.json() as Value;
  const error = await response.json().catch(() => undefined) as {
    message?: string;
    diagnostics?: WorkbenchDiagnostic[];
  } | undefined;
  const details = error?.diagnostics?.map(({ source, path, message }) => [source, path, message].filter(Boolean).join(' ')).join('\n');
  throw new WorkbenchRequestError(details || error?.message || `请求失败（${response.status}）。`, error?.diagnostics ?? []);
}

export function useWorkbenchQuery<Value>(path: string, revision: number, id?: string, preserveData = false) {
  const [state, setState] = useState<ReadState<Value>>({});
  useEffect(() => {
    const controller = new AbortController();
    const url = new URL(path, document.baseURI);
    if (id !== undefined) url.searchParams.set('id', id);
    if (preserveData) setState((previous) => ({ ...previous, refreshing: true }));
    else setState({});
    void requestWorkbench<Value>(url, { signal: controller.signal }).then(
      (data) => { if (!controller.signal.aborted) setState({ data }); },
      (error: Error) => { if (!controller.signal.aborted) setState({ error: error.message }); },
    );
    return () => controller.abort();
  }, [path, id, revision, preserveData]);
  return state;
}

function dateLabel(date: string) {
  return new Date(date).toLocaleString();
}

export function ReviewStatus({ status }: { status: keyof typeof reviewStatus }) {
  return <span className="sw-status" data-status={status}>{reviewStatus[status]}</span>;
}

export function ProposalReviews({ kind, rememberSelection = false, onOpenConversation }: {
  kind: keyof typeof panels; rememberSelection?: boolean; onOpenConversation: () => void;
}) {
  const { path, title, region, list: listLabel } = panels[kind];
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const refresh = () => setRevision((current) => current + 1);
  const [selected, setSelected] = useState(() => rememberSelection ? readSelection(`proposal:${kind}`) : '');
  const list = useWorkbenchQuery<ProposalSummary[]>(path, revision);
  const records = list.data?.toSorted((a, b) =>
    priority[a.status] - priority[b.status] || b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));

  return (
    <section className="sw-page sw-review-workbench" aria-label={region}>
      <header className="sw-page-title">
        <h2>{title}</h2>
        <Button variant="outline" size="sm" disabled={saving} onClick={refresh}>刷新提案</Button>
      </header>
      {list.error && <WorkbenchEmpty title="无法读取提案。" description={list.error} error
        action="重试读取提案" onAction={refresh} disabled={saving} />}
      {!list.error && !records && <p className="sw-loading" role="status">正在读取{title}…</p>}
      {records?.length === 0 && <WorkbenchEmpty title={`暂无${title}。`} description={`在原生会话中提交${title}。`}
        action="打开原生会话" onAction={onOpenConversation} />}
      {!!records?.length && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24, marginTop: 12, alignItems: 'flex-start' }}>
          <ul aria-label={listLabel} style={{ flex: '1 1 225px', listStyle: 'none', margin: 0, padding: 0 }}>
            {records.map((record) => (
              <li key={record.id} style={{ borderBottom: line }}>
                <button type="button" className="sw-row" aria-pressed={selected === record.id} disabled={saving}
                  onClick={() => {
                    setSelected(record.id);
                    if (rememberSelection) writeSelection(`proposal:${kind}`, record.id);
                  }}>
                  <span className="sw-row-title">
                    <strong>{record.document.id}</strong>
                    {selected === record.id && <span className="sw-row-selected" aria-hidden="true">已选</span>}
                  </span>
                  <span>{'operation' in record && (record.operation === 'create' ? '创建 · ' : '更新 · ')}
                    <ReviewStatus status={record.status} /> · <time dateTime={record.created_at}>{dateLabel(record.created_at)}</time>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <section aria-label="提案详情" className="sw-sheet" style={{ flex: '3 1 430px', padding: 16 }}>
            {selected
              ? <ProposalDetails key={selected} path={path} id={selected} revision={revision} refresh={refresh} saving={saving} setSaving={setSaving} />
              : <p style={{ ...text, color: subdued }}>选择一条提案查看详情。</p>}
          </section>
        </div>
      )}
    </section>
  );
}

interface ReviewControls {
  saving: boolean;
  setSaving: (saving: boolean) => void;
}

export function ProposalDetails({ path, id, revision, refresh, showAssetDiff = false, ...controls }: ReviewControls & {
  path: string; id: string; revision: number; refresh: () => void; showAssetDiff?: boolean;
}) {
  const detail = useWorkbenchQuery<ProposalDetail>(path, revision, id, showAssetDiff);
  if (detail.error) return <p className="sw-error" role="alert" style={text}>无法读取提案详情。{detail.error}</p>;
  if (!detail.data) return <p role="status">正在读取提案详情…</p>;
  const record = detail.data;
  const subject = record.document.type === 'metric' ? '指标' : '资产';
  const candidateLabel = record.operation === 'create' ? `新增${subject}候选` : `更新后${subject}候选`;
  const candidate = 'candidate' in record ? record.candidate : record.proposal;
  const documents = <>
    {'candidate' in record && record.operation === 'update' && <>
      <ProposalDocument title="审阅基线" value={record.proposal_base} />
      <ProposalDocument title="提交的更新" value={record.proposal} />
    </>}
    <ProposalDocument title={candidateLabel} value={candidate} />
  </>;
  return (
    <>
      <h3 style={{ ...heading, overflowWrap: 'anywhere' }}>{record.document.id}</h3>
      <p style={text}><ReviewStatus status={record.status} /></p>
      <dl style={{ ...text, color: subdued, fontSize: '.86em', marginTop: 10 }}>
        <dt>变更 ID</dt><dd style={text}>{record.id}</dd>
        {record.dsh_session_id && <><dt>来源会话</dt><dd style={text}>{record.dsh_session_id}</dd></>}
      </dl>
      <h4 style={label}>提案理由</h4>
      <p style={text}>{record.rationale}</p>
      <h4 style={label}>证据</h4>
      {record.evidence?.length ? (
        <ul style={{ margin: 0, paddingInlineStart: 20 }}>
          {record.evidence.map(({ source, detail, locator }, index) => (
            <li key={index} style={text}>
              <strong>{source}</strong>
              {detail && <div>{detail}</div>}
              {locator && <code>{locator}</code>}
            </li>
          ))}
        </ul>
      ) : <p style={{ ...text, color: subdued }}>未提供证据。</p>}
      {showAssetDiff && record.operation === 'update' && record.document.type === 'asset' && record.proposal_base
        ? <>
          <AssetDiff before={record.proposal_base} after={candidate} />
          <details className="sw-snapshots"><summary>审阅基线、提交补丁与完整候选</summary>{documents}</details>
        </>
        : documents}
      {record.review && (
        <>
          <h4 style={label}>审阅记录</h4>
          <p style={text}>{record.review.by} · <time dateTime={record.review.at}>{dateLabel(record.review.at)}</time></p>
          {record.review.note && <p style={text}>{record.review.note}</p>}
        </>
      )}
      {(record.status === 'pending' || record.status === 'applying') && (
        <ReviewActions key={record.status} path={path} record={record} onSettled={refresh}
          refreshing={detail.refreshing ?? false} {...controls} />
      )}
    </>
  );
}

export function ProposalDocument({ title, value }: { title: string; value: Record<string, unknown> }) {
  return (
    <section aria-label={title}>
      <h4 style={label}>{title}</h4>
      <pre tabIndex={0} style={{ ...text, padding: 12, background: 'var(--dsw-alias-markdown-code-block)', maxHeight: '48vh', overflow: 'auto' }}>
        {JSON.stringify(value, null, 2)}
      </pre>
    </section>
  );
}

function ReviewActions({ path, record, onSettled, saving, setSaving, refreshing }: ReviewControls & {
  path: string; record: ProposalDetail; onSettled: () => void; refreshing: boolean;
}) {
  const [decision, setDecision] = useState<ReviewDecision>();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string>();
  const applying = record.status === 'applying';
  const actions: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 16 };

  async function submit() {
    if (!decision || saving || refreshing) return;
    setSaving(true);
    setError(undefined);
    const body: ReviewRequest = { id: record.id, decision, ...(note.trim() && !applying ? { note: note.trim() } : {}) };
    try {
      await requestWorkbench<unknown>(new URL(path, document.baseURI), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      onSettled();
    } catch (error) {
      setError(error instanceof Error ? error.message : '无法保存审阅。');
    } finally {
      setSaving(false);
    }
  }

  if (!decision) {
    return (
      <div style={actions}>
        <Button variant="primary" disabled={saving || refreshing} onClick={() => setDecision('approve')}>
          {applying ? '继续批准' : record.operation === 'update' ? '批准更新' : '批准创建'}
        </Button>
        {!applying && <Button variant="outline" disabled={saving || refreshing} onClick={() => setDecision('reject')}>拒绝提案</Button>}
      </div>
    );
  }

  return (
    <div style={{ marginTop: 16, borderTop: line, paddingTop: 12 }}>
      {!applying && (
        <label className="sw-field">
          审阅意见（可选）
          <textarea value={note} onChange={(event) => setNote(event.target.value)} disabled={saving} rows={2} />
        </label>
      )}
      {error && <p className="sw-error" role="alert" style={text}>{error}</p>}
      <div style={actions}>
        <Button variant="primary" disabled={saving || refreshing} onClick={() => void submit()}>
          {saving ? '正在保存…' : decision === 'approve' ? '确认批准' : '确认拒绝'}
        </Button>
        <Button variant="outline" disabled={saving} onClick={() => { setDecision(undefined); setError(undefined); }}>取消</Button>
      </div>
    </div>
  );
}
