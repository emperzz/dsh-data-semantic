import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { checkPath, digest, materialBinding, materialManifest, MaterialSourceChanged, publishMaterial } from './material.ts';
import { join } from 'node:path';
import { parse } from 'csv-parse/sync';
import { sqliteDiscoveryId } from 'dsh-semantic-core';
import { hasDescription, loadDescriptions } from '../headless/descriptions.ts';
import { withSQLite } from './run.ts';
import { snapshotMount } from './single.ts';
import { birdDatabases, fingerprintSnapshot, snapshotVersion, type SnapshotFingerprint } from './snapshot.ts';

const fields = ['original_column_name', 'column_name', 'column_description', 'data_format', 'value_description'] as const;
export type DescriptionRecord = Record<typeof fields[number], string> & { column: string; source: string; record: number };
type Table = { name: string; columns: string[]; records: DescriptionRecord[] };
export type DescriptionMaterial = { databases: { id: string; tables: Table[] }[] };
type Issue = 'missing_file' | 'unknown_table' | 'ambiguous_table' | 'duplicate_table' | 'invalid_csv' | 'encoding' |
  'unknown_column' | 'ambiguous_column' | 'duplicate_column' | 'missing_column' | 'empty' | 'replacement_character';
type Diagnostic = { code: Issue; source: string; record?: number; column?: string };
type Coverage = Record<'databases' | 'tables' | 'columns', [covered: number, total: number]>;
export type DescriptionPreview = { version: string; coverage: Coverage; diagnostics: Diagnostic[] };

function rows(bytes: Buffer, fallback: () => void): string[][] {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch {
    // Legacy Dev files contain Windows punctuation. Never replace unassigned bytes silently.
    fallback();
    text = new TextDecoder('windows-1252', { fatal: true }).decode(bytes);
    if (/[\u0081\u008d\u008f\u0090\u009d]/u.test(text)) throw new Error();
  }
  if (text.includes('\0')) throw new Error();
  const [header, ...records]: string[][] = parse(text, { relax_column_count: true });
  if (!header || fields.some((name, i) => header[i]?.trim() !== name) ||
      header.slice(fields.length).some(value => value.trim())) throw new Error();
  return records;
}

function matches(name: string, candidates: string[]) {
  if (candidates.includes(name)) return [name];
  const key = name.trim().toLowerCase();
  return key ? candidates.filter(candidate => candidate.trim().toLowerCase() === key) : [];
}

function bindRows(table: Table, source: string, bytes: Buffer, diagnostics: Diagnostic[]) {
  let data;
  try { data = rows(bytes, () => diagnostics.push({ code: 'encoding', source })); }
  catch { diagnostics.push({ code: 'invalid_csv', source }); return; }
  const seen = new Map<string, DescriptionRecord[]>();
  for (const [index, values] of data.entries()) {
    if (!values.some(value => value.trim())) continue;
    const record = index + 2; // Logical record number, including the header.
    if (values.slice(fields.length).some(value => value.trim())) {
      diagnostics.push({ code: 'invalid_csv', source, record });
      continue;
    }
    if (values.some(value => value.includes('\ufffd'))) diagnostics.push({ code: 'replacement_character', source, record });
    const [original_column_name, column_name = '', column_description = '', data_format = '', value_description = ''] = values;
    const found = matches(original_column_name, table.columns);
    if (found.length !== 1) {
      diagnostics.push({ code: found.length ? 'ambiguous_column' : 'unknown_column', source, record, column: original_column_name });
      continue;
    }
    const [column] = found;
    const group = seen.get(column) ?? [];
    group.push({ column, source, record, original_column_name, column_name, column_description, data_format, value_description });
    seen.set(column, group);
  }
  for (const column of table.columns) {
    const group = seen.get(column);
    if (!group) diagnostics.push({ code: 'missing_column', source, column });
    else if (group.length > 1) {
      for (const { record } of group) diagnostics.push({ code: 'duplicate_column', source, column, record });
    } else {
      table.records.push(group[0]);
      if (!hasDescription(group[0])) diagnostics.push({ code: 'empty', source, column, record: group[0].record });
    }
  }
}

function sourceFiles(root: string, db: string) {
  const dir = join(root, db, 'database_description');
  if (!lstatSync(dir, { throwIfNoEntry: false })) return [];
  checkPath(dir, 'directory');
  // Never construct a file path from a SQLite name or a model argument.
  return readdirSync(dir).filter(file => /\.csv$/iu.test(file)).sort().map(file => {
    const filename = join(dir, file);
    checkPath(filename, 'file');
    const bytes = readFileSync(filename);
    checkPath(filename, 'file');
    const source = db + '/database_description/' + file;
    return { table: file.slice(0, -4), bytes, fingerprint: { source, sha256: digest(bytes) } };
  });
}

function descriptionCoverage(material: DescriptionMaterial) {
  const coverage: Coverage = { databases: [0, material.databases.length], tables: [0, 0], columns: [0, 0] };
  for (const database of material.databases) {
    let covered = false;
    for (const table of database.tables) {
      const count = table.records.filter(hasDescription).length;
      coverage.columns[0] += count;
      coverage.columns[1] += table.columns.length;
      coverage.tables[1]++;
      if (count) { coverage.tables[0]++; covered = true; }
    }
    if (covered) coverage.databases[0]++;
  }
  return coverage;
}

export function frozenCoverage(root: string, snapshot: SnapshotFingerprint, version: string) {
  const binding = descriptionBinding(root, snapshot, version);
  try { return descriptionCoverage(loadDescriptions(binding)); }
  catch (error) {
    if (error instanceof Error && error.message === 'description_digest') throw new Error('原生说明已变化。');
    throw error;
  }
}

export async function inspectDescriptions(dbRoot: string, snapshot: SnapshotFingerprint) {
  const original = await birdDatabases(dbRoot, []);
  const checked = await fingerprintSnapshot(original);
  const snapshotId = snapshotVersion(checked.manifest);
  if (snapshotVersion(snapshot) !== snapshotId) throw new Error('原生说明的候选库与批次快照不一致。');
  const sources: { source: string; sha256: string }[] = [];
  const material: DescriptionMaterial = { databases: [] };
  const diagnostics: Diagnostic[] = [];
  await withSQLite(async sqlite => {
    sqlite.configure({ kind: 'directory', path: original.db_root });
    for (const { db_id, path, database_id } of original.databases) {
      const { relations } = await sqlite.metadata(database_id);
      const tables: Table[] = relations.filter(r => r.kind === 'table').map(({ name, columns }) =>
        ({ name, columns: columns.map(c => c.name), records: [] }));
      material.databases.push({ id: sqliteDiscoveryId({ kind: 'directory', path: snapshotMount }, path), tables });
      const files = new Map<string, { source: string; bytes: Buffer }[]>();
      const names = tables.map(t => t.name);
      for (const { table, bytes, fingerprint } of sourceFiles(original.db_root, db_id!)) {
        const { source } = fingerprint;
        sources.push(fingerprint);
        const found = matches(table, names);
        if (found.length !== 1) {
          diagnostics.push({ code: found.length ? 'ambiguous_table' : 'unknown_table', source });
          continue;
        }
        const group = files.get(found[0]) ?? [];
        group.push({ source, bytes });
        files.set(found[0], group);
      }
      for (const table of tables) {
        const group = files.get(table.name);
        if (!group) diagnostics.push({ code: 'missing_file', source: db_id + '/database_description/' + table.name + '.csv' });
        else if (group.length > 1) {
          for (const { source } of group) diagnostics.push({ code: 'duplicate_table', source });
        } else bindRows(table, group[0].source, group[0].bytes, diagnostics);
      }
    }
  });
  function verifySource() {
    const current = original.databases.flatMap(db => sourceFiles(original.db_root, db.db_id!).map(file => file.fingerprint));
    if (JSON.stringify(current) !== JSON.stringify(sources)) throw new Error('原生说明已变化，请重新预检。');
    checked.verifyStable();
  }
  verifySource();
  const { manifest, version } = materialManifest('descriptions', snapshotId, material, sources);
  const preview: DescriptionPreview = { version, coverage: descriptionCoverage(material), diagnostics };
  return { preview, material, manifest, verifySource };
}

export function descriptionBinding(root: string, snapshot: SnapshotFingerprint, version: string) {
  return materialBinding('descriptions', root, snapshot, version);
}

export async function publishDescriptions(root: string, dbRoot: string, snapshot: SnapshotFingerprint, version: string) {
  const { preview, manifest, material, verifySource } = await inspectDescriptions(dbRoot, snapshot)
    .catch(error => { throw new MaterialSourceChanged(error); });
  if (version !== preview.version) throw new MaterialSourceChanged();
  if (!preview.coverage.columns[0]) throw new Error('无有效原生说明。');
  return publishMaterial('descriptions', root, snapshot, version, manifest, material, verifySource);
}
