import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssetImportPreview, ChangeRecord } from 'dsh-semantic-core';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { asString } from '../../semantic-core/src/document.ts';
import { ReviewComparison } from '../../semantic-plugin/src/review-comparison.tsx';
import { sameValue } from '../../semantic-plugin/src/review-diff.ts';
import {
  AutomaticReviewDecision, ProposalDocument, reviewFeedback, ReviewStatus, useWorkbenchQuery,
} from '../../semantic-plugin/src/proposal-reviews.tsx';
import {
  assetBindingsPath, assetImportsPath, type AssetBindingOption, type AssetBindings, type ReviewDecision, type WorkbenchDiagnostic,
} from '../../semantic-plugin/src/review-api.ts';
import { AssetReviewFields } from './asset-form.tsx';
import { postObject } from './knowledge-object-form.tsx';
import { KnowledgeObjectFields, type Values } from './knowledge-object-fields.tsx';

const typeLabels = { asset: '资产', field: '字段', metric: '指标' };
const memberStatus = { pending: '待发布', published: '已发布 · 待结算', conflict: '冲突', applied: '已生效' };
const memberTone = { pending: 'pending', published: 'applying', conflict: 'rejected', applied: 'applied' };
const time = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
type Dependency = AssetImportPreview['dependencies'][number];
type ImportDraft = { asset: Values; fields: Values[]; metrics: Values[] };

export function AssetImportStatus({ status, outcome }: { status: ChangeRecord['status']; outcome?: NonNullable<ChangeRecord['review']>['outcome'] }) {
  return status === 'applying' ? <span className="sw-status" data-status={status}>待恢复</span>
    : status === 'applied' && outcome === 'approved_with_edits'
      ? <span className="sw-status" data-status={status}>编辑后批准</span> : <ReviewStatus status={status} />;
}

export function AssetImportDetails({ id, revision, saving, setSaving, onRefresh, onSettled, onOpenSourceSession }: {
  id: string; revision: number; saving: boolean; setSaving: (value: boolean) => void;
  onRefresh: () => void; onSettled: () => void; onOpenSourceSession: (id: string) => boolean;
}) {
  const detail = useWorkbenchQuery<AssetImportPreview>(assetImportsPath, revision, id, true);
  const [error, setError] = useState<Error>();
  const [missingSession, setMissingSession] = useState(false);
  const [draft, setDraft] = useState<ImportDraft>();
  const [editedPreview, setEditedPreview] = useState<AssetImportPreview>();
  const [previewing, setPreviewing] = useState(false);
  const readError = detail.error && <p className="sw-error sw-review-text" role="alert">无法读取资产依赖包。{detail.error}</p>;
  if (!detail.data) return readError || <p role="status">正在读取资产依赖包…</p>;
  const editing = detail.data.record.status === 'pending' && Boolean(draft);
  const preview = editing && editedPreview ? editedPreview : detail.data;
  const { record, diagnostics, dependencies, members } = preview;
  const asset = preview.plan?.asset ?? record.apply?.after ?? record.proposal;
  const fields = preview.plan?.fields ?? record.apply?.fields_after ?? record.import_fields ?? [];
  const metrics = preview.plan?.metrics ?? record.apply?.metrics_after ?? record.import_metrics ?? [];
  const planVisible = !editing || preview.plan !== undefined;
  const showOriginal = editing || record.review?.outcome === 'approved_with_edits';
  const source = record.dsh_session_id;
  const legacy = record.workflow !== 'asset-dependency-import';
  const failure = reviewFeedback(error);
  const changedDependencies = dependencies.filter(dependencyChanged);
  const grain = asString(asset?.grain);
  const grainColumns = Array.isArray(asset?.grain_columns)
    ? asset.grain_columns.filter(Array.isArray).map((group) => group.join('、')) : [];
  const assetSnapshot = asset && <details className="sw-snapshots">
    <summary>完整资产定义</summary>
    <ProposalDocument title={record.apply ? '资产结算快照' : '资产候选'} value={asset} />
  </details>;

  function edit(next?: ImportDraft) {
    setDraft(next);
    setEditedPreview(undefined);
    setError(undefined);
  }

  async function previewEdits() {
    if (!draft) return;
    setPreviewing(true);
    setError(undefined);
    try {
      setEditedPreview(await postObject<AssetImportPreview>(assetImportsPath, { action: 'preview', id, candidate: draft }));
    } catch (reason) {
      setEditedPreview(undefined);
      setError(reason instanceof Error ? reason : new Error('无法预览修正方案。'));
      onRefresh();
    } finally {
      setPreviewing(false);
    }
  }

  async function decide(decision: ReviewDecision, note?: string, confirmation?: string) {
    setSaving(true);
    setError(undefined);
    try {
      await postObject<ChangeRecord>(assetImportsPath, {
        id, decision, ...(note && { note }), ...(confirmation && { confirmation }),
        ...(editing && decision === 'approve' && { candidate: draft }),
      });
      onSettled();
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error('无法保存审阅。'));
      setEditedPreview(undefined);
      onRefresh();
    } finally {
      setSaving(false);
    }
  }

  return <>
    {readError}
    <h3 className="sw-review-heading">资产依赖包</h3>
    <section className="sw-review-bar" aria-label="依赖包记录">
      <div>
        <p className="sw-review-text"><AssetImportStatus status={record.status} outcome={record.review?.outcome} /> <code>{record.document.id}</code></p>
        <p className="sw-review-text sw-review-subdued">{record.proposer} · <time dateTime={record.created_at}>{time.format(new Date(record.created_at))}</time></p>
        {record.rationale && <p className="sw-review-text">{record.rationale}</p>}
        {record.review && <>
          <p className="sw-review-text sw-review-subdued">审阅人 {record.review.by} · <time dateTime={record.review.at}>{time.format(new Date(record.review.at))}</time></p>
          <AutomaticReviewDecision record={record} />
          {record.review.note && <p className="sw-review-text">{record.review.note}</p>}
        </>}
      </div>
      <code>{record.id}</code>
    </section>
    {legacy ? <>
      {assetSnapshot}
      {fields.map((field) => <ProposalDocument key={asString(field.id)} title={asString(field.name)} value={field} />)}
      {metrics.map((metric) => <ProposalDocument key={metric.id} title={metric.name} value={{ ...metric }} />)}
    </> : <>
      {(record.evidence?.length || source) ? <section className="sw-review-source" aria-label="提案来源">
        {record.evidence?.length ? <div>
          <h4>证据</h4>
          <ul className="sw-review-list">{record.evidence.map(({ source, locator, detail }, index) => <li key={index} className="sw-review-text">
            <strong>{source}</strong>{locator && <> · <code>{locator}</code></>}
            {detail && <div>{detail}</div>}
          </li>)}</ul>
        </div> : null}
        {source && <div>
          <h4>来源会话</h4>
          <p className="sw-review-text"><code>{source}</code></p>
          <button className="sw-change-link" type="button" disabled={saving} onClick={() => setMissingSession(!onOpenSourceSession(source))}>
            打开来源会话
          </button>
          {missingSession && <p role="status">当前 DSH 无法打开这条来源会话。</p>}
        </div>}
      </section> : null}

      {showOriginal && <OriginalImport record={record} />}
      {editing && draft ? <>
        <ImportEditor draft={draft} onChange={edit} revision={revision} disabled={saving || previewing} />
        <div className="sw-review-actions">
          <Button type="button" variant="primary" disabled={saving || previewing} onClick={() => void previewEdits()}>
            {previewing ? '正在预览…' : '预览修正方案'}
          </Button>
          <Button type="button" variant="outline" disabled={saving || previewing} onClick={() => edit()}>取消编辑</Button>
        </div>
      </> : record.status === 'pending' && record.proposal && <div className="sw-review-actions">
        <Button type="button" variant="outline" disabled={saving || detail.refreshing}
          onClick={() => edit({ asset: record.proposal!, fields: record.import_fields ?? [],
            metrics: (record.import_metrics ?? []).map((metric) => ({ ...metric })) })}>编辑联合包</Button>
      </div>}
      {showOriginal && planVisible && asset && record.proposal && (preview.plan || record.apply) && <ImportDifferences
        record={record} plan={{ asset, fields, metrics: metrics.map((metric) => ({ ...metric })) }} />}

      <div className="sw-review-comparison">
        <div className="sw-review-grid">
          {planVisible && <div className="sw-review-inspector sw-asset-import">
            <section aria-label="目标资产">
              <h4>目标资产</h4>
              <p className="sw-review-text">
                {asString(asset?.display_name) && <><strong>{asString(asset?.display_name)}</strong>{' '}</>}
                <code>{record.document.id}</code>
              </p>
              <p className="sw-review-text sw-review-subdued">
                粒度 {[grain, ...grainColumns].filter(Boolean).join(' · ') || '未登记粒度'}
              </p>
              {assetSnapshot}
            </section>
            <NewMembers type="field" documents={fields} />
            <NewMembers type="metric" documents={metrics.map((metric) => ({ ...metric }))} />
            {Boolean(preview.removed?.length) && <section aria-label="移出的草稿">
              <h4>移出的草稿</h4>
              <ul className="sw-asset-import-list">{preview.removed?.map(({ type, id, name }) =>
                <li key={`${type}:${id}`}>{typeLabels[type]} <strong>{name}</strong> <code>{id}</code></li>)}</ul>
            </section>}
          </div>}
          <div className="sw-review-inspector sw-asset-import">
            {planVisible && <section aria-label="复用的依赖">
              <h4>复用的依赖</h4>
              {dependencies.length ? <DependencyList dependencies={dependencies} showFingerprints={!preview.confirmation}
                edited={showOriginal} />
                : <p className="sw-review-text sw-review-subdued">该包没有复用已有定义。</p>}
            </section>}
            {(!editing || editedPreview) && diagnostics.length > 0 ? <ImportDiagnostics
              message={record.status === 'applying' ? '结算遇到冲突。' : '当前包无法批准。'} diagnostics={diagnostics} />
              : failure && <ImportDiagnostics message={failure.diagnostics.length ? '无法保存审阅。' : failure.message} diagnostics={failure.diagnostics} />}
            {planVisible && (record.status === 'pending' || record.status === 'applying') && <ImportDecision key={`${record.status}:${editing}`}
              preview={preview} changedDependencies={changedDependencies} saving={saving}
              edited={editing} unavailable={Boolean(detail.refreshing || detail.error || previewing)}
              onRefresh={editing ? () => void previewEdits() : onRefresh} onDecide={decide} />}
            {members.length > 0 && <section aria-label="成员结算">
              <h4>成员结算</h4>
              <ul className="sw-asset-import-list">{members.map(({ type, id, status, path }) => {
                const name = type === 'asset' ? asString(asset?.display_name)
                  : asString((type === 'field' ? fields : metrics).find((member) => member.id === id)?.name);
                return <li key={`${type}:${id}`}>
                  <p className="sw-review-text">{typeLabels[type]} <strong>{name || id}</strong>
                    {' '}<span className="sw-status" data-status={memberTone[status]}>{memberStatus[status]}</span></p>
                  <code className="sw-review-subdued">{path}</code>
                </li>;
              })}</ul>
            </section>}
          </div>
        </div>
      </div>
    </>}
  </>;
}

function ImportEditor({ draft, onChange, revision, disabled }: {
  draft: ImportDraft; onChange: (draft: ImportDraft) => void; revision: number; disabled: boolean;
}) {
  const published = useWorkbenchQuery<AssetBindings>(assetBindingsPath, revision, undefined, true);
  function options(members: Values[], catalog?: AssetBindingOption[]) {
    const drafts = members.map(({ id, name }) => ({ id: asString(id), name: asString(name) || asString(id), usable: true, draft: true }));
    const ids = new Set(drafts.map(({ id }) => id));
    return [...drafts, ...(catalog ?? []).filter(({ id }) => !ids.has(id)).map((item) => ({ ...item, draft: false }))];
  }
  const fields = options(draft.fields, published.data?.fields);
  const metrics = options(draft.metrics, published.data?.metrics);
  const references = (entries: AssetBindingOption[]) => entries.filter(({ usable }) => usable)
    .map(({ id, name, draft }) => ({ id, name: `${name} · ${draft ? '包内草稿' : '已发布'}` }));
  return <fieldset className="sw-form-fields" disabled={disabled}>
    <legend>修正联合包</legend>
    <AssetReviewFields value={draft.asset} disabled={disabled} update={(asset) => onChange({ ...draft, asset })}
      bindings={{ data: { fields, metrics }, error: published.error }} />
    {(['fields', 'metrics'] as const).flatMap((group) => draft[group].map((member, index) => {
      const kind = group === 'fields' ? 'field' : 'metric';
      return <details className="sw-edit-section" key={`${kind}:${asString(member.id)}`}>
        <summary>包内{typeLabels[kind]} · <strong>{asString(member.name) || asString(member.id)}</strong></summary>
        <div className="sw-form-section">
          <KnowledgeObjectFields kind={kind} values={member} fixedMetricType
            fields={references(fields)} metrics={references(metrics.filter(({ id }) => id !== member.id))}
            update={(value) => onChange({ ...draft, [group]: draft[group].map((item, i) => i === index ? value : item) })} />
        </div>
      </details>;
    }))}
  </fieldset>;
}

function OriginalImport({ record }: { record: ChangeRecord }) {
  return <details className="sw-snapshots">
    <summary>原始提交</summary>
    {record.proposal && <ProposalDocument title="原始资产" value={record.proposal} />}
    {record.import_fields?.map((field) => <ProposalDocument key={asString(field.id)} title={`原始字段 · ${asString(field.name)}`} value={field} />)}
    {record.import_metrics?.map((metric) => <ProposalDocument key={metric.id} title={`原始指标 · ${metric.name}`} value={{ ...metric }} />)}
  </details>;
}

function ImportDifferences({ record, plan }: { record: ChangeRecord; plan: ImportDraft }) {
  const changes = [
    { type: 'asset' as const, before: record.proposal, after: plan.asset, name: record.document.id },
    ...plan.fields.map((after) => ({ type: 'field' as const, before: record.import_fields?.find(({ id }) => id === after.id),
      after, name: asString(after.name) })),
    ...plan.metrics.map((after) => ({ type: 'metric' as const, before: record.import_metrics?.find(({ id }) => id === after.id),
      after, name: asString(after.name) })),
  ].filter(({ before, after }) => !sameValue(before, after));
  if (!changes.length) return null;
  const label = record.apply ? '批准快照' : '修正候选';
  return <section aria-label="审阅修正差异" className="sw-asset-import">
    <h4>审阅修正差异</h4>
    {changes.map(({ type, before, after, name }) => <details className="sw-snapshots" key={`${type}:${asString(after.id)}`}>
      <summary>{typeLabels[type]} · {name}</summary>
      <ReviewComparison type={type} before={before && { ...before }} after={after} resultLabel={label}
        documents={<ProposalDocument title={label} value={after} />} />
    </details>)}
  </section>;
}

function NewMembers({ type, documents }: { type: 'field' | 'metric'; documents: Record<string, unknown>[] }) {
  const label = typeLabels[type];
  const title = `拟新增${label}`;
  return <section aria-label={title}>
    <h4>{title}</h4>
    {documents.length ? documents.map((value) => <details key={asString(value.id)} className="sw-snapshots">
      <summary><strong>{asString(value.name)}</strong> <code>{asString(value.id)}</code></summary>
      <ProposalDocument title={`完整${label}定义`} value={value} />
    </details>) : <p className="sw-review-text sw-review-subdued">该包没有新增{label}。</p>}
  </section>;
}

function dependencyChanged({ before, current }: Dependency) {
  return before?.hash !== current?.hash || before?.name !== current?.name;
}

function DependencyList({ dependencies, showFingerprints, edited }: {
  dependencies: Dependency[]; showFingerprints: boolean; edited?: boolean;
}) {
  return <ul className="sw-asset-import-list">{dependencies.map(({ before, current, definition }) => {
    const dependency = current ?? before;
    if (!dependency) return null;
    const changed = dependencyChanged({ before, current });
    return <li key={`${dependency.type}:${dependency.id}`}>
      <p className="sw-review-text">{typeLabels[dependency.type]} <strong>{dependency.name}</strong>
        {changed && <> <span className="sw-status" data-status="applying">
          {!before ? '新增复用依赖' : !current ? edited ? '移出复用计划' : '当前依赖缺失' : '定义已变化'}
        </span></>}
      </p>
      <code className="sw-review-subdued">{dependency.id}</code>
      {changed && showFingerprints && <dl className="sw-asset-import-fingerprints">
        {before && <><dt>提案时</dt><dd>{before.name !== dependency.name && <span>{before.name} </span>}<code>{before.hash}</code></dd></>}
        {current && <><dt>当前</dt><dd><code>{current.hash}</code></dd></>}
      </dl>}
      {definition && <details className="sw-snapshots">
        <summary>查看当前{typeLabels[dependency.type]}定义</summary>
        <ProposalDocument title={`当前${typeLabels[dependency.type]}定义`} value={definition} />
      </details>}
    </li>;
  })}</ul>;
}

function ImportDiagnostics({ message, diagnostics }: { message: string; diagnostics: WorkbenchDiagnostic[] }) {
  return <section className="sw-review-feedback" aria-label="资产依赖包诊断" role="alert">
    <p className="sw-review-text">{message}</p>
    {diagnostics.length > 0 && <ul className="sw-asset-import-list">{diagnostics.map(({ code, source, path, message }, index) =>
      <li key={index} className="sw-review-text">
        {code && <><code>{code}</code>{' '}</>}
        {message}
        {(source || path) && <div className="sw-review-subdued"><code>{[source, path].filter(Boolean).join(' · ')}</code></div>}
      </li>)}</ul>}
  </section>;
}

function ImportDecision({ preview, changedDependencies, saving, unavailable, edited, onRefresh, onDecide }: {
  preview: AssetImportPreview; changedDependencies: Dependency[]; saving: boolean; unavailable: boolean;
  edited: boolean;
  onRefresh: () => void; onDecide: (decision: ReviewDecision, note?: string, confirmation?: string) => Promise<void>;
}) {
  const [decision, setDecision] = useState<ReviewDecision>();
  const [previous, setPrevious] = useState<AssetImportPreview>();
  const [confirmed, setConfirmed] = useState<string>();
  const [note, setNote] = useState('');
  const formEntry = useRef<HTMLInputElement>(null);
  const noteField = useRef<HTMLTextAreaElement>(null);
  const choice = useRef<HTMLButtonElement>(null);
  const restoreChoice = useRef(false);
  const title = useId();
  const { record, confirmation, diagnostics } = preview;
  const applying = record.status === 'applying';
  const approve = decision === 'approve';
  const needsConfirmation = approve && Boolean(confirmation);
  const refreshing = approve && previous === preview;
  const blocked = saving || unavailable;
  const cannotApprove = diagnostics.length > 0;
  const cannotConfirm = blocked || (approve && (refreshing || cannotApprove || (needsConfirmation && confirmed !== confirmation)));

  useLayoutEffect(() => {
    if (decision && !refreshing) (formEntry.current ?? noteField.current)?.focus();
    if (!decision && restoreChoice.current) {
      choice.current?.focus();
      restoreChoice.current = false;
    }
  }, [decision, refreshing]);

  function choose(next: ReviewDecision) {
    setDecision(next);
    setConfirmed(undefined);
    if (next === 'approve') {
      setPrevious(preview);
      onRefresh();
    }
  }

  return <section aria-labelledby={title}>
    <h4 id={title}>审阅决定</h4>
    {applying ? <>
      <p className="sw-review-text">待恢复。继续结算将沿用首次批准的决定和成员快照。</p>
      <div className="sw-review-actions">
        <Button type="button" variant="primary" disabled={blocked} onClick={() => void onDecide('approve')}>
          {saving ? '正在结算…' : '继续结算'}
        </Button>
      </div>
    </> : !decision ? <div className="sw-review-actions">
      <Button ref={cannotApprove ? undefined : choice} type="button" variant="primary"
        disabled={blocked || cannotApprove} onClick={() => choose('approve')}>{edited ? '批准修正方案' : '批准建档'}</Button>
      {!edited && <Button ref={cannotApprove ? choice : undefined} type="button" variant="outline"
        disabled={blocked} onClick={() => choose('reject')}>拒绝提案</Button>}
    </div> : <div className="sw-asset-import-form">
      {approve && refreshing && !unavailable && <p className="sw-review-text" role="status">正在读取最新依赖…</p>}
      {needsConfirmation && confirmation && !refreshing && <div className="sw-asset-import-confirm">
        <h5>{edited ? '修正方案确认' : '依赖变化确认'}</h5>
        <p className="sw-review-text">{edited ? '请核对修正后的资产、发布成员与复用依赖。'
          : '以下依赖在提案提交后发生变化。请核对当前定义后批准。'}</p>
        {changedDependencies.length > 0 && <DependencyList dependencies={changedDependencies} showFingerprints edited={edited} />}
        <label>
          <input ref={formEntry} type="checkbox" checked={confirmed === confirmation} disabled={blocked || cannotApprove}
            onChange={(event) => setConfirmed(event.target.checked ? confirmation : undefined)} />
          {' '}{edited ? '已核对修正方案' : '已核对上述依赖变化'}
        </label>
      </div>}
      <label className="sw-field">审阅意见（可选）
        <textarea ref={noteField} value={note} onChange={(event) => setNote(event.target.value)} disabled={saving} rows={2} />
      </label>
      <div className="sw-review-actions">
        <Button type="button" variant="primary" disabled={cannotConfirm}
          onClick={() => void onDecide(decision, note.trim(), approve ? confirmation : undefined)}>
          {saving ? '正在保存…' : approve ? '确认批准' : '确认拒绝'}
        </Button>
        <Button type="button" variant="outline" disabled={saving} onClick={() => {
          restoreChoice.current = true;
          setDecision(undefined);
        }}>返回预览</Button>
      </div>
    </div>}
  </section>;
}
