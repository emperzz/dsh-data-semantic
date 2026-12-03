import { isPlainObject, type JsonObject } from '../../semantic-core/src/document.ts';
import { formatJsonPointer, parseJsonPointer } from '../../semantic-core/src/model-path.ts';
import type { ChangeDocumentType } from '../../semantic-core/src/changes/types.ts';

export interface ReviewChange {
  path: string;
  before: unknown;
  after: unknown;
  columnName?: string;
  columnOrder?: boolean;
}

export function sameValue(before: unknown, after: unknown): boolean {
  if (before === after) return true;
  if (Array.isArray(before) && Array.isArray(after)) {
    return before.length === after.length && before.every((value, index) => sameValue(value, after[index]));
  }
  return isPlainObject(before) && isPlainObject(after) && Object.keys(before).length === Object.keys(after).length &&
    Object.keys(before).every((name) => Object.hasOwn(after, name) && sameValue(before[name], after[name]));
}

function columnsByName(columns: unknown[]) {
  const indexed = new Map<string, { column: JsonObject; index: number }>();
  for (const [index, column] of columns.entries()) {
    if (!isPlainObject(column) || typeof column.name !== 'string' || !column.name || indexed.has(column.name)) return;
    indexed.set(column.name, { column, index });
  }
  return indexed;
}

export function compareSnapshots(before: JsonObject | undefined, after: JsonObject, type: ChangeDocumentType): ReviewChange[] {
  const changes: ReviewChange[] = [];

  function compareColumns(previous: unknown[], next: unknown[]): boolean {
    const original = columnsByName(previous);
    const current = columnsByName(next);
    if (!original || !current) return false;
    for (const [name, { column, index }] of current) {
      collect(original.get(name)?.column, column, ['columns', String(index)], name);
    }
    for (const [name, { column, index }] of original) {
      if (!current.has(name)) collect(column, undefined, ['columns', String(index)], name);
    }
    const oldOrder = [...original.keys()];
    const newOrder = [...current.keys()];
    if (!sameValue(oldOrder.filter((name) => current.has(name)), newOrder.filter((name) => original.has(name)))) {
      changes.push({ path: '/columns', before: oldOrder, after: newOrder, columnOrder: true });
    }
    return true;
  }

  function collect(previous: unknown, next: unknown, path: string[], columnName?: string): void {
    if (sameValue(previous, next)) return;
    if (type === 'asset' && path.length === 1 && path[0] === 'columns' && Array.isArray(next) &&
        (previous === undefined || Array.isArray(previous)) && compareColumns(previous ?? [], next)) return;
    if (isPlainObject(previous) && isPlainObject(next)) {
      for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
        collect(Object.hasOwn(previous, key) ? previous[key] : undefined, Object.hasOwn(next, key) ? next[key] : undefined,
          [...path, key], columnName);
      }
      return;
    }
    // Arrays without a stable identity use their position. Keep empty arrays visible as values.
    if (Array.isArray(previous) && Array.isArray(next)) {
      for (let index = 0; index < Math.max(previous.length, next.length); index++) {
        collect(previous[index], next[index], [...path, String(index)], columnName);
      }
      return;
    }
    changes.push({ path: formatJsonPointer(path), before: previous, after: next, columnName });
  }

  collect(before ?? {}, after, []);
  return changes;
}

export function locateSnapshotPath(snapshot: JsonObject, pointer: string, removed = false) {
  const segments = parseJsonPointer(pointer);
  if (!segments) return;
  // A removed column can share its old index with a surviving candidate column.
  const limit = removed ? Math.max(0, segments.length - 1) : segments.length;
  let depth = 0;
  let value: unknown = snapshot;
  for (const segment of segments.slice(0, limit)) {
    if (Array.isArray(value) && !/^(0|[1-9][0-9]*)$/u.test(segment)) break;
    if ((!isPlainObject(value) && !Array.isArray(value)) || !Object.hasOwn(value, segment)) break;
    value = (value as JsonObject)[segment];
    depth++;
  }
  return { path: formatJsonPointer(segments.slice(0, depth)), value };
}
