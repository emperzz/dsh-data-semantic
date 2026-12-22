import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DescriptionMaterial, DescriptionRecord } from '../src/descriptions.ts';

export const descriptionTool = 'read_database_description';
export const descriptionMount = '/bird-descriptions.json';
export type DescriptionBinding = { file: string; version: string; sha256: string };
export type DescriptionScope = { database_id: string; table: string; column?: string; cursor?: number };
const contentFields = ['column_name', 'column_description', 'data_format', 'value_description'] as const;

export function hasDescription(row: DescriptionRecord) {
  return contentFields.some(key => row[key].trim());
}

export function loadDescriptions({ file, sha256 }: DescriptionBinding): DescriptionMaterial {
  const bytes = readFileSync(file);
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('description_digest');
  return JSON.parse(bytes.toString('utf8'));
}

// Keep logical record numbers across fragments. Split on Unicode code points, never on UTF-16 halves.
function* fragments(row: DescriptionRecord) {
  if (Buffer.byteLength(JSON.stringify(row)) <= 12000) { yield row; return; }
  const fields = contentFields.map(key => [...row[key]]);
  const parts = Math.ceil(Math.max(...fields.map(f => f.length)) / 384);
  for (let i = 0; i < parts; i++) {
    const part = { ...row, part: i + 1, parts };
    contentFields.forEach((key, j) => { part[key] = fields[j].slice(384 * i, 384 * (i + 1)).join(''); });
    yield part;
  }
}

export function readDescription(binding: DescriptionBinding, scope: DescriptionScope) {
  const { database_id, table, column, cursor = 0 } = scope;
  const result = (status: 'invalid' | 'read_error' | 'not_found' | 'unavailable' | 'ok' | 'empty',
    records: DescriptionRecord[] = [], next_cursor: number | null = null) =>
    ({ version: binding.version, status, records, truncated: next_cursor !== null, next_cursor });
  const identifier = (s: unknown) => typeof s === 'string' && !!s.trim() && s.length <= 1024 && !s.includes('\0');
  if (!identifier(database_id) || !identifier(table) || (column !== undefined && !identifier(column)) ||
      !Number.isSafeInteger(cursor) || cursor < 0 || Object.keys(scope).some(k => !['database_id', 'table', 'column', 'cursor'].includes(k))) {
    return result('invalid');
  }
  try {
    const database = loadDescriptions(binding).databases.find(d => d.id === database_id);
    if (!database) return result('invalid');
    const selected = database.tables.find(t => t.name === table);
    if (!selected || (column !== undefined && !selected.columns.includes(column))) return result('not_found');
    const records: DescriptionRecord[] = [];
    let index = 0, bytes = 0;
    const page = (next: number | null) => ({
      ...result(records.some(hasDescription) ? 'ok' : 'empty', records, next),
      ...(database.overview && cursor === 0 && { overview: database.overview }),
    });
    for (const row of selected.records) {
      if (column !== undefined && column !== row.column) continue;
      for (const part of fragments(row)) {
        if (index++ < cursor) continue;
        bytes += Buffer.byteLength(JSON.stringify(part));
        if (bytes > 15000 || records.length === 8) return records.length ? page(index - 1) : result('read_error');
        records.push(part);
      }
    }
    return records.length ? page(null) : result(cursor ? 'invalid' : 'unavailable');
  } catch { return result('read_error'); }
}
