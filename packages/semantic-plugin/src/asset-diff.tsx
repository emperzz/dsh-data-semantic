import type { ModelManifestField } from '../../semantic-core/src/model-manifest.ts';
import { formatJsonPointer } from '../../semantic-core/src/model-path.ts';
import { assetModel, resolveAssetPath } from './asset-metadata.ts';

type Document = Record<string, unknown>;
type Change = {
  path: string[]; before: unknown; after: unknown;
  columnName?: string; columnOrder?: boolean;
};

function isObject(value: unknown): value is Document {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function sameValue(before: unknown, after: unknown): boolean {
  if (before === after) return true;
  if (Array.isArray(before) && Array.isArray(after)) {
    return before.length === after.length && before.every((value, index) => sameValue(value, after[index]));
  }
  return isObject(before) && isObject(after) && Object.keys(before).length === Object.keys(after).length &&
    Object.keys(before).every((name) => Object.hasOwn(after, name) && sameValue(before[name], after[name]));
}

function diffColumns(before: unknown[], after: unknown[]): Change[] {
  const byName = (columns: unknown[]) => new Map(columns.flatMap((column, index) =>
    isObject(column) ? [[String(column.name), { column, index }]] : []));
  const original = byName(before);
  const updated = byName(after);
  const columns = new Map([...original, ...updated]);
  const changes = [...columns].flatMap(([columnName, { index }]) => {
    const previous = original.get(columnName);
    const next = updated.get(columnName);
    const path = ['columns', String(index)];
    if (previous && next) return diffObjects(previous.column, next.column, path, columnName);
    return [{ path, columnName, before: previous?.column, after: next?.column }];
  });
  const oldOrder = [...original.keys()];
  const newOrder = [...updated.keys()];
  if (!sameValue(oldOrder, newOrder)) changes.push({ path: ['columns'], columnOrder: true, before: oldOrder, after: newOrder });
  return changes;
}

function diffObjects(before: Document, after: Document, parent: string[] = [], columnName?: string): Change[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((name) => {
    const previous = Object.hasOwn(before, name) ? before[name] : undefined;
    const next = Object.hasOwn(after, name) ? after[name] : undefined;
    const path = [...parent, name];
    if (sameValue(previous, next)) return [];
    if (!parent.length && name === 'columns' && Array.isArray(previous) && Array.isArray(next)) return diffColumns(previous, next);
    if (isObject(previous) && isObject(next)) return diffObjects(previous, next, path, columnName);
    return [{ path, columnName, before: previous, after: next }];
  });
}

function describeChange(change: Change) {
  let previous: ModelManifestField | undefined;
  const labels = change.path.map((segment, index) => {
    const match = resolveAssetPath(formatJsonPointer(change.path.slice(0, index + 1)));
    const label = match?.field !== previous ? match?.field.label ?? segment : segment;
    previous = match?.field;
    return index === 1 && change.columnName !== undefined ? change.columnName : label;
  });
  const label = labels.join(' · ') + (change.columnOrder ? '顺序' : '');
  const match = resolveAssetPath(formatJsonPointer(change.path));
  return { ...change, label, group: match?.group, description: match?.field.description };
}

function Value({ value }: { value: unknown }) {
  if (value === undefined) return <span>未设置</span>;
  if (typeof value === 'string') return <span>{value}</span>;
  return <pre>{JSON.stringify(value, null, 2)}</pre>;
}

export function AssetDiff({ before, after }: { before: Document; after: Document }) {
  const changes = diffObjects(before, after).map(describeChange);
  return (
    <section aria-label="资产前后差异" className="sw-diff">
      <h4>资产前后差异</h4>
      {changes.length === 0 ? <p>没有内容变化。</p> : (
        <table>
          <thead><tr><th scope="col">维度</th><th scope="col">修改前</th><th scope="col">修改后</th></tr></thead>
          {[...assetModel.groups, undefined].map((group) => {
            const rows = changes.filter((change) => change.group === group);
            if (!rows.length) return null;
            return <tbody key={group?.id ?? 'unmapped'}>
              {group && <tr><th colSpan={3} scope="rowgroup" title={group.description}>{group.label}</th></tr>}
              {rows.map(({ path, label, description, columnName, columnOrder, before, after }) => (
                <tr key={JSON.stringify([path, columnName, columnOrder])}>
                  <th scope="row" title={description}>{label}<span className="sw-diff-kind">{before === undefined ? '新增' : after === undefined ? '删除' : '修改'}</span></th>
                  <td data-diff-side={before === undefined ? undefined : 'deleted'}><Value value={before} /></td>
                  <td data-diff-side={after === undefined ? undefined : 'added'}><Value value={after} /></td>
                </tr>
              ))}
            </tbody>;
          })}
        </table>
      )}
    </section>
  );
}
