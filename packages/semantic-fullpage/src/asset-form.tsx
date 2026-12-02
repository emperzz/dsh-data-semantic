import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { IDENTITY_KEYS } from '../../semantic-core/src/changes/keys.ts';
import type { ModelManifestField } from '../../semantic-core/src/model-manifest.ts';
import { formatJsonPointer, parseJsonPointer } from '../../semantic-core/src/model-path.ts';
import { sameValue } from '../../semantic-plugin/src/asset-diff.tsx';
import { assetModel, resolveAssetPath } from '../../semantic-plugin/src/asset-metadata.ts';
import {
  requestWorkbench, WorkbenchRequestError, type WorkbenchDiagnostic,
} from '../../semantic-plugin/src/proposal-reviews.tsx';
import { assetEditsPath, type AssetEditorDetail } from '../../semantic-plugin/src/review-api.ts';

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
type FieldCopy = { label: string; description?: string };

function put(values: Values, key: string, value: unknown): Values {
  if (value !== undefined) return { ...values, [key]: value };
  const next = { ...values };
  delete next[key];
  return next;
}

function FieldLabel({ label, description, children }: FieldCopy & {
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

function TextField({ label, description, path, value, onChange, multiline = false, date = false }: FieldCopy & {
  path: string; value: unknown; onChange?: (value: string) => void; multiline?: boolean; date?: boolean;
}) {
  const content = typeof value === 'string' ? value : '';
  return <FieldLabel label={label} description={description}>{(id, describedBy) => multiline
    ? <textarea id={id} aria-describedby={describedBy} data-field-path={path} rows={3} value={content}
        readOnly={!onChange} onChange={(event) => onChange?.(event.target.value)} />
    : <input id={id} aria-describedby={describedBy} data-field-path={path} type={date ? 'date' : 'text'} value={content}
        readOnly={!onChange} onChange={(event) => onChange?.(event.target.value)} />}
  </FieldLabel>;
}

function SelectField({ label, description, path, value, options, onChange, empty = true }: FieldCopy & {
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

function Entries<Item>({ label, description, itemLabel = label, path, items, create, onChange, render, optional }: FieldCopy & {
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

function Strings({ label, description, path, values, onChange, multiline, unset }: FieldCopy & {
  path: string; values: unknown; onChange: (value: string[]) => void; multiline?: boolean; unset?: () => void;
}) {
  return <Entries label={label} description={description} path={path}
    items={Array.isArray(values) ? values as string[] : []} create={() => ''} onChange={onChange}
    optional={unset && { set: values !== undefined, unset }}
    render={(value, key, setValue) => <TextField label={label} path={key} value={value} onChange={setValue} multiline={multiline} />} />;
}

function fieldKey(field: ModelManifestField): string {
  return field.path.slice(field.path.lastIndexOf('.') + 1);
}

function ObjectField({ field, values, update, parent = '', multiline, date, options }: {
  field: ModelManifestField; values: Values; update: Update; parent?: string;
  multiline?: boolean; date?: boolean; options?: Record<string, string>;
}) {
  const key = fieldKey(field);
  const path = parent + formatJsonPointer([key]);
  const onChange = (value: string) => update(put(values, key, value || undefined));
  return options
    ? <SelectField {...field} path={path} value={values[key]} options={options} onChange={onChange} />
    : <TextField {...field} path={path} value={values[key]} multiline={multiline} date={date}
        onChange={identityKeys.has(field.path) ? undefined : onChange} />;
}

function ColumnFields({ fields, column, path, update }: {
  fields: ModelManifestField[]; column: Values; path: string; update: Update;
}) {
  const binding = Object.hasOwn(column, 'metric_id') ? 'metric_id' : 'field_id';
  return <div className="sw-fields">
    <SelectField label="绑定类型" path={path + '/binding'} value={binding} options={{ field_id: '字段', metric_id: '指标' }} empty={false}
      onChange={(next) => update(put(put(column, binding, undefined), next, ''))} />
    {fields.map((field) => {
      const key = fieldKey(field);
      if ((key === 'field_id' || key === 'metric_id') && key !== binding) return null;
      const inputPath = path + formatJsonPointer([key]);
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

function AssetField({ field, fields, values, update }: {
  field: ModelManifestField; fields: ModelManifestField[]; values: Values; update: Update;
}) {
  const key = field.path;
  const path = formatJsonPointer([key]);
  const value = values[key];
  const set = (next: unknown) => update(put(values, key, next));
  const unset = () => set(undefined);
  const optional = { set: value !== undefined, unset };
  const children = fields.filter((child) => child.path.startsWith(key + '.') || child.path.startsWith(key + '[].'));

  switch (key) {
    case 'tags':
    case 'usage_notes':
      return <Strings {...field} path={path} values={value} onChange={set} unset={unset} multiline={key === 'usage_notes'} />;
    case 'columns':
      return <Entries {...field} itemLabel="列" path={path} items={value as Values[]} create={() => ({ name: '', data_type: '', field_id: '' })}
        onChange={set} render={(column, itemPath, change) =>
          <ColumnFields fields={children} column={column} path={itemPath} update={change} />} />;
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
        multiline={key === 'description' || key === 'quality_notes'} date={key === 'deprecated_at'}
        options={key === 'status' ? statusOptions : key === 'refresh_frequency' ? refreshOptions : undefined} />;
  }
}

function AssetFields({ values, update }: { values: Values; update: Update }) {
  return <>{assetModel.groups.map((group) =>
    <fieldset key={group.id} className="sw-form-section" data-model-group={group.id} tabIndex={-1}>
      <legend>{group.label}</legend>
      <p className="sw-field-description">{group.description}</p>
      {group.fields.filter(({ path }) => !path.includes('.')).map((field) =>
        <AssetField key={field.path} field={field} fields={group.fields} values={values} update={update} />
      )}
    </fieldset>
  )}</>;
}

export function MutationError({ error, fieldForPath }: { error: Error; fieldForPath?: (path: string) => HTMLElement | null }) {
  const diagnostics: WorkbenchDiagnostic[] = error instanceof WorkbenchRequestError ? error.diagnostics : [];
  return (
    <div className="sw-error" role="alert">
      {diagnostics.length === 0 ? <p>{error.message}</p> : <ul>
        {diagnostics.map(({ source, path, message }, index) => {
          const field = path && fieldForPath?.(path);
          return <li key={index}>
            {source && <code>{source} </code>}
            {field ? <button type="button" onClick={() => {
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

export function AssetForm({ detail, busy, setBusy, onSave, onCancel, onReload }: {
  detail: AssetEditorDetail; busy: boolean; setBusy: (value: boolean) => void;
  onSave: () => void; onCancel: () => void; onReload: () => void;
}) {
  const [values, setValues] = useState(detail.asset);
  const [note, setNote] = useState('');
  const [error, setError] = useState<Error>();
  const form = useRef<HTMLFormElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const changed = !sameValue(values, detail.asset);
  const blocked = detail.edits.some((record) => record.status === 'applying');

  function fieldForPath(path: string): HTMLElement | null {
    const root = form.current;
    const segments = parseJsonPointer(path);
    const match = segments && resolveAssetPath(path);
    if (!root || !segments || !match) return null;

    for (let depth = segments.length; depth > 0; depth -= 1) {
      const pointer = formatJsonPointer(segments.slice(0, depth));
      const selector = `[data-field-path="${CSS.escape(pointer)}"]`;
      const field = root.querySelector<HTMLElement>(`:is(input, textarea, select)${selector}`) ??
        root.querySelector<HTMLElement>(selector);
      if (field) return field;
    }
    return root.querySelector<HTMLElement>(`[data-model-group="${CSS.escape(match.group.id)}"]`);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || blocked || !changed) return;
    setBusy(true);
    setError(undefined);
    try {
      await requestWorkbench(new URL(assetEditsPath, document.baseURI), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: detail.editId, assetId: detail.asset.id, before: detail.asset, after: values, note: note.trim() || undefined }),
      });
      onSave();
    } catch (error) {
      setError(error instanceof Error ? error : new Error('无法保存资产。'));
      requestAnimationFrame(() => feedback.current?.focus());
    } finally {
      setBusy(false);
    }
  }

  return <form ref={form} className="sw-form" onSubmit={(event) => void submit(event)}>
    <fieldset disabled={busy || blocked} className="sw-form-fields">
      <AssetFields values={values} update={(next) => { setValues(next); setError(undefined); }} />
      <TextField label="编辑说明（可选）" path="/note" value={note} onChange={setNote} multiline />
    </fieldset>
    {blocked && <p>这项资产有待结算的人工编辑。请先在历史中继续保存。</p>}
    <div ref={feedback} tabIndex={-1}>{error && <MutationError error={error} fieldForPath={fieldForPath} />}</div>
    <div className="sw-actions">
      <Button type="submit" variant="primary" disabled={busy || blocked || !changed}>{busy ? '正在保存…' : '保存资产'}</Button>
      <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>取消编辑</Button>
      {error instanceof WorkbenchRequestError && error.diagnostics.some(({ code }) => code === 'ASSET_UPDATE_BASE_CONFLICT') &&
        <Button type="button" variant="outline" disabled={busy} onClick={onReload}>放弃草稿并读取最新版本</Button>}
    </div>
  </form>;
}
