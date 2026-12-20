import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { useEffect, useId, useRef, useState } from 'react';
import { requestWorkbench, useWorkbenchQuery } from '../../semantic-plugin/src/proposal-reviews.tsx';
import {
  invalidSkillIdMessage, isSkillId, managedSkillsPath, skillDraftError, skillInvocationPrefix, skillLimits,
  type SkillDetail, type SkillDraft, type SkillMutation, type SkillSummary,
} from '../../semantic-plugin/src/skill-api.ts';
import { KnowledgeMarkdown } from './knowledge-object-fields.tsx';

const emptyDraft: SkillDraft = { name: '', description: '', enabled: true, body: '' };

function mutate(request: SkillMutation) {
  return requestWorkbench<unknown>(new URL(managedSkillsPath, document.baseURI), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
  });
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : '无法完成技能操作。';
}

export function ManagedSkillsPane() {
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editor, setEditor] = useState<{ id?: string }>();
  const [deleting, setDeleting] = useState<SkillSummary>();
  const [revision, refresh] = useState(0);
  const list = useWorkbenchQuery<SkillSummary[]>(managedSkillsPath, revision, undefined, true);
  const detail = useWorkbenchQuery<Extract<SkillSummary, { status: 'invalid' }> | SkillDetail>(editor?.id ? managedSkillsPath : '', revision, editor?.id);
  const enabled = list.data?.filter((item) => item.status === 'valid').filter((item) => item.enabled);
  const descriptionChars = enabled?.reduce((total, item) => total + item.description.length, 0);

  function closeEditor() {
    setDirty(false);
    setEditor(undefined);
  }

  function settled() {
    closeEditor();
    refresh((current) => current + 1);
  }

  return <section className="sw-page sw-skills" aria-label="技能">
    {editor ? <>
      <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => {
        if (!dirty || window.confirm('放弃未保存的技能修改？')) closeEditor();
      }}>返回技能列表</Button>
      {detail.error ? <p role="alert" className="sw-error">{detail.error}</p>
        : editor.id && detail.data?.id !== editor.id ? <p role="status">正在读取技能…</p>
          : detail.data?.status === 'invalid' ? <p role="alert" className="sw-error">{detail.data.error}</p>
            : <SkillEditor key={editor.id ?? ''} existing={detail.data} onDirtyChange={setDirty} saving={saving} onSavingChange={setSaving}
              onCancel={closeEditor} onSaved={settled} onDelete={setDeleting} />}
    </> : <>
      <header className="sw-skills-header">
        <h2>技能</h2>
        <p>管理会话可调用的业务指引。启用后可从原生会话的「/」菜单调用。</p>
      </header>
      <div className="sw-skills-toolbar">
        {enabled && <p>已启用 {enabled.length} / {list.data?.length} · 描述共 <strong>{descriptionChars}</strong> 字符</p>}
        <Button type="button" variant="primary" onClick={() => setEditor({})}>新建技能</Button>
      </div>
      {list.error && <div className="sw-actions">
        <p role="alert" className="sw-error">{list.error}</p>
        <Button variant="outline" size="sm" onClick={() => refresh((current) => current + 1)}>重新读取</Button>
      </div>}
      {!list.data && !list.error && <p role="status">正在读取技能…</p>}
      {list.data?.length === 0 && <p className="sw-muted">暂无技能。</p>}
      {Boolean(list.data?.length) && <ul className="sw-skills-list">
        {list.data?.map((skill) => <li key={skill.id}>
          <div className="sw-skill-main">
            <div className="sw-skill-title">
              <strong>{skill.status === 'valid' ? skill.name : skill.id}</strong>
              {skill.status === 'valid' && <code>{skill.id}</code>}
              <span className="sw-skill-badge" data-state={skill.status === 'invalid' ? 'invalid' : skill.enabled ? 'enabled' : undefined}>
                {skill.status === 'invalid' ? '无效' : skill.enabled ? '已启用' : '已停用'}
              </span>
            </div>
            {skill.status === 'valid' ? <>
              <p>{skill.description}</p>
              <small>{skill.chars} 字符 · <code>/{skill.invocationName}</code></small>
            </> : <p className="sw-error">{skill.error}</p>}
          </div>
          <div className="sw-actions">
            {skill.status === 'valid' && <Button type="button" variant="outline" size="sm"
              aria-label={'编辑' + skill.name} onClick={() => setEditor({ id: skill.id })}>编辑</Button>}
            <Button type="button" variant="outline" size="sm" className="sw-danger-action"
              aria-label={'删除' + (skill.status === 'valid' ? skill.name : skill.id)} onClick={() => setDeleting(skill)}>删除</Button>
          </div>
        </li>)}
      </ul>}
    </>}
    {deleting && <DeleteSkill skill={deleting} onClose={() => setDeleting(undefined)} onDeleted={() => {
      setDeleting(undefined);
      settled();
    }} />}
  </section>;
}

function SkillEditor({ existing, onDirtyChange, saving, onSavingChange, onCancel, onSaved, onDelete }: {
  existing?: SkillDetail; onDirtyChange: (dirty: boolean) => void; saving: boolean; onSavingChange: (saving: boolean) => void; onCancel: () => void;
  onSaved: () => void; onDelete: (skill: SkillSummary) => void;
}) {
  const [id, setId] = useState(existing?.id ?? '');
  const [draft, setDraft] = useState<SkillDraft>(() => existing
    ? { name: existing.name, description: existing.description, body: existing.body, enabled: existing.enabled } : emptyDraft);
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState('');
  const original = existing ?? emptyDraft;
  const dirty = id !== (existing?.id ?? '') || draft.name !== original.name ||
    draft.description !== original.description || draft.body !== original.body || draft.enabled !== original.enabled;

  useEffect(() => {
    onDirtyChange(dirty);
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, onDirtyChange]);

  async function save() {
    const failure = !isSkillId(id) ? invalidSkillIdMessage(id) : skillDraftError(draft);
    if (failure) { setError(failure); return; }
    onSavingChange(true);
    setError('');
    try {
      await mutate(existing ? { operation: 'update', id, version: existing.version, draft } : { operation: 'create', id, draft });
      onSaved();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      onSavingChange(false);
    }
  }

  return <form className="sw-form sw-skill-form"
    onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <header className="sw-skills-header">
      <h2>{existing ? '编辑技能' : '新建技能'}</h2>
      {existing && <p>调用名 <code>/{existing.invocationName}</code></p>}
    </header>
    {error && <p role="alert" className="sw-error">{error}</p>}
    <fieldset disabled={saving}>
      <label className="sw-field">
        技能 ID
        <input aria-label="技能 ID" value={id} readOnly={Boolean(existing)} maxLength={skillLimits.id} required aria-describedby="sw-skill-id-hint"
          onChange={(event) => setId(event.target.value)} />
        <small id="sw-skill-id-hint">以小写字母或数字开头，可使用点、下划线和连字符。调用前缀 <code>{skillInvocationPrefix}</code> 由系统添加。保存后 ID 固定。</small>
      </label>
      <label className="sw-field">
        名称
        <input aria-label="名称" value={draft.name} maxLength={skillLimits.name} required aria-describedby="sw-skill-name-count"
          onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
        <small id="sw-skill-name-count">{draft.name.length} / {skillLimits.name}</small>
      </label>
      <label className="sw-field">
        描述
        <input aria-label="描述" value={draft.description} maxLength={skillLimits.description} required aria-describedby="sw-skill-description-count"
          onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
        <small id="sw-skill-description-count">{draft.description.length} / {skillLimits.description}</small>
      </label>
      <label className="sw-skill-enable">
        <input type="checkbox" checked={draft.enabled} onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })} />
        启用技能
      </label>
      <div className="sw-field">
        <div className="sw-skills-toolbar">
          <label htmlFor={preview ? undefined : 'sw-skill-body'}>正文</label>
          <Button type="button" variant="outline" size="sm" aria-pressed={preview} onClick={() => setPreview(!preview)}>
            {preview ? '编辑正文' : '预览正文'}
          </Button>
        </div>
        {preview ? <div className="sw-skill-preview"><KnowledgeMarkdown value={draft.body} /></div>
          : <textarea id="sw-skill-body" value={draft.body} rows={13} maxLength={skillLimits.body}
            aria-describedby="sw-skill-body-count" onChange={(event) => setDraft({ ...draft, body: event.target.value })} />}
        <small id="sw-skill-body-count">{draft.body.length} / {skillLimits.body} · Markdown</small>
      </div>
      <div className="sw-actions">
        <Button type="submit" variant="primary">{saving ? '正在保存…' : '保存技能'}</Button>
        <Button type="button" variant="outline"
          onClick={() => { if (!dirty || window.confirm('放弃未保存的技能修改？')) onCancel(); }}>取消</Button>
        {existing && <Button type="button" variant="outline" className="sw-danger-action"
          onClick={() => onDelete(existing)}>删除技能</Button>}
      </div>
    </fieldset>
  </form>;
}

function DeleteSkill({ skill, onClose, onDeleted }: { skill: SkillSummary; onClose: () => void; onDeleted: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const title = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    cancel.current?.focus();
    return () => element.close();
  }, []);

  async function remove() {
    setBusy(true);
    setError('');
    try {
      await mutate({ operation: 'delete', id: skill.id, version: skill.version });
      onDeleted();
    } catch (error) {
      setError(errorMessage(error));
      setBusy(false);
    }
  }

  return <dialog className="sw-skill-dialog" aria-labelledby={title} ref={dialog}
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <h3 id={title}>删除技能</h3>
    <p>确定删除「{skill.status === 'valid' ? skill.name : skill.id}」？</p>
    {error && <p role="alert" className="sw-error">{error}</p>}
    <div className="sw-actions">
      <Button ref={cancel} type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
      <Button type="button" variant="outline" className="sw-danger-action" disabled={busy}
        onClick={() => void remove()}>{busy ? '正在删除…' : '确认删除'}</Button>
    </div>
  </dialog>;
}
