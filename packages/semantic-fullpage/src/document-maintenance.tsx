import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { MaintenancePreview, MaintenanceRecord, MaintenanceRequest } from 'dsh-semantic-core';
import { useEffect, useRef, useState } from 'react';
import { requestWorkbench, useWorkbenchQuery } from '../../semantic-plugin/src/proposal-reviews.tsx';
import { changesPath, maintenancePath, type ChangeSelection } from '../../semantic-plugin/src/review-api.ts';
import { postObject } from './knowledge-object-form.tsx';

export function MaintenanceActions({ kind, item, label, disabled, onSettled, onOpenChange }: {
  kind: MaintenanceRequest['kind']; item: Record<string, unknown>; label: string; disabled?: boolean;
  onSettled: (record: MaintenanceRecord) => void; onOpenChange: (selection: ChangeSelection) => void;
}) {
  const [operation, setOperation] = useState<'delete' | 'rename'>();
  return <>
    {kind === 'asset' && <Button type="button" variant="outline" size="sm" disabled={disabled}
      onClick={() => setOperation('rename')}>改名资产</Button>}
    <Button className="sw-danger-action" type="button" variant="outline" size="sm" disabled={disabled}
      onClick={() => setOperation('delete')}>删除{label}</Button>
    {operation && <Confirmation item={item} kind={kind} label={label} rename={operation === 'rename'}
      onClose={() => setOperation(undefined)} onOpenChange={onOpenChange} onSettled={(record) => {
        setOperation(undefined);
        onSettled(record);
      }} />}
  </>;
}

function Confirmation({ item, kind, label, rename, onClose, onSettled, onOpenChange }: {
  item: Record<string, unknown>; kind: MaintenanceRequest['kind']; label: string; rename: boolean; onClose: () => void;
  onSettled: (record: MaintenanceRecord) => void; onOpenChange: (selection: ChangeSelection) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [database, setDatabase] = useState(String(item.database ?? ''));
  const [tableName, setTableName] = useState(String(item.table_name ?? ''));
  const [checked, setChecked] = useState<MaintenanceRequest['target']>();
  const [reason, setReason] = useState('');
  const [revision, refresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [interrupted, setInterrupted] = useState('');
  const opener = useRef<HTMLElement | null>(null);
  const documentId = String(item.id);
  const params = new URLSearchParams({ kind, documentId });
  if (checked) {
    params.set('database', checked.database);
    params.set('tableName', checked.tableName);
  }
  const preview = useWorkbenchQuery<MaintenancePreview>(rename && !checked ? '' : `${maintenancePath}?${params}`, revision);
  const title = rename ? '改名资产' : `删除${label}`;
  useEffect(() => {
    const node = dialog.current;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    node?.showModal();
    cancel.current?.focus();
    return () => {
      node?.close();
      if (opener.current?.isConnected) opener.current.focus();
    };
  }, []);

  function check() {
    setError('');
    if (rename) setChecked({ database: database.trim(), tableName: tableName.trim() });
    refresh((value) => value + 1);
  }

  async function confirm() {
    const data = preview.data;
    if (!data || saving || interrupted || (rename && !checked)) return;
    setSaving(true);
    setError('');
    try {
      const result = await postObject<MaintenanceRecord>(maintenancePath, { kind, documentId, id: data.id,
        revision: data.revision, target: checked, ...(rename ? {} : { reason: reason.trim() }) });
      onSettled(result);
    } catch (failure) {
      const url = new URL(changesPath, document.baseURI);
      url.searchParams.set('id', data.id);
      const record = await requestWorkbench<MaintenanceRecord>(url).catch(() => undefined);
      if (record?.status === 'applied' && record.workflow === 'document-maintenance') onSettled(record);
      else {
        setError(failure instanceof Error ? failure.message : '操作失败。');
        if (record?.status === 'applying' && record.workflow === 'document-maintenance') setInterrupted(data.id);
      }
    } finally {
      setSaving(false);
    }
  }

  return <dialog ref={dialog} className="sw-maintenance-dialog" aria-label={title} onCancel={(event) => {
    event.preventDefault();
    if (!saving) onClose();
  }}>
    <h3 className="sw-review-heading">{title}</h3>
    <p>{label} <code>{documentId}</code></p>
    {rename ? <>
      <label className="sw-field">目标数据库
        <input value={database} disabled={saving || !!interrupted} onChange={(event) => {
          setDatabase(event.target.value); setChecked(undefined);
        }} />
      </label>
      <label className="sw-field">目标表名
        <input value={tableName} disabled={saving || !!interrupted} required onChange={(event) => {
          setTableName(event.target.value); setChecked(undefined);
        }} />
      </label>
    </> : <label className="sw-field">删除理由
      <textarea value={reason} required disabled={saving || !!interrupted} onChange={(event) => setReason(event.target.value)} />
    </label>}
    {(!rename || checked) && (preview.error ? <p role="alert">{preview.error}</p>
      : !preview.data ? <p role="status">正在检查引用…</p>
        : <>
          {preview.data.targetId && <p>目标 <code>{preview.data.targetId}</code></p>}
          {preview.data.blockers.length ? <section className="sw-maintenance-blockers" aria-label="阻断引用">
            <h4>存在阻断项</h4>
            <ul>{preview.data.blockers.map(({ code, id, source, path }) => <li key={`${code}:${source}:${path}`}>
              {code === 'MAINTENANCE_TARGET_OCCUPIED' ? '目标占用' : code === 'MAINTENANCE_OPEN_CHANGE' ? '未结束变更' : '引用'}{' '}
              <code>{id} · {path}</code>
            </li>)}</ul>
          </section> : <p role="status">引用和目标检查通过。</p>}
        </>)}
    {error && <p role="alert" className="sw-maintenance-error">{error}</p>}
    {interrupted && <p role="status">操作已保存，待继续结算。</p>}
    <div className="sw-actions sw-maintenance-actions">
      <Button ref={cancel} type="button" variant="outline" size="sm" disabled={saving} onClick={onClose}>取消</Button>
      {interrupted ? <Button type="button" variant="primary" size="sm" onClick={() => {
        onClose();
        onOpenChange(`document-maintenance:${interrupted}`);
      }}>查看待结算记录</Button> : <>
        <Button type="button" variant="outline" size="sm" disabled={saving || (rename && !tableName.trim())}
          onClick={check}>{rename && !checked ? '检查引用和目标' : '重新预览'}</Button>
        <Button type="button" className={rename ? undefined : 'sw-danger-confirm'} variant="primary" size="sm"
          disabled={saving || !!error || !preview.data || !!preview.data.blockers.length ||
            (rename ? !checked : !reason.trim())}
          onClick={() => void confirm()}>{rename ? '确认改名' : '确认删除'}</Button>
      </>}
    </div>
  </dialog>;
}
