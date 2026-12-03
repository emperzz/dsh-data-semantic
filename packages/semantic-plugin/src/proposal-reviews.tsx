import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssetCreationRecord } from 'dsh-semantic-core';
import { useEffect, useState, type ReactNode } from 'react';
import { ReviewComparison } from './review-comparison.tsx';
import type { AssetUpdateDetail, KnowledgeProposalDetail, MetricProposalDetail, ReviewDecision, ReviewRequest } from './review-api.ts';

export const reviewStatus = { pending: '待审', applying: '批准待结算', applied: '已批准', rejected: '已拒绝' };

type ReadState<Value> = { data?: Value; error?: string; refreshing?: boolean };
type ProposalDetail = AssetCreationRecord | AssetUpdateDetail | MetricProposalDetail | KnowledgeProposalDetail;
const proposalSubjects = { asset: '资产', field: '字段', domain: '领域卡', metric: '指标' };
export interface WorkbenchDiagnostic {
  code?: string;
  source?: string;
  path?: string;
  candidate?: boolean;
  message: string;
}

export class WorkbenchRequestError extends Error {
  constructor(message: string, readonly diagnostics: WorkbenchDiagnostic[]) { super(message); }
}

export function reviewFeedback(error: Error | undefined) {
  return error && { message: error.message, diagnostics: error instanceof WorkbenchRequestError ? error.diagnostics : [] };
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
    if (!path) { setState({}); return; }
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

export function ProposalDetails({ path, id, revision, refresh, onOpenSourceSession, renderContext, ...controls }: ReviewControls & {
  path: string; id: string; revision: number; refresh: () => void;
  onOpenSourceSession: (id: string) => boolean;
  renderContext?: (record: ProposalDetail) => ReactNode;
}) {
  const [missingSession, setMissingSession] = useState(false);
  const [decisionError, setDecisionError] = useState<{ status: ProposalDetail['status']; error: Error }>();
  const detail = useWorkbenchQuery<ProposalDetail>(path, revision, id, true);
  const error = detail.error && <p className="sw-error sw-review-text" role="alert">无法读取提案详情。{detail.error}</p>;
  if (!detail.data) return error || <p role="status">正在读取提案详情…</p>;
  const record = detail.data;
  const sourceSession = record.dsh_session_id;
  const type = record.document.type;
  const subject = proposalSubjects[type];
  const candidateLabel = record.operation === 'create' ? `新增${subject}候选` : `更新后${subject}候选`;
  const candidate = 'candidate' in record ? record.candidate : record.proposal;
  const before = record.apply?.before ?? record.proposal_base;
  const after = record.apply?.after ?? candidate;
  const resultLabel = record.status === 'applied' && record.apply ? '发布结果'
    : record.status === 'applying' ? '待结算快照' : '审阅候选';
  const documents = <details className="sw-snapshots">
    <summary>{record.apply ? '完整快照与原提案' : record.operation === 'update'
      ? '审阅基线、提交补丁与完整候选' : '完整候选'}</summary>
    {record.apply?.before && <ProposalDocument title="发布前快照" value={record.apply.before} />}
    {record.apply && <ProposalDocument title={resultLabel} value={record.apply.after} />}
    {record.proposal_base && <>
      <ProposalDocument title="审阅基线" value={record.proposal_base} />
      {record.proposal && <ProposalDocument title="提交的更新" value={record.proposal} />}
    </>}
    {(!record.apply || record.operation === 'create') && <ProposalDocument title={candidateLabel} value={candidate} />}
  </details>;
  const source = <section className="sw-review-source" aria-label="提案来源">
    <div>
      <h4>提案理由</h4>
      <p className="sw-review-text">{record.rationale}</p>
    </div>
    <div>
      <h4>证据</h4>
      {record.evidence?.length ? (
        <ul className="sw-review-list">
          {record.evidence.map(({ source, detail, locator }, index) => (
            <li key={index} className="sw-review-text">
              <strong>{source}</strong>{locator && <> · <code>{locator}</code></>}
              {detail && <div>{detail}</div>}
            </li>
          ))}
        </ul>
      ) : <p className="sw-review-text sw-review-subdued">未提供证据。</p>}
    </div>
    <div>
      <h4>来源会话</h4>
      {sourceSession ? <>
        <p className="sw-review-text"><code>{sourceSession}</code></p>
        <button className="sw-change-link" type="button" onClick={() => setMissingSession(!onOpenSourceSession(sourceSession))}>
          打开来源会话
        </button>
        {missingSession && <p role="status">当前 DSH 无法打开这条来源会话。</p>}
      </> : <p className="sw-review-text sw-review-subdued">来源会话未记录。</p>}
    </div>
  </section>;
  return (
    <>
      {error}
      <h3 className="sw-review-heading">{record.document.id}</h3>
      <section className="sw-review-bar" aria-label="审阅决定">
        <div>
          <p className="sw-review-text"><ReviewStatus status={record.status} /> <code>{record.id}</code></p>
          {record.review && <>
            <p className="sw-review-text sw-review-subdued">{record.review.by} · <time dateTime={record.review.at}>{dateLabel(record.review.at)}</time></p>
            {record.review.note && <p className="sw-review-text">{record.review.note}</p>}
          </>}
        </div>
        {(record.status === 'pending' || record.status === 'applying') && (
          <ReviewActions key={record.status} path={path} record={record} onSettled={refresh}
            onError={(error) => setDecisionError(error && { status: record.status, error })}
            blocked={Boolean(detail.refreshing || detail.error)} {...controls} />
        )}
      </section>
      {source}
      <ReviewComparison type={type} before={before} after={after} resultLabel={resultLabel}
        documents={documents}
        feedback={reviewFeedback(decisionError?.status === record.status ? decisionError.error : undefined)} />
      {renderContext?.(record)}
    </>
  );
}

export function ProposalDocument({ title, value }: { title: string; value: Record<string, unknown> }) {
  return (
    <section aria-label={title}>
      <h4 className="sw-review-label">{title}</h4>
      <pre tabIndex={0} className="sw-review-code">
        {JSON.stringify(value, null, 2)}
      </pre>
    </section>
  );
}

function ReviewActions({ path, record, onSettled, onError, saving, setSaving, blocked }: ReviewControls & {
  path: string; record: ProposalDetail; onSettled: () => void; onError: (error: Error | undefined) => void; blocked: boolean;
}) {
  const [decision, setDecision] = useState<ReviewDecision>();
  const [note, setNote] = useState('');
  const applying = record.status === 'applying';

  async function submit() {
    if (!decision || saving || blocked) return;
    setSaving(true);
    onError(undefined);
    const body: ReviewRequest = { id: record.id, decision, ...(note.trim() && !applying ? { note: note.trim() } : {}) };
    try {
      await requestWorkbench<unknown>(new URL(path, document.baseURI), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      onSettled();
    } catch (error) {
      onError(error instanceof Error ? error : new Error('无法保存审阅。'));
    } finally {
      setSaving(false);
    }
  }

  if (!decision) {
    return (
      <div className="sw-review-actions">
        <Button variant="primary" disabled={saving || blocked} onClick={() => setDecision('approve')}>
          {applying ? '继续批准' : record.operation === 'update' ? '批准更新' : '批准创建'}
        </Button>
        {!applying && <Button variant="outline" disabled={saving || blocked} onClick={() => setDecision('reject')}>拒绝提案</Button>}
      </div>
    );
  }

  return (
    <div className="sw-review-decision">
      {!applying && (
        <label className="sw-field">
          审阅意见（可选）
          <textarea value={note} onChange={(event) => setNote(event.target.value)} disabled={saving} rows={2} />
        </label>
      )}
      <div className="sw-review-actions">
        <Button variant="primary" disabled={saving || blocked} onClick={() => void submit()}>
          {saving ? '正在保存…' : decision === 'approve' ? '确认批准' : '确认拒绝'}
        </Button>
        <Button variant="outline" disabled={saving} onClick={() => setDecision(undefined)}>取消</Button>
      </div>
    </div>
  );
}
