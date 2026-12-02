import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { sameValue } from '../../semantic-plugin/src/asset-diff.tsx';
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

export const assetLabels: Record<string, string> = {
  schema_version: '契约版本', id: '资产 ID', source_system: '来源系统', kind: '资产类型', database: '数据库', table_name: '对象名称',
  display_name: '展示名称', description: '业务说明', tags: '标签', domain: '业务域', business_process: '业务过程', usage_notes: '使用说明',
  grain: '数据粒度', grain_columns: '粒度列组', partitioning: '分区', status: '生命周期', refresh_frequency: '刷新频率',
  deprecated_at: '废弃日期', deprecation_reason: '废弃原因', replaced_by: '替代资产', upstream: '上游',
  known_issues: '已知问题', quality_notes: '质量说明', columns: '列',
};

function put(values: Values, key: string, value: unknown): Values {
  if (value !== undefined) return { ...values, [key]: value };
  const next = { ...values };
  delete next[key];
  return next;
}

function TextField({ label, path, value, onChange, multiline = false, date = false }: {
  label: string; path: string; value: unknown; onChange: (value: string) => void; multiline?: boolean; date?: boolean;
}) {
  const content = typeof value === 'string' ? value : '';
  return <label className="sw-field">{label}
    {multiline
      ? <textarea data-field-path={path} rows={3} value={content} onChange={(event) => onChange(event.target.value)} />
      : <input data-field-path={path} type={date ? 'date' : 'text'} value={content} onChange={(event) => onChange(event.target.value)} />}
  </label>;
}

function SelectField({ label, path, value, options, onChange, empty = true }: {
  label: string; path: string; value: unknown; options: Record<string, string>;
  onChange: (value: string) => void; empty?: boolean;
}) {
  return <label className="sw-field">{label}
    <select data-field-path={path} value={value === undefined ? '' : String(value)} onChange={(event) => onChange(event.target.value)}>
      {empty && <option value="">未设置</option>}
      {Object.entries(options).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select>
  </label>;
}

function Entries<Item>({ label, path, items, create, onChange, render, optional }: {
  label: string; path: string; items: Item[]; create: () => Item; onChange: (items: Item[]) => void;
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
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...items, create()])}>添加{label}</Button>
      </div>
    </div>
    {items.map((item, index) => (
      <fieldset key={index} data-field-path={`${path}/${index}`} tabIndex={-1} className="sw-entry">
        <legend>{label} {index + 1}</legend>
        {render(item, `${path}/${index}`, (next) => onChange(items.map((value, at) => at === index ? next : value)))}
        <button className="sw-remove" type="button" aria-label={`移除${label} ${index + 1}`}
          onClick={() => optional && items.length === 1 ? optional.unset() : onChange(items.filter((_item, at) => at !== index))}>移除</button>
      </fieldset>
    ))}
  </div>;
}

function Strings({ label, path, values, onChange, multiline, unset }: {
  label: string; path: string; values: unknown; onChange: (value: string[]) => void; multiline?: boolean; unset?: () => void;
}) {
  return <Entries label={label} path={path} items={Array.isArray(values) ? values as string[] : []} create={() => ''} onChange={onChange}
    optional={unset && { set: values !== undefined, unset }}
    render={(value, key, setValue) => <TextField label={label} path={key} value={value} onChange={setValue} multiline={multiline} />} />;
}

function ObjectFields({ values, update, path, text, multiline, date, enums }: {
  values: Values; update: Update; path: string; text?: Record<string, string>; multiline?: Record<string, string>;
  date?: Record<string, string>; enums?: Record<string, [string, Record<string, string>]>;
}) {
  return <div className="sw-fields">
    {Object.entries({ ...text, ...multiline, ...date }).map(([key, label]) =>
      <TextField key={key} label={label} path={`${path}/${key}`} value={values[key]} multiline={key in (multiline ?? {})}
        date={key in (date ?? {})} onChange={(value) => update(put(values, key, value || undefined))} />)}
    {Object.entries(enums ?? {}).map(([key, [label, options]]) =>
      <SelectField key={key} label={label} path={`${path}/${key}`} value={values[key]} options={options}
        onChange={(value) => update(put(values, key, value || undefined))} />)}
  </div>;
}

function ColumnFields({ column, path, update }: { column: Values; path: string; update: Update }) {
  const binding = Object.hasOwn(column, 'metric_id') ? 'metric_id' : 'field_id';
  return <>
    <div className="sw-fields">
      <TextField label="列名" path={`${path}/name`} value={column.name}
        onChange={(value) => update(put(column, 'name', value))} />
      <TextField label="数据类型" path={`${path}/data_type`} value={column.data_type}
        onChange={(value) => update(put(column, 'data_type', value))} />
      <SelectField label="绑定类型" path={`${path}/binding`} value={binding} options={{ field_id: '字段', metric_id: '指标' }} empty={false}
        onChange={(next) => update(put(put(column, binding, undefined), next, ''))} />
      <TextField label={binding === 'field_id' ? '字段 ID' : '指标 ID'} path={`${path}/${binding}`} value={column[binding]}
        onChange={(value) => update(put(column, binding, value))} />
      {([['nullable', '允许空值'], ['is_primary_key', '主键']] as const).map(([key, label]) =>
        <SelectField key={key} label={label} path={`${path}/${key}`} value={column[key]} options={booleanOptions}
          onChange={(value) => update(put(column, key, value === '' ? undefined : value === 'true'))} />)}
    </div>
    <TextField label="列说明" path={`${path}/notes`} value={column.notes} onChange={(value) => update(put(column, 'notes', value || undefined))} multiline />
  </>;
}

function UpstreamFields({ value, path, update }: { value: Values; path: string; update: Update }) {
  const key = Object.hasOwn(value, 'locator') ? 'locator' : 'asset_id';
  const options = { asset_id: '目录资产 ID', locator: '物理位置' };
  return <div className="sw-fields">
    <SelectField label="引用类型" path={`${path}/type`} value={key} options={options} empty={false}
      onChange={(next) => update(put(put(value, key, undefined), next, ''))} />
    <TextField label={options[key]} path={`${path}/${key}`} value={value[key]} onChange={(next) => update(put(value, key, next))} />
    <TextField label="上游说明" path={`${path}/note`} value={value.note} onChange={(next) => update(put(value, 'note', next || undefined))} />
  </div>;
}

function AssetFields({ values, update }: { values: Values; update: Update }) {
  const set = (key: string) => (value: unknown) => update(put(values, key, value));
  const unset = (key: string) => () => set(key)(undefined);
  const partition = values.partitioning as Values | undefined;
  return <>
    <fieldset className="sw-form-section">
      <legend>业务语义</legend>
      <ObjectFields values={values} update={update} path="" text={{ display_name: assetLabels.display_name, domain: assetLabels.domain, business_process: assetLabels.business_process }}
        multiline={{ description: assetLabels.description }} />
      <Strings label="标签" path="/tags" values={values.tags} onChange={set('tags')} unset={unset('tags')} />
      <Strings label="使用说明" path="/usage_notes" values={values.usage_notes} onChange={set('usage_notes')} unset={unset('usage_notes')} multiline />
    </fieldset>
    <fieldset className="sw-form-section">
      <legend>数据结构</legend>
      <Entries label="列" path="/columns" items={values.columns as Values[]} create={() => ({ name: '', data_type: '', field_id: '' })}
        onChange={set('columns')} render={(column, path, change) => <ColumnFields column={column} path={path} update={change} />} />
      <ObjectFields values={values} update={update} path="" text={{ grain: assetLabels.grain }} />
      <Entries label="粒度列组" path="/grain_columns" items={(values.grain_columns ?? []) as string[][]} create={() => ['']}
        onChange={(groups) => set('grain_columns')(groups.length ? groups : undefined)}
        render={(group, path, change) => <Strings label="粒度列" path={path} values={group} onChange={change} />} />
      <div className="sw-entries" data-field-path="/partitioning" tabIndex={-1}>
        <div className="sw-entry-heading"><strong>分区</strong>
          <Button type="button" variant="outline" size="sm"
            onClick={() => set('partitioning')(partition ? undefined : { keys: [''] })}>{partition ? '移除分区' : '添加分区'}</Button>
        </div>
        {partition && <>
          <ObjectFields values={partition} update={set('partitioning')} path="/partitioning" text={{ type: '分区类型' }} />
          <Strings label="分区列" path="/partitioning/keys" values={partition.keys}
            onChange={(keys) => set('partitioning')({ ...partition, keys })} />
        </>}
      </div>
    </fieldset>
    <fieldset className="sw-form-section">
      <legend>生命周期</legend>
      <ObjectFields values={values} update={update} path="" date={{ deprecated_at: assetLabels.deprecated_at }}
        text={{ deprecation_reason: assetLabels.deprecation_reason, replaced_by: assetLabels.replaced_by }}
        enums={{ status: [assetLabels.status, statusOptions], refresh_frequency: [assetLabels.refresh_frequency, refreshOptions] }} />
    </fieldset>
    <fieldset className="sw-form-section">
      <legend>上游与质量</legend>
      <Entries label="上游" path="/upstream" items={(values.upstream ?? []) as Values[]} create={() => ({ asset_id: '' })}
        optional={{ set: values.upstream !== undefined, unset: unset('upstream') }}
        onChange={set('upstream')} render={(value, path, change) => <UpstreamFields value={value} path={path} update={change} />} />
      <Entries label="已知问题" path="/known_issues" items={(values.known_issues ?? []) as Values[]} create={() => ({ description: '' })}
        optional={{ set: values.known_issues !== undefined, unset: unset('known_issues') }}
        onChange={set('known_issues')} render={(value, path, change) => (
          <ObjectFields values={value} update={change} path={path} text={{ reference: '参考位置' }} multiline={{ description: '问题描述' }}
            date={{ since: '发现日期' }} enums={{ severity: ['严重程度', { low: '低', medium: '中', high: '高' }] }} />
        )} />
      <ObjectFields values={values} update={update} path="" multiline={{ quality_notes: assetLabels.quality_notes }} />
    </fieldset>
  </>;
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
              field.scrollIntoView({ block: 'center' });
              field.focus({ preventScroll: true });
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
    for (let current = path; current && current !== '/'; current = current.slice(0, current.lastIndexOf('/'))) {
      const selector = `[data-field-path="${CSS.escape(current)}"]`;
      const field = form.current?.querySelector<HTMLElement>(`:is(input, textarea, select)${selector}`) ??
        form.current?.querySelector<HTMLElement>(selector);
      if (field) return field;
    }
    return null;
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
