type Document = Record<string, unknown>;
type Change = { path: string; before: unknown; after: unknown };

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

function diffObjects(before: Document, after: Document, parent = ''): Change[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((name) => {
    const previous = Object.hasOwn(before, name) ? before[name] : undefined;
    const next = Object.hasOwn(after, name) ? after[name] : undefined;
    const path = parent ? `${parent} · ${name}` : name;
    if (sameValue(previous, next)) return [];
    if (path === 'columns' && Array.isArray(previous) && Array.isArray(next)) {
      const toEntries = (columns: unknown[]) => columns.filter(isObject).map((column) => [String(column.name), column] as const);
      const oldColumns = Object.fromEntries(toEntries(previous));
      const newColumns = Object.fromEntries(toEntries(next));
      const oldOrder = previous.filter(isObject).map((column) => column.name);
      const newOrder = next.filter(isObject).map((column) => column.name);
      const changes = diffObjects(oldColumns, newColumns, '列');
      if (!sameValue(oldOrder, newOrder)) changes.push({ path: '列顺序', before: oldOrder, after: newOrder });
      return changes;
    }
    if (isObject(previous) && isObject(next)) return diffObjects(previous, next, path);
    return [{ path, before: previous, after: next }];
  });
}

function Value({ value }: { value: unknown }) {
  if (value === undefined) return <span>未设置</span>;
  if (typeof value === 'string') return <span>{value}</span>;
  return <pre>{JSON.stringify(value, null, 2)}</pre>;
}

export function AssetDiff({ before, after }: { before: Document; after: Document }) {
  const changes = diffObjects(before, after);
  return (
    <section aria-label="资产前后差异" className="sw-diff">
      <h4>资产前后差异</h4>
      {changes.length === 0 ? <p>没有内容变化。</p> : (
        <table>
          <thead><tr><th scope="col">维度</th><th scope="col">修改前</th><th scope="col">修改后</th></tr></thead>
          <tbody>{changes.map(({ path, before, after }) => (
            <tr key={path}>
              <th scope="row">{path}<span className="sw-diff-kind">{before === undefined ? '新增' : after === undefined ? '删除' : '修改'}</span></th>
              <td data-diff-side={before === undefined ? undefined : 'deleted'}><Value value={before} /></td>
              <td data-diff-side={after === undefined ? undefined : 'added'}><Value value={after} /></td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </section>
  );
}
