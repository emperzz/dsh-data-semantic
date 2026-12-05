import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { LineageCandidates, LineageDetail, LineagePreview, LineageRequest } from 'dsh-semantic-core';
import { useEffect, useId, useRef, useState } from 'react';
import { ProposalDocument, requestWorkbench, useWorkbenchQuery } from '../../semantic-plugin/src/proposal-reviews.tsx';
import { lineageAttachmentsPath, type ChangeSelection, type WorkbenchDiagnostic } from '../../semantic-plugin/src/review-api.ts';
import { MutationError } from './asset-form.tsx';
import { postObject } from './knowledge-object-form.tsx';

type Preview = Omit<LineagePreview, 'diagnostics'> & { diagnostics: WorkbenchDiagnostic[] };
type Detail = Pick<LineageDetail, 'record'> & Preview;
type Location = LineagePreview['members'][number];
const memberLabels = { pending: '待发布', published: '已发布 · 待结算', conflict: '冲突', applied: '已生效' };
const tones = { pending: 'pending', published: 'applying', conflict: 'rejected', applied: 'applied' };

export function LineageStatus({ status }: { status: 'applying' | 'applied' }) {
  return <span className="sw-status" data-status={status}>{status === 'applying' ? '待恢复' : '已生效'}</span>;
}

export function AssetLineage({ asset, disabled, onUpdated, onOpenChange }: {
  asset: Record<string, unknown>; disabled: boolean; onUpdated: () => void; onOpenChange: (selection: ChangeSelection) => void;
}) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  const id = String(asset.id);
  const upstream: { asset_id?: string; locator?: string; note?: string }[] = Array.isArray(asset.upstream) ? asset.upstream : [];
  return <section className="sw-history" aria-label="资产血缘">
    <h4>资产血缘</h4>
    <h5>上游引用</h5>
    {upstream.length ? <ul className="sw-asset-import-list">{upstream.map(({ asset_id, locator, note }, index) =>
      <li key={index}><code>{asset_id ?? locator}</code> · {asset_id ? '已建档资产' : '物理定位'}{note && <> · {note}</>}</li>
    )}</ul> : <p>暂无上游引用。</p>}
    <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => setOpen(true)}>挂载下游</Button>
    {saved && <p role="status">血缘挂载已结算。</p>}
    {open && <AttachmentDialog id={id} onClose={() => setOpen(false)} onOpenChange={(selection) => {
      setOpen(false);
      onOpenChange(selection);
    }} onSaved={() => {
      setSaved(true);
      setOpen(false);
      onUpdated();
    }} />}
  </section>;
}

function AttachmentDialog({ id, onClose, onSaved, onOpenChange }: {
  id: string; onClose: () => void; onSaved: () => void; onOpenChange: (selection: ChangeSelection) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const confirmHeading = useRef<HTMLHeadingElement>(null);
  const [revision, setRevision] = useState(0);
  const [replacedCandidateId, setReplacedCandidateId] = useState<string>();
  const candidates = useWorkbenchQuery<LineageCandidates>(`${lineageAttachmentsPath}?candidates=1`, revision, id);
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<{ request: LineageRequest; result: Preview }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const [interrupted, setInterrupted] = useState('');
  const data = candidates.data?.id === replacedCandidateId ? undefined : candidates.data;
  useEffect(() => {
    const node = dialog.current;
    const opener = document.activeElement;
    node?.showModal();
    return () => {
      node?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  useEffect(() => { if (preview) confirmHeading.current?.focus(); }, [preview]);

  async function check() {
    if (!data || busy) return;
    const request = { id: data.id, upstreamId: id, upstreamRevision: data.upstreamRevision,
      selected: data.members.flatMap(({ id, path, revision }) => revision && selected.includes(id) ? [{ id, path, revision }] : []) };
    if (!request.selected.length) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await postObject<Preview>(lineageAttachmentsPath, { action: 'preview', request });
      setPreview({ request, result });
    } catch (failure) {
      setError(failure instanceof Error ? failure : new Error('无法预览血缘挂载。'));
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!preview || preview.result.diagnostics.length || busy || interrupted) return;
    setBusy(true);
    setError(undefined);
    try {
      await postObject(lineageAttachmentsPath, { action: 'confirm', request: preview.request });
      onSaved();
    } catch (failure) {
      const url = new URL(lineageAttachmentsPath, document.baseURI);
      url.searchParams.set('id', preview.request.id);
      const detail = await requestWorkbench<Detail>(url).catch(() => undefined);
      if (detail?.record.status === 'applied') onSaved();
      else {
        if (detail?.record.status === 'applying') setInterrupted(detail.record.id);
        setError(failure instanceof Error ? failure : new Error('无法确认血缘挂载。'));
      }
    } finally {
      setBusy(false);
    }
  }

  function reload() {
    setReplacedCandidateId(data?.id);
    setSelected([]);
    setPreview(undefined);
    setError(undefined);
    setRevision((value) => value + 1);
  }

  return <dialog ref={dialog} className="sw-maintenance-dialog" aria-labelledby={title} onCancel={(event) => {
    event.preventDefault();
    if (!busy) onClose();
  }}>
    <h3 id={title}>挂载下游</h3>
    <p>上游资产 <code>{id}</code></p>
    {candidates.error && <p role="alert">{candidates.error}</p>}
    {!data && !candidates.error && <p role="status">正在查找可挂载的下游…</p>}
    {data?.members.length === 0 && <p>没有使用此物理定位的下游。</p>}
    {error && <MutationError error={error} />}
    {preview ? <section aria-label="挂载确认">
      <h4 ref={confirmHeading} tabIndex={-1}>确认所选下游</h4>
      <ul className="sw-asset-import-list">{preview.result.members.map((member) =>
        <li key={member.id}><strong>{member.id}</strong><LineageLocation member={member} /></li>)}</ul>
      <LineageDiagnostics diagnostics={preview.result.diagnostics} />
    </section> : data && data.members.length > 0 && <fieldset disabled={busy}>
      <legend>候选下游</legend>
      <ul className="sw-asset-import-list">{data.members.map((member) =>
        <li key={`${member.file}:${member.path}`}>
          <label>
            <input type="checkbox" disabled={!member.revision} checked={Boolean(member.revision) && selected.includes(member.id)}
              onChange={(event) => setSelected(event.target.checked ? [...selected, member.id] : selected.filter((id) => id !== member.id))} />
            {' '}{member.name || member.id}{member.name && <> · <code>{member.id}</code></>}
          </label>
          <LineageLocation member={member} />
          {member.problem && <p>{member.problem}</p>}
        </li>)}</ul>
    </fieldset>}
    <div className="sw-review-actions">
      {interrupted ? <Button type="button" variant="primary"
        onClick={() => onOpenChange(`lineage-attachment:${interrupted}`)}>打开待恢复记录</Button>
        : preview ? <>
          <Button type="button" variant="primary" disabled={busy || Boolean(error) || preview.result.diagnostics.length > 0}
            onClick={() => void confirm()}>{busy ? '正在发布…' : '确认挂载'}</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => {
            setPreview(undefined);
            setError(undefined);
          }}>返回选择</Button>
        </> : <Button type="button" variant="primary" disabled={busy || !selected.length || !data}
          onClick={() => void check()}>{busy ? '正在预览…' : '预览所选下游'}</Button>}
      {!interrupted && Boolean(error || candidates.error || preview?.result.diagnostics.length) &&
        <Button type="button" variant="outline" disabled={busy} onClick={reload}>重新读取候选</Button>}
      <Button type="button" variant="outline" disabled={busy} onClick={onClose}>关闭</Button>
    </div>
  </dialog>;
}

function LineageLocation({ member }: { member: Omit<Location, 'status'> }) {
  const { file, path, locator, upstreamId } = member;
  return <div className="sw-review-text">
    <div className="sw-review-subdued"><code>{file}</code></div>
    <div><code>{path}</code> · <code>{locator}</code></div>
    <div><code>{path.replace(/locator$/u, 'asset_id')}</code> · <code>{upstreamId}</code></div>
  </div>;
}

function LineageDiagnostics({ diagnostics }: { diagnostics: WorkbenchDiagnostic[] }) {
  if (!diagnostics.length) return null;
  return <section className="sw-review-feedback" role="alert" aria-label="血缘挂载诊断">
    <ul className="sw-asset-import-list">{diagnostics.map(({ source, path, message }, index) =>
      <li key={index}><code>{[source, path].filter(Boolean).join(' · ')}</code><p>{message}</p></li>
    )}</ul>
  </section>;
}

export function LineageHistory({ id, revision, saving, setSaving, onRefresh, onSettled }: {
  id: string; revision: number; saving: boolean; setSaving: (saving: boolean) => void; onRefresh: () => void; onSettled: () => void;
}) {
  const detail = useWorkbenchQuery<Detail>(lineageAttachmentsPath, revision, id, true);
  const [error, setError] = useState<Error>();
  if (!detail.data) return detail.error ? <p role="alert">{detail.error}</p> : <p role="status">正在读取血缘挂载记录…</p>;
  const { record, members, diagnostics } = detail.data;

  async function resume() {
    setSaving(true);
    setError(undefined);
    try {
      await postObject(lineageAttachmentsPath, { action: 'resume', id });
      onSettled();
    } catch (failure) {
      setError(failure instanceof Error ? failure : new Error('无法继续血缘挂载。'));
      onRefresh();
    } finally {
      setSaving(false);
    }
  }

  return <>
    <header className="sw-record-title">
      <div><h3>血缘挂载</h3><code>{record.id}</code></div><LineageStatus status={record.status} />
    </header>
    <p className="sw-review-text">上游 <code>{record.document.id}</code> · {record.proposer} ·
      {' '}<time dateTime={record.created_at}>{new Date(record.created_at).toLocaleString()}</time></p>
    <section aria-label="下游成员">
      <h4>下游成员</h4>
      <ul className="sw-asset-import-list">{members.map((member, index) => {
        const snapshot = record.lineage_attachment.members[index];
        return <li key={member.id}>
          <p><strong>{member.id}</strong>{' '}
            <span className="sw-status" data-status={tones[member.status]}>{memberLabels[member.status]}</span></p>
          <LineageLocation member={member} />
          {snapshot && <details className="sw-snapshots"><summary>查看完整快照</summary>
            <ProposalDocument title="挂载前" value={snapshot.before} />
            <ProposalDocument title="挂载后" value={snapshot.after} />
          </details>}
        </li>;
      })}</ul>
    </section>
    {detail.error && <p role="alert">{detail.error}</p>}
    <LineageDiagnostics diagnostics={diagnostics} />
    {error && <MutationError error={error} />}
    {record.status === 'applying' && <>
      {diagnostics.length > 0 && <p>请按诊断处理分歧，恢复首次确认的文件内容和路径后刷新记录。</p>}
      <Button type="button" variant="primary" disabled={saving || detail.refreshing || Boolean(detail.error || diagnostics.length)}
        onClick={() => void resume()}>{saving ? '正在结算…' : '继续结算'}</Button>
    </>}
  </>;
}
