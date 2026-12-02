import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssetEditRecord } from 'dsh-semantic-core';
import { useState, type CSSProperties, type FormEvent } from 'react';
import { ProposalDocument, requestWorkbench, useWorkbenchQuery } from './proposal-reviews.tsx';
import { assetEditsPath, type AssetEditorDetail } from './review-api.ts';

const border = '1px solid var(--dsw-alias-border-l2)';
const control: CSSProperties = {
  font: 'inherit', color: 'inherit', background: 'var(--dsw-alias-bg-layer-1)',
  border, borderRadius: 4, padding: 8, minWidth: 0,
};
const actions: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 8 };

export function AssetEditor() {
  const [selected, setSelected] = useState('');
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const assets = useWorkbenchQuery<string[]>(assetEditsPath, revision);

  return (
    <section aria-label="人工编辑资产" style={{ marginTop: 28, maxWidth: 1120, borderTop: border, paddingTop: 20 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
        <h2 style={{ fontSize: '1rem', fontWeight: 600, margin: '0 0 12px' }}>人工编辑资产</h2>
        <Button variant="outline" size="sm" disabled={saving} onClick={() => setRevision((current) => current + 1)}>
          刷新资产列表
        </Button>
      </div>
      {assets.error && <p role="alert">{assets.error}</p>}
      {!assets.error && !assets.data && <p role="status">正在读取资产…</p>}
      {assets.data?.length === 0 && <p>暂无可编辑资产。</p>}
      {!!assets.data?.length && (
        <label style={{ display: 'grid', gap: 6, maxWidth: 440 }}>
          选择资产
          <select value={selected} disabled={saving} style={control} onChange={(event) => setSelected(event.target.value)}>
            <option value="">选择现有资产</option>
            {assets.data.toSorted().map((id) => <option key={id}>{id}</option>)}
          </select>
        </label>
      )}
      {selected && <SelectedAsset key={selected} id={selected} saving={saving} setSaving={setSaving} />}
    </section>
  );
}

function SelectedAsset({ id, saving, setSaving }: {
  id: string; saving: boolean; setSaving: (saving: boolean) => void;
}) {
  const [revision, setRevision] = useState(0);
  const [message, setMessage] = useState('');
  const detail = useWorkbenchQuery<AssetEditorDetail>(assetEditsPath, revision, id);
  const reload = () => setRevision((current) => current + 1);

  return (
    <div style={{ marginTop: 16 }}>
      {message && <p role="status">{message}</p>}
      {detail.error && <p role="alert">{detail.error}</p>}
      {!detail.error && !detail.data && <p role="status">正在读取资产定义…</p>}
      {detail.data && (
        <AssetEditorForm key={detail.data.editId} id={id} detail={detail.data} saving={saving} setSaving={setSaving}
          onReload={() => { setMessage(''); reload(); }}
          onSave={(message) => { setMessage(message); reload(); }} />
      )}
    </div>
  );
}

function AssetEditorForm({ id, detail, saving, setSaving, onSave, onReload }: {
  id: string; detail: AssetEditorDetail; saving: boolean; setSaving: (saving: boolean) => void;
  onSave: (message: string) => void; onReload: () => void;
}) {
  const initial = JSON.stringify(detail.asset, null, 2);
  const [draft, setDraft] = useState(initial);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const edits = detail.edits.toSorted((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  const hasApplying = edits.some((record) => record.status === 'applying');

  async function persist(body: Record<string, unknown>, message: string) {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await requestWorkbench<AssetEditRecord>(new URL(assetEditsPath, document.baseURI), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      onSave(message);
    } catch (error) {
      setError(error instanceof Error ? error.message : '无法保存资产。');
    } finally {
      setSaving(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    let after: unknown;
    try {
      after = JSON.parse(draft);
    } catch {
      setError('请输入有效的 JSON。');
      return;
    }
    void persist({ id: detail.editId, assetId: id, before: detail.asset, after, note: note.trim() || undefined }, '资产已保存。');
  }

  return (
    <>
      <form onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        <label style={{ display: 'grid', gap: 6 }}>
          资产定义（JSON）
          <textarea rows={12} spellCheck={false} value={draft} onChange={(event) => setDraft(event.target.value)}
            disabled={saving || hasApplying} style={{ ...control, fontFamily: 'monospace', resize: 'vertical' }} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          编辑说明（可选）
          <input value={note} onChange={(event) => setNote(event.target.value)} disabled={saving || hasApplying} style={control} />
        </label>
        <div style={actions}>
          <Button type="submit" variant="primary" disabled={saving || hasApplying || draft === initial}>保存资产</Button>
          <Button type="button" variant="outline" disabled={saving} onClick={onReload}>
            {draft === initial ? '重新读取资产' : '放弃草稿并读取最新版本'}
          </Button>
        </div>
      </form>
      {error && <p role="alert" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{error}</p>}
      <h3 style={{ marginTop: 20, fontSize: '.95rem' }}>人工编辑记录</h3>
      {!edits.length && <p>暂无人工编辑记录。</p>}
      {edits.map((record) => (
        <div key={record.id} style={{ paddingBlock: 8, borderTop: border }}>
          <details>
            <summary style={{ cursor: 'pointer', overflowWrap: 'anywhere' }}>
              {record.status === 'applied' ? '已保存' : '待结算'} · {record.proposer} ·{' '}
              <time dateTime={record.created_at}>{new Date(record.created_at).toLocaleString()}</time>
              {record.rationale && <> · <span>{record.rationale}</span></>}
            </summary>
            <p>变更 ID <code>{record.id}</code></p>
            <ProposalDocument title="编辑前" value={record.apply.before} />
            <ProposalDocument title="保存结果" value={record.apply.after} />
          </details>
          {record.status === 'applying' && (
            <Button variant="outline" size="sm" disabled={saving}
              onClick={() => void persist({ id: record.id }, '资产编辑已结算。')}>继续保存</Button>
          )}
        </div>
      ))}
    </>
  );
}
