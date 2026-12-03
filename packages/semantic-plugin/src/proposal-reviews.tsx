import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssetCreationRecord } from 'dsh-semantic-core';
import { useEffect, useState, type CSSProperties } from 'react';
import { AssetDiff } from './asset-diff.tsx';
import type { AssetUpdateDetail, MetricProposalDetail, ReviewDecision, ReviewRequest } from './review-api.ts';

export const reviewStatus = { pending: '待审', applying: '批准待结算', applied: '已批准', rejected: '已拒绝' };
const line = '1px solid var(--sw-border)';
const subdued = 'var(--sw-muted)';
const heading: CSSProperties = { fontSize: '1.15em', fontWeight: 600, margin: '0 0 12px' };
const label: CSSProperties = { fontWeight: 600, margin: '16px 0 4px' };
const text: CSSProperties = { margin: 0, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' };

type ReadState<Value> = { data?: Value; error?: string; refreshing?: boolean };
type ProposalDetail = AssetCreationRecord | AssetUpdateDetail | MetricProposalDetail;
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
    if (preserveData) setState((previous) => ({ data: previous.data, refreshing: true }));
    else setState({});
    void requestWorkbench<Value>(url, { signal: controller.signal }).then(
      (data) => { if (!controller.signal.aborted) setState({ data }); },
      (error: Error) => {
        if (!controller.signal.aborted) {
          setState((previous) => ({ data: preserveData ? previous.data : undefined, error: error.message }));
        }
      },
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

interface ReviewControls {
  saving: boolean;
  setSaving: (saving: boolean) => void;
}

export function ProposalDetails({ path, id, revision, refresh, showAssetDiff = false, onOpenSourceSession, ...controls }: ReviewControls & {
  path: string; id: string; revision: number; refresh: () => void; showAssetDiff?: boolean;
  onOpenSourceSession: (id: string) => boolean;
}) {
  const [missingSession, setMissingSession] = useState(false);
  const detail = useWorkbenchQuery<ProposalDetail>(path, revision, id, true);
  const error = detail.error && <p className="sw-error" role="alert" style={text}>无法读取提案详情。{detail.error}</p>;
  if (!detail.data) return error || <p role="status">正在读取提案详情…</p>;
  const record = detail.data;
  const sourceSession = record.dsh_session_id;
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
      {error}
      <h3 style={{ ...heading, overflowWrap: 'anywhere' }}>{record.document.id}</h3>
      <p style={text}><ReviewStatus status={record.status} /></p>
      <dl style={{ ...text, color: subdued, fontSize: '.86em', marginTop: 10 }}>
        <dt>变更 ID</dt><dd style={text}>{record.id}</dd>
        {sourceSession && <><dt>来源会话</dt><dd style={text}>
          <code>{sourceSession}</code>{' '}
          <button className="sw-change-link" type="button" onClick={() => setMissingSession(!onOpenSourceSession(sourceSession))}>
            打开来源会话
          </button>
          {missingSession && <p role="status">当前 DSH 无法打开这条来源会话。</p>}
        </dd></>}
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
          blocked={Boolean(detail.refreshing || detail.error)} {...controls} />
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

function ReviewActions({ path, record, onSettled, saving, setSaving, blocked }: ReviewControls & {
  path: string; record: ProposalDetail; onSettled: () => void; blocked: boolean;
}) {
  const [decision, setDecision] = useState<ReviewDecision>();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string>();
  const applying = record.status === 'applying';
  const actions: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 16 };

  async function submit() {
    if (!decision || saving || blocked) return;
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
        <Button variant="primary" disabled={saving || blocked} onClick={() => setDecision('approve')}>
          {applying ? '继续批准' : record.operation === 'update' ? '批准更新' : '批准创建'}
        </Button>
        {!applying && <Button variant="outline" disabled={saving || blocked} onClick={() => setDecision('reject')}>拒绝提案</Button>}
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
        <Button variant="primary" disabled={saving || blocked} onClick={() => void submit()}>
          {saving ? '正在保存…' : decision === 'approve' ? '确认批准' : '确认拒绝'}
        </Button>
        <Button variant="outline" disabled={saving} onClick={() => { setDecision(undefined); setError(undefined); }}>取消</Button>
      </div>
    </div>
  );
}
