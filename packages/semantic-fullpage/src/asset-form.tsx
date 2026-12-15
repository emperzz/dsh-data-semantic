import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { IDENTITY_KEYS } from '../../semantic-core/src/changes/keys.ts';
import { formatCatalogYaml } from '../../semantic-core/src/fs/yaml-format.ts';
import type { ModelManifestField } from '../../semantic-core/src/model-manifest.ts';
import { formatJsonPointer, parseJsonPointer } from '../../semantic-core/src/model-path.ts';
import { sameValue } from '../../semantic-plugin/src/review-diff.ts';
import { assetModel, resolveAssetPath } from '../../semantic-plugin/src/asset-metadata.ts';
import {
  requestWorkbench, useWorkbenchQuery, WorkbenchRequestError, type ReviewEditorProps, type WorkbenchDiagnostic,
} from '../../semantic-plugin/src/proposal-reviews.tsx';
import { assetBindingsPath, assetEditsPath, assetValidationPath, isApplyingAssetEdit, type AssetBindings, type AssetEditorDetail } from '../../semantic-plugin/src/review-api.ts';
import { AskAssistant } from './ask-assistant.tsx';
import { AssetBindingPicker } from './asset-binding-picker.tsx';

type Values = Record<string, unknown>;
type Update = (value: Values) => void;
const statusOptions = { active: '有效', draft: '草稿', deprecated: '已废弃' };
const refreshOptions = {
  realtime: '实时', hourly: '每小时', daily: '每日', weekly: '每周',
  monthly: '每月', quarterly: '每季度', ad_hoc: '按需',
};
const booleanOptions = { true: '是', false: '否' };
const issueSeverity = { low: '低', medium: '中', high: '高' };
const identityKeys = new Set<string>(IDENTITY_KEYS.asset);
const newAssetKind = { table: '表', view: '视图' };
const newColumn = () => ({ name: '', data_type: '', field_id: '' });

export const initialAssetDraft = {
  schema_version: assetModel.schema_version, id: '', kind: 'table', table_name: '', source_system: '',
  columns: [newColumn()],
};

function assetCreationCandidate(values: Values): Values {
  const table_name = typeof values.table_name === 'string' ? values.table_name.trim() : '';
  const database = typeof values.database === 'string' ? values.database.trim() : '';
  const source_system = typeof values.source_system === 'string' ? values.source_system.trim() : '';
  const id = table_name && database ? `${database}.${table_name}` : table_name;
  return { ...put(values, 'database', database || undefined), id, table_name, source_system };
}
type FieldCopy = { label: string; description?: string };
type BindingDirectory = { data?: AssetBindings; error?: string };

export function put(values: Values, key: string, value: unknown): Values {
  if (value !== undefined) return { ...values, [key]: value };
  const next = { ...values };
  delete next[key];
  return next;
}

export function FieldLabel({ label, description, children }: FieldCopy & {
  children: (id: string, describedBy: string | undefined) => ReactNode;
}) {
  const id = useId();
  const describedBy = description ? `${id}-description` : undefined;
  return <div className="sw-field">
    <label htmlFor={id}>{label}</label>
    {children(id, describedBy)}
    {description && <small id={describedBy} className="sw-field-description">{description}</small>}
  </div>;
}

export function TextField({ label, description, path, value, onChange, multiline = false, date = false, rows = 3, suggestions }: FieldCopy & {
  path: string; value: unknown; onChange?: (value: string) => void; multiline?: boolean; date?: boolean;
  rows?: number; suggestions?: readonly { id: string; name: string }[];
}) {
  const content = typeof value === 'string' ? value : '';
  return <FieldLabel label={label} description={description}>{(id, describedBy) => multiline
    ? <textarea id={id} aria-describedby={describedBy} data-field-path={path} rows={rows} value={content}
        readOnly={!onChange} onChange={(event) => onChange?.(event.target.value)} />
    : <>
        <input id={id} aria-describedby={describedBy} data-field-path={path} type={date ? 'date' : 'text'} value={content}
          readOnly={!onChange} onChange={(event) => onChange?.(event.target.value)} list={suggestions ? `${id}-options` : undefined} />
        {suggestions && <datalist id={`${id}-options`}>
          {suggestions.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </datalist>}
      </>}
  </FieldLabel>;
}

export function SelectField({ label, description, path, value, options, onChange, empty = true }: FieldCopy & {
  path: string; value: unknown; options: Record<string, string>;
  onChange: (value: string) => void; empty?: boolean;
}) {
  return <FieldLabel label={label} description={description}>{(id, describedBy) =>
    <select id={id} aria-describedby={describedBy} data-field-path={path} value={value === undefined ? '' : String(value)}
      onChange={(event) => onChange(event.target.value)}>
      {empty && <option value="">未设置</option>}
      {Object.entries(options).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select>}
  </FieldLabel>;
}

export function Entries<Item>({ label, description, itemLabel = label, path, items, create, onChange, render, optional }: FieldCopy & {
  itemLabel?: string; path: string; items: Item[]; create: () => Item; onChange: (items: Item[]) => void;
  render: (item: Item, path: string, change: (item: Item) => void) => ReactNode;
  optional?: { set: boolean; unset: () => void };
}) {
  return <div className="sw-entries" data-field-path={path} tabIndex={-1}>
    <div className="sw-entry-heading">
      <strong>{label}{optional && !items.length && <small> · {optional.set ? '空列表' : '未设置'}</small>}</strong>
      <div className="sw-actions">
        {optional && !items.length && <Button type="button" variant="ghost" size="sm"
          onClick={() => optional.set ? optional.unset() : onChange([])}>
          {optional.set ? `清除${label}设置` : `将${label}设为空`}
        </Button>}
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...items, create()])}>添加{itemLabel}</Button>
      </div>
    </div>
    {description && <small className="sw-field-description">{description}</small>}
    {items.map((item, index) => (
      <fieldset key={index} data-field-path={`${path}/${index}`} tabIndex={-1} className="sw-entry">
        <legend>{itemLabel} {index + 1}</legend>
        {render(item, `${path}/${index}`, (next) => onChange(items.map((value, at) => at === index ? next : value)))}
        <button className="sw-remove" type="button" aria-label={`移除${itemLabel} ${index + 1}`}
          onClick={() => optional && items.length === 1 ? optional.unset() : onChange(items.filter((_item, at) => at !== index))}>移除</button>
      </fieldset>
    ))}
  </div>;
}

export function Strings({ label, description, itemLabel, path, values, onChange, multiline, unset, suggestions }: FieldCopy & {
  itemLabel?: string; path: string; values: unknown; onChange: (value: string[]) => void; multiline?: boolean; unset?: () => void;
  suggestions?: readonly { id: string; name: string }[];
}) {
  return <Entries label={label} description={description} itemLabel={itemLabel} path={path}
    items={Array.isArray(values) ? values as string[] : []} create={() => ''} onChange={onChange}
    optional={unset && { set: values !== undefined, unset }}
    render={(value, key, setValue) => <TextField label={itemLabel ?? label} path={key} value={value} onChange={setValue}
      multiline={multiline} suggestions={suggestions} />} />;
}

function fieldKey(field: ModelManifestField): string {
  return field.path.slice(field.path.lastIndexOf('.') + 1);
}

function ObjectField({ field, values, update, parent = '', multiline, date, options, editableIdentity }: {
  field: ModelManifestField; values: Values; update: Update; parent?: string;
  multiline?: boolean; date?: boolean; options?: Record<string, string>; editableIdentity?: boolean;
}) {
  const key = fieldKey(field);
  const path = parent + formatJsonPointer([key]);
  const onChange = (value: string) => update(put(values, key, value || undefined));
  return options
    ? <SelectField {...field} path={path} value={values[key]} options={options} onChange={onChange} />
    : <TextField {...field} path={path} value={values[key]} multiline={multiline} date={date}
        onChange={identityKeys.has(field.path) && !editableIdentity ? undefined : onChange} />;
}

function ColumnFields({ fields, column, path, update, references }: {
  fields: ModelManifestField[]; column: Values; path: string; update: Update; references: BindingDirectory;
}) {
  const binding = Object.hasOwn(column, 'metric_id') ? 'metric_id' : 'field_id';
  return <div className="sw-fields">
    <SelectField label="绑定类型" path={path + '/binding'} value={binding} options={{ field_id: '字段', metric_id: '指标' }} empty={false}
      onChange={(next) => update({ ...put(put(column, 'field_id', undefined), 'metric_id', undefined), [next]: '' })} />
    {fields.map((field) => {
      const key = fieldKey(field);
      if ((key === 'field_id' || key === 'metric_id') && key !== binding) return null;
      const inputPath = path + formatJsonPointer([key]);
      if (key === binding) {
        return <AssetBindingPicker key={key} {...field} path={inputPath} value={column[key]} error={references.error}
          options={references.data?.[key === 'field_id' ? 'fields' : 'metrics']} onPick={(id) => update(put(column, key, id))} />;
      }
      if (key === 'nullable' || key === 'is_primary_key') {
        return <SelectField key={key} {...field} path={inputPath} value={column[key]} options={booleanOptions}
          onChange={(value) => update(put(column, key, value === '' ? undefined : value === 'true'))} />;
      }
      if (key === 'notes') return <ObjectField key={key} field={field} values={column} update={update} parent={path} multiline />;
      return <TextField key={key} {...field} path={inputPath} value={column[key]}
        onChange={(value) => update(put(column, key, value))} />;
    })}
  </div>;
}

function UpstreamFields({ fields, value, path, update }: {
  fields: ModelManifestField[]; value: Values; path: string; update: Update;
}) {
  const binding = Object.hasOwn(value, 'locator') ? 'locator' : 'asset_id';
  return <div className="sw-fields">
    <SelectField label="引用类型" path={path + '/type'} value={binding} options={{ asset_id: '目录资产', locator: '物理位置' }} empty={false}
      onChange={(next) => update(put(put(value, binding, undefined), next, ''))} />
    {fields.map((field) => {
      const key = fieldKey(field);
      if (key === 'note') return <ObjectField key={key} field={field} values={value} update={update} parent={path} />;
      return key === binding && <TextField key={key} {...field} path={path + formatJsonPointer([key])} value={value[key]}
        onChange={(next) => update(put(value, key, next))} />;
    })}
  </div>;
}

function AssetField({ field, fields, values, update, references, creating, candidateId }: {
  field: ModelManifestField; fields: ModelManifestField[]; values: Values; update: Update; references: BindingDirectory;
  creating: boolean; candidateId: unknown;
}) {
  const key = field.path;
  const path = formatJsonPointer([key]);
  const value = values[key];
  const set = (next: unknown) => update(put(values, key, next));
  const unset = () => set(undefined);
  const optional = { set: value !== undefined, unset };
  const children = fields.filter((child) => child.path.startsWith(key + '.') || child.path.startsWith(key + '[].'));

  switch (key) {
    case 'id':
      return <TextField {...field} path={path} value={candidateId} />;
    case 'kind':
      return creating
        ? <SelectField {...field} path={path} value={value} options={newAssetKind} onChange={set} empty={false} />
        : <TextField {...field} path={path} value={value} />;
    case 'tags':
    case 'usage_notes':
      return <Strings {...field} path={path} values={value} onChange={set} unset={unset} multiline={key === 'usage_notes'} />;
    case 'columns':
      return <Entries {...field} itemLabel="列" path={path} items={value as Values[]} create={newColumn}
        onChange={set} render={(column, itemPath, change) =>
          <ColumnFields fields={children} column={column} path={itemPath} update={change} references={references} />} />;
    case 'grain_columns':
      return <Entries {...field} path={path} items={(value ?? []) as string[][]} create={() => ['']}
        onChange={(groups) => set(groups.length ? groups : undefined)}
        render={(group, itemPath, change) => <Strings label="粒度列" path={itemPath} values={group} onChange={change} />} />;
    case 'partitioning': {
      const partition = value as Values | undefined;
      return <div className="sw-entries" data-field-path={path} tabIndex={-1}>
        <div className="sw-entry-heading"><strong>{field.label}</strong>
          <Button type="button" variant="outline" size="sm"
            onClick={() => set(partition ? undefined : { keys: [''] })}>{partition ? '移除分区' : '添加分区'}</Button>
        </div>
        <small className="sw-field-description">{field.description}</small>
        {partition && children.map((child) => child.path === 'partitioning.keys'
          ? <Strings key={child.path} {...child} path={path + '/keys'} values={partition.keys}
              onChange={(keys) => set({ ...partition, keys })} />
          : <ObjectField key={child.path} field={child} values={partition} update={set} parent={path} />)}
      </div>;
    }
    case 'upstream':
      return <Entries {...field} path={path} items={(value ?? []) as Values[]} create={() => ({ asset_id: '' })}
        optional={optional} onChange={set} render={(item, itemPath, change) =>
          <UpstreamFields fields={children} value={item} path={itemPath} update={change} />} />;
    case 'known_issues':
      return <Entries {...field} path={path} items={(value ?? []) as Values[]} create={() => ({ description: '' })}
        optional={optional} onChange={set} render={(item, itemPath, change) => (
          <div className="sw-fields">{children.map((child) =>
            <ObjectField key={child.path} field={child} values={item} update={change} parent={itemPath}
              multiline={child.path === 'known_issues[].description'} date={child.path === 'known_issues[].since'}
              options={child.path === 'known_issues[].severity' ? issueSeverity : undefined} />
          )}</div>
        )} />;
    default:
      return <ObjectField field={field} values={values} update={update}
        editableIdentity={creating && key !== 'schema_version'}
        multiline={key === 'description' || key === 'quality_notes'} date={key === 'deprecated_at'}
        options={key === 'status' ? statusOptions : key === 'refresh_frequency' ? refreshOptions : undefined} />;
  }
}

function AssetFields({ values, update, references, creating, candidateId }: {
  values: Values; update: Update; references: BindingDirectory; creating: boolean; candidateId: unknown;
}) {
  return <>{assetModel.groups.map((group) => (
    <details className="sw-edit-section" key={group.id} open={creating && group.id === 'identity' || undefined}>
      <summary>
        <strong>{group.label}</strong>
        <small className="sw-field-description">{group.description}</small>
      </summary>
      <fieldset className="sw-form-section" aria-label={group.label} data-model-group={group.id} tabIndex={-1}>
        {group.fields.filter(({ path }) => !path.includes('.')).map((field) =>
          <AssetField key={field.path} field={field} fields={group.fields} values={values} update={update}
            references={references} creating={creating} candidateId={candidateId} />
        )}
      </fieldset>
    </details>
  ))}</>;
}

export function MutationError({ error, fieldForPath, onLocate }: {
  error: Error; fieldForPath?: (path: string) => HTMLElement | null; onLocate?: (path: string) => void;
}) {
  const diagnostics: WorkbenchDiagnostic[] = error instanceof WorkbenchRequestError ? error.diagnostics : [];
  return (
    <div className="sw-error" role="alert">
      {diagnostics.length === 0 ? <p>{error.message}</p> : <ul>
        {diagnostics.map(({ source, path, message, candidate }, index) => {
          const field = candidate && path && fieldForPath?.(path);
          return <li key={index}>
            {!candidate && source && <code>{source} </code>}
            {field ? <button type="button" onClick={() => {
              if (onLocate) { onLocate(path); return; }
              const target = fieldForPath?.(path);
              if (!target || target.closest('[hidden], [inert]')) return;
              target.scrollIntoView({ block: 'center' });
              target.focus({ preventScroll: true });
            }}>定位 {path}</button> : path && path !== '/' && <code>{path} </code>}
            {' '}{message}
          </li>;
        })}
      </ul>}
    </div>
  );
}

function assetFieldForPath(root: HTMLElement | null, path: string): HTMLElement | null {
  const segments = parseJsonPointer(path);
  const match = segments && resolveAssetPath(path);
  if (!root || !segments || !match) return null;

  for (let depth = segments.length; depth > 0; depth -= 1) {
    const pointer = formatJsonPointer(segments.slice(0, depth));
    const selector = `[data-field-path="${CSS.escape(pointer)}"]`;
    const field = root.querySelector<HTMLElement>(`:is(input, textarea, select, button)${selector}`) ??
      root.querySelector<HTMLElement>(selector);
    if (field) return field;
  }
  return root.querySelector<HTMLElement>(`[data-model-group="${CSS.escape(match.group.id)}"]`);
}

export function AssetReviewFields({ value, update, location, disabled, bindings }: ReviewEditorProps & { bindings?: BindingDirectory }) {
  const fields = useRef<HTMLFieldSetElement>(null);
  const references = useWorkbenchQuery<AssetBindings>(bindings ? '' : assetBindingsPath, 0);
  useEffect(() => {
    if (!location) return;
    const target = assetFieldForPath(fields.current, location.path);
    const section = target?.closest<HTMLDetailsElement>('.sw-edit-section');
    if (section) section.open = true;
    target?.scrollIntoView({ block: 'center' });
    target?.focus({ preventScroll: true });
  }, [location]);
  return <fieldset ref={fields} className="sw-form-fields" disabled={disabled}>
    <AssetFields values={value} update={update} references={bindings ?? references} creating={false} candidateId={value.id} />
  </fieldset>;
}

export function AssetForm({ detail, creating = false, busy, setBusy, reloading, reloadError, onSave, onCancel, onReload }: {
  detail: AssetEditorDetail; busy: boolean; setBusy: (value: boolean) => void;
  creating?: boolean; reloading?: boolean; reloadError?: string;
  onSave: (assetId: string) => void; onCancel: () => void; onReload?: () => void;
}) {
  const [values, setValues] = useState(detail.asset);
  const [note, setNote] = useState('');
  const [error, setError] = useState<Error>();
  const [tab, setTab] = useState<'validation' | 'yaml'>('validation');
  const [showFeedback, setShowFeedback] = useState(false);
  const [checkRevision, checkAgain] = useState(0);
  const candidate = useMemo(() => creating ? assetCreationCandidate(values) : values, [creating, values]);
  const assetId = creating ? undefined : detail.asset.id;
  const [checked, setChecked] = useState<{ candidate: Values; revision: number; error?: Error }>();
  const references = useWorkbenchQuery<AssetBindings>(assetBindingsPath, checkRevision);
  const form = useRef<HTMLFormElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const pendingCheck = checked?.candidate !== candidate || checked.revision !== checkRevision;
  const checkError = pendingCheck ? undefined : checked.error;
  const changed = !sameValue(values, detail.asset);
  const blocked = detail.history.some(isApplyingAssetEdit);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void requestWorkbench(new URL(assetValidationPath, document.baseURI), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ assetId, after: candidate }),
      }).then(
        () => { if (!controller.signal.aborted) setChecked({ candidate, revision: checkRevision }); },
        (error: Error) => {
          if (!controller.signal.aborted) setChecked({ candidate, revision: checkRevision, error });
        },
      );
    }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [assetId, candidate, checkRevision]);

  function fieldForPath(path: string): HTMLElement | null {
    return assetFieldForPath(form.current, path);
  }

  function locate(target: HTMLElement | null) {
    if (!target) return;
    const section = target.closest<HTMLDetailsElement>('.sw-edit-section');
    if (section) section.open = true;
    setShowFeedback(false);
    requestAnimationFrame(() => {
      target.scrollIntoView({ block: 'center' });
      target.focus({ preventScroll: true });
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || reloading || blocked || (!creating && !changed)) return;
    setBusy(true);
    setError(undefined);
    try {
      const saved = await requestWorkbench<{ document: { id: string } }>(new URL(assetEditsPath, document.baseURI), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: detail.editId, after: candidate, note: note.trim() || undefined,
          ...(creating ? { operation: 'create' } : { assetId, before: detail.asset }),
        }),
      });
      onSave(saved.document.id);
    } catch (error) {
      setError(error instanceof Error ? error : new Error('无法保存资产。'));
      checkAgain((revision) => revision + 1);
      setTab('validation');
      setShowFeedback(true);
      requestAnimationFrame(() => feedback.current?.focus());
    } finally {
      setBusy(false);
    }
  }

  return <form ref={form} className="sw-form sw-edit-form" onSubmit={(event) => void submit(event)}>
    <header className="sw-edit-header">
      <div>
        <p className="sw-eyebrow">{creating ? 'New Asset' : 'Edit Asset'}</p>
        <h2 ref={heading} tabIndex={-1}>{creating ? '新建资产' : `编辑 ${String(assetId)}`}</h2>
        {(!creating || changed) && <p className="sw-edit-state">{changed ? '有未保存的修改' : '当前资产版本'}</p>}
      </div>
      <div className="sw-actions">
        {typeof assetId === 'string' && <AskAssistant kind="asset" id={assetId} dirty={changed} disabled={busy || reloading} onReload={onReload} />}
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>{creating ? '取消新建' : '取消编辑'}</Button>
        <Button type="submit" variant="primary" disabled={busy || reloading || blocked || (!creating && !changed)}>
          {busy ? '正在保存…' : '保存资产'}
        </Button>
      </div>
    </header>
    {reloadError && <p className="sw-error" role="alert">无法读取最新资产。{reloadError}</p>}
    <div className="sw-edit-layout" data-feedback={showFeedback || undefined}>
      <button type="button" className="sw-inspector-toggle sw-change-link" aria-expanded={showFeedback}
        onClick={() => setShowFeedback(!showFeedback)}>{showFeedback ? '返回表单' : '查看校验或 YAML'}</button>
      <div className="sw-edit-main">
        <nav className="sw-edit-sections" aria-label="编辑分组">
          {assetModel.groups.map((group) => <button key={group.id} type="button" className="sw-change-link"
            onClick={() => locate(form.current?.querySelector(`[data-model-group="${CSS.escape(group.id)}"]`) ?? null)}>{group.label}</button>)}
        </nav>
        <fieldset disabled={busy || reloading || blocked} className="sw-form-fields">
          <AssetFields values={values} creating={creating} candidateId={candidate.id}
            references={references} update={(next) => { setValues(next); setError(undefined); }} />
          <TextField label={creating ? '建档说明（可选）' : '编辑说明（可选）'} path="/note" value={note} onChange={setNote} multiline />
        </fieldset>
        {blocked && <p>这项资产有待结算的人工编辑。请先在历史中继续保存。</p>}
      </div>
      <aside className="sw-sheet sw-edit-feedback" aria-label="草稿检查">
        <div className="sw-edit-tabs" role="group" aria-label="草稿侧栏视图">
          <button type="button" aria-pressed={tab === 'validation'} onClick={() => setTab('validation')}>校验</button>
          <button type="button" aria-pressed={tab === 'yaml'} onClick={() => setTab('yaml')}>YAML 预览</button>
        </div>
        {tab === 'yaml'
          ? <pre aria-label="资产草稿 YAML" tabIndex={0}>{formatCatalogYaml(candidate, { aliasDuplicateObjects: false })}</pre>
          : <div ref={feedback} className="sw-validation-feedback" tabIndex={-1}>
            {error && <MutationError error={error} fieldForPath={fieldForPath} onLocate={(path) => locate(fieldForPath(path))} />}
            {onReload && error instanceof WorkbenchRequestError && error.diagnostics.some(({ code }) => code === 'ASSET_UPDATE_BASE_CONFLICT') &&
              <Button type="button" variant="outline" disabled={busy || reloading} onClick={onReload}>放弃草稿并读取最新版本</Button>}
            {!error && (checkError
              ? <MutationError error={checkError} fieldForPath={fieldForPath} onLocate={(path) => locate(fieldForPath(path))} />
              : <p className="sw-check-result" data-valid={!pendingCheck || undefined} role="status">
                {pendingCheck ? '等待校验…' : '结构和目录校验通过。'}
              </p>)}
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => {
              setError(undefined);
              checkAgain((revision) => revision + 1);
            }}>重新校验</Button>
          </div>}
      </aside>
    </div>
  </form>;
}
