import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssetCreationRecord, ChangeRecord } from 'dsh-semantic-core';
import { useEffect, useState, type ReactNode } from 'react';
import { ReviewComparison } from './review-comparison.tsx';
import { sameValue } from './review-diff.ts';
import { assetUpdatesPath, type AssetUpdateCheck, type AssetUpdateDetail, type AssetUpdateRequest,
  type KnowledgeProposalDetail, type MetricProposalDetail, type ReviewDecision, type ReviewRequest, type WorkbenchDiagnostic,
} from './review-api.ts';

export const reviewStatus = {
  pending: '待审', applying: '批准待结算', applied: '已批准', rejected: '已拒绝', withdrawn: '已撤回', superseded: '已替代',
};

type ReadState<Value> = { data?: Value; error?: string; refreshing?: boolean };
type ProposalDetail = AssetCreationRecord | AssetUpdateDetail | MetricProposalDetail | KnowledgeProposalDetail;
const proposalSubjects = { asset: '资产', field: '字段', domain: '领域卡', metric: '指标' };
export type { WorkbenchDiagnostic } from './review-api.ts';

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

export function AutomaticReviewDecision({ record }: { record: Pick<ChangeRecord, 'status' | 'review'> }) {
  if (!record.review?.automatic) return null;
  const { policy } = record.review;
  return <p className="sw-review-text">
    {record.status === 'applying' ? '自动批准待结算' : '已自动应用'}
    {policy && <> · 所有者策略 <code>{policy.version}</code>
      {' · '}{policy.configured_by}
      {' · '}<time dateTime={policy.configured_at}>{dateLabel(policy.configured_at)}</time>
    </>}
  </p>;
}

interface ReviewControls {
  saving: boolean;
  setSaving: (saving: boolean) => void;
}

type Candidate = Record<string, unknown>;
export interface ReviewEditorProps {
  value: Candidate;
  update: (value: Candidate) => void;
  disabled: boolean;
  location?: { path: string };
}

function postReview<Value>(path: string, body: ReviewRequest | AssetUpdateRequest, signal?: AbortSignal) {
  return requestWorkbench<Value>(new URL(path, document.baseURI), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
}

function useAssetReviewCheck(id: string, enabled: boolean, draft: Candidate | undefined,
  draftBase: Candidate | undefined, revision: number) {
  const [current, setCurrent] = useState<{
    draft?: Candidate; draftBase?: Candidate; revision: number; result?: AssetUpdateCheck; error?: Error;
  }>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const finish = (result?: AssetUpdateCheck, error?: Error) => {
      if (!controller.signal.aborted) setCurrent({ draft, draftBase, revision, result, error });
    };
    const timer = window.setTimeout(() => {
      void postReview<AssetUpdateCheck>(assetUpdatesPath, { id, decision: 'preflight', candidate: draft, draftBase }, controller.signal)
        .then((result) => finish(result), (error: Error) => finish(undefined, error));
    }, draft ? 300 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [id, enabled, draft, draftBase, revision]);
  return {
    result: current?.result,
    error: current?.error,
    fresh: enabled && current?.draft === draft && current?.draftBase === draftBase && current?.revision === revision,
  };
}

export function ProposalDetails({ path, id, revision, refresh, onOpenSourceSession, onOpenRelated,
  renderContext, renderEditor, ...controls }: ReviewControls & {
  path: string; id: string; revision: number; refresh: () => void;
  onOpenSourceSession: (id: string) => boolean;
  onOpenRelated?: (id: string) => void;
  renderContext?: (record: ProposalDetail) => ReactNode;
  renderEditor?: (props: ReviewEditorProps) => ReactNode;
}) {
  const [decisionError, setDecisionError] = useState<{ status: ProposalDetail['status']; error: Error }>();
  const [editing, setEditing] = useState(false);
  const [location, setLocation] = useState<{ path: string }>();
  const [draft, setDraft] = useState<Candidate>();
  const [draftBase, setDraftBase] = useState<Candidate>();
  const [replacement, setReplacement] = useState<{ before: Candidate; requestId: string; previous?: Candidate }>();
  const detail = useWorkbenchQuery<ProposalDetail>(path, revision, id, true);
  const assetUpdate = path === assetUpdatesPath;
  const checking = assetUpdate && detail.data?.status === 'pending' && !replacement;
  const check = useAssetReviewCheck(id, checking, draft, draftBase, revision);
  const error = detail.error && <p className="sw-error sw-review-text" role="alert">无法读取提案详情。{detail.error}</p>;
  if (!detail.data) return error || <p role="status">正在读取提案详情…</p>;
  const record = detail.data;
  const type = record.document.type;
  const subject = proposalSubjects[type];
  const candidateLabel = record.operation === 'create' ? `新增${subject}候选` : `更新后${subject}候选`;
  const candidate = 'candidate' in record ? record.candidate : record.proposal;
  const before = record.apply?.before ?? (checking || replacement ? check.result?.before : undefined) ?? record.proposal_base;
  const after = record.apply?.after ?? (checking || replacement ? draft ?? check.result?.candidate : undefined) ?? candidate;
  const decisionFailure = decisionError?.status === record.status ? decisionError.error : undefined;
  const checkFailure = checking && check.fresh && check.result && !check.result.ok
    ? { message: '当前候选未通过预检。', diagnostics: check.result.diagnostics } : undefined;
  const preflightConflict = checking && Boolean(decisionFailure);
  const validBasis = checking && check.fresh && check.result?.ok && !preflightConflict ? check.result.basis : undefined;
  const replaceBase = check.result?.before;
  const related = (label: string, relatedId: string) => <p className="sw-review-text">{label}{' '}
    <button type="button" className="sw-change-link" disabled={controls.saving}
      onClick={() => onOpenRelated?.(relatedId)}>{relatedId}</button></p>;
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
      {record.column_patch && <ProposalDocument title="定向列修改" value={{ columns: record.column_patch }} />}
    </>}
    {(!record.apply || record.operation === 'create' || assetUpdate) &&
      <ProposalDocument title={assetUpdate ? '原提案候选' : candidateLabel} value={candidate} />}
  </details>;
  return (
    <>
      {error}
      <h3 className="sw-review-heading">{record.document.id}</h3>
      <section className="sw-review-bar" aria-label="审阅决定">
        <div>
          <p className="sw-review-text">
            {record.status === 'applied' && record.review?.outcome === 'approved_with_edits'
              ? <span className="sw-status" data-status="applied">编辑后批准</span> : <ReviewStatus status={record.status} />}
            {' '}<code>{record.id}</code>
          </p>
          {record.review && <>
            <p className="sw-review-text sw-review-subdued">{record.review.by} · <time dateTime={record.review.at}>{dateLabel(record.review.at)}</time></p>
            <AutomaticReviewDecision record={record} />
            {record.review.note && <p className="sw-review-text">{record.review.note}</p>}
          </>}
          {record.withdrawal && <>
            <p className="sw-review-text sw-review-subdued">{record.withdrawal.by} · <time dateTime={record.withdrawal.at}>
              {dateLabel(record.withdrawal.at)}</time></p>
            {record.withdrawal.note && <p className="sw-review-text">{record.withdrawal.note}</p>}
          </>}
          {record.replaces && related('替代原提案', record.replaces)}
          {record.superseded_by && related('替代提案', record.superseded_by)}
          {checking && <p className="sw-review-text sw-review-subdued" role="status">
            {preflightConflict ? '预检已过期' : !check.fresh ? '正在预检…' : validBasis ? '预检通过'
              : check.error ? '预检请求未完成' : '预检未通过'}
          </p>}
        </div>
        {(record.status === 'pending' || record.status === 'applying') && (
          <ReviewActions key={record.status} path={path} record={record} onSettled={() => {
            setReplacement(undefined); setDraft(undefined); setDraftBase(undefined); setEditing(false); refresh();
          }}
            onError={(error) => setDecisionError(error && { status: record.status, error })}
            assetReview={assetUpdate ? { basis: validBasis, candidate: draft, draftBase, edited: Boolean(check.result?.edited),
              replaceBase, replacement, onReplace: (base) => {
                setReplacement({ before: base, requestId: crypto.randomUUID(), previous: draft });
                setDraft(base);
              }, cancelReplace: () => { setDraft(replacement?.previous); setReplacement(undefined); } } : undefined}
            blocked={Boolean(detail.refreshing || detail.error)} {...controls} />
        )}
      </section>
      <ProposalSource record={record} onOpenSourceSession={onOpenSourceSession} />
      {checking && <div className="sw-review-actions sw-candidate-actions">
        {renderEditor && <Button variant="outline" disabled={controls.saving} onClick={() => setEditing(!editing)}>
          {editing ? '收起候选编辑' : '编辑候选'}
        </Button>}
        {draft && <Button variant="outline" disabled={controls.saving} onClick={() => {
          setDraft(undefined); setDraftBase(undefined); setDecisionError(undefined); refresh();
        }}>放弃候选修改</Button>}
        <Button variant="outline" disabled={controls.saving || detail.refreshing} onClick={() => {
          setDecisionError(undefined); refresh();
        }}>重新预检</Button>
      </div>}
      <ReviewComparison type={type} before={before} after={after} resultLabel={resultLabel}
        documents={documents}
        editor={record.status === 'pending' && (editing || replacement) && renderEditor &&
          <section className="sw-review-candidate" aria-label="编辑审阅候选">
            <h4>{replacement ? '替代提案候选' : '审阅候选'}</h4>
            {renderEditor({ value: after, disabled: controls.saving || (checking && !draft && !check.fresh), location,
              update: (next) => {
                if (!draft && record.column_patch) setDraftBase(after);
                setDraft(next); setDecisionError(undefined);
              } })}
          </section>}
        feedback={reviewFeedback(decisionFailure ?? (checking && check.fresh ? check.error : undefined)) ?? checkFailure}
        focusFeedback={Boolean(decisionFailure)}
        onLocateDiagnostic={checking && renderEditor ? (path) => { setEditing(true); setLocation({ path }); } : undefined} />
      {renderContext?.(record)}
    </>
  );
}

export function ProposalSource({ record, onOpenSourceSession }: {
  record: ChangeRecord; onOpenSourceSession: (id: string) => boolean;
}) {
  const [missingSession, setMissingSession] = useState(false);
  const sourceSession = record.dsh_session_id!;
  return <section className="sw-review-source" aria-label="提案来源">
    <div>
      <h4>提案理由</h4>
      <p className="sw-review-text">{record.rationale}</p>
    </div>
    <div>
      <h4>证据</h4>
      {record.evidence?.length ? (
        <ProposalEvidence evidence={record.evidence} />
      ) : <p className="sw-review-text sw-review-subdued">未提供证据。</p>}
    </div>
    <div>
      <h4>来源会话</h4>
      <p className="sw-review-text"><code>{sourceSession}</code></p>
      <button className="sw-change-link" type="button" onClick={() => setMissingSession(!onOpenSourceSession(sourceSession))}>
        打开来源会话
      </button>
      {missingSession && <p role="status">当前 DSH 无法打开这条来源会话。</p>}
    </div>
  </section>;
}

export function ProposalEvidence({ evidence }: { evidence: NonNullable<ChangeRecord['evidence']> }) {
  const list = <ul className="sw-review-list">
    {evidence.map(({ source, detail, locator, query_ref, query }, index) => {
      const { sql, ...result } = query ?? {};
      return <li key={index} className="sw-review-text">
        <strong>{source}</strong>{locator && <> · <code>{locator}</code></>}
        {detail && <div>{detail}</div>}
        {query && <details className="sw-snapshots">
          <summary>查看 SQL 和结果 · {query_ref} · {query.returned_rows} 行{query.truncated && '（已截断）'}</summary>
          <pre tabIndex={0} className="sw-review-code">{sql}</pre>
          <ProposalDocument title="查询回执" value={result} />
        </details>}
      </li>;
    })}
  </ul>;
  return <>
    {evidence.some(item => item.query) && <p className="sw-review-text sw-review-subdued">
      请核对 SQL 的条件和结果是否支持所述结论。业务规则还需独立依据。
    </p>}
    {list}
  </>;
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

export function ReviewActions({ path, record, onSettled, onError, saving, setSaving, blocked, assetReview, deletionBlocked }: ReviewControls & {
  path: string; record: ChangeRecord; onSettled: () => void; onError: (error: Error | undefined) => void; blocked: boolean;
  deletionBlocked?: boolean;
  assetReview?: { basis?: string; candidate?: Candidate; draftBase?: Candidate; edited: boolean; replaceBase?: Candidate;
    replacement?: { before: Candidate; requestId: string }; onReplace: (base: Candidate) => void; cancelReplace: () => void };
}) {
  const [decision, setDecision] = useState<ReviewDecision | 'withdraw' | 'replace'>();
  const [note, setNote] = useState('');
  const applying = record.status === 'applying';
  const base = assetReview?.replacement?.before;
  const draft = assetReview?.candidate;
  const isReplacement = decision === 'replace';
  const unavailable = saving || blocked;
  const approvalBlocked = deletionBlocked || Boolean(assetReview && !applying && !assetReview.basis);

  async function submit() {
    if (!decision || unavailable || (decision === 'approve' && approvalBlocked)) return;
    const id = record.id;
    let body: ReviewRequest | AssetUpdateRequest;
    if (decision === 'replace') {
      if (!base || !draft || !assetReview?.replacement || !note.trim() || sameValue(base, draft)) return;
      const keys = new Set([...Object.keys(base), ...Object.keys(draft)]);
      const proposal = Object.fromEntries([...keys].filter((key) => !sameValue(base[key], draft[key]))
        .map((key) => [key, draft[key] ?? null]));
      body = { id, decision, proposal, before: base, rationale: note.trim(), requestId: assetReview.replacement.requestId };
    } else {
      body = { id, decision, ...(note.trim() && !applying ? { note: note.trim() } : {}),
        ...(assetReview && decision === 'approve' && !applying
          ? { candidate: draft, draftBase: assetReview.draftBase, basis: assetReview.basis } : {}) };
    }
    setSaving(true);
    onError(undefined);
    try {
      await postReview(path, body);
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
        <Button variant="primary" disabled={unavailable || approvalBlocked} onClick={() => setDecision('approve')}>
          {applying ? '继续批准' : assetReview?.edited ? '编辑后批准' : record.operation === 'delete' ? '批准删除'
            : record.operation === 'update' ? '批准更新' : '批准创建'}
        </Button>
        {!applying && <Button variant="outline" disabled={unavailable} onClick={() => setDecision('reject')}>拒绝提案</Button>}
        {assetReview && !applying && <>
          <Button variant="outline" disabled={unavailable} onClick={() => setDecision('withdraw')}>撤回提案</Button>
          <Button variant="outline" disabled={unavailable || !assetReview.replaceBase} onClick={() => {
            if (!assetReview.replaceBase) return;
            setNote(''); assetReview.onReplace(assetReview.replaceBase); setDecision('replace');
          }}>替代提案</Button>
        </>}
      </div>
    );
  }

  return (
    <div className="sw-review-decision">
      {!applying && (
        <label className="sw-field">
          {isReplacement ? '替代理由' : decision === 'withdraw' ? '撤回原因（可选）' : '审阅意见（可选）'}
          <textarea value={note} onChange={(event) => setNote(event.target.value)} disabled={saving} rows={2} />
        </label>
      )}
      <div className="sw-review-actions">
        <Button variant="primary" disabled={unavailable || (decision === 'approve' && approvalBlocked) ||
          (isReplacement && (!note.trim() || sameValue(base, draft)))} onClick={() => void submit()}>
          {saving ? '正在保存…' : {
            approve: record.operation === 'delete' ? '确认删除' : '确认批准', reject: '确认拒绝', withdraw: '确认撤回', replace: '提交替代提案',
          }[decision]}
        </Button>
        <Button variant="outline" disabled={saving} onClick={() => {
          if (isReplacement) assetReview?.cancelReplace();
          setDecision(undefined);
        }}>取消</Button>
      </div>
    </div>
  );
}
