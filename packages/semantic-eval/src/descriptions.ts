import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'csv-parse/sync';
import { sqliteDiscoveryId } from 'dsh-semantic-core';
import { hasDescription } from '../headless/descriptions.ts';
import { withSQLite } from './run.ts';
import { snapshotMount } from './single.ts';
import { birdDatabases, fingerprintSnapshot, snapshotVersion, validSnapshotVersion, type SnapshotFingerprint } from './snapshot.ts';

const fields = ['original_column_name', 'column_name', 'column_description', 'data_format', 'value_description'] as const;
export type DescriptionRecord = Record<typeof fields[number], string> & { column: string; source: string; record: number };
type Table = { name: string; columns: string[]; records: DescriptionRecord[] };
export type DescriptionMaterial = { databases: { id: string; tables: Table[] }[] };
type Issue = 'missing_file' | 'unknown_table' | 'ambiguous_table' | 'duplicate_table' | 'invalid_csv' | 'encoding' |
  'unknown_column' | 'ambiguous_column' | 'duplicate_column' | 'missing_column' | 'empty' | 'replacement_character';
type Diagnostic = { code: Issue; source: string; record?: number; column?: string };
type Coverage = Record<'databases' | 'tables' | 'columns', [covered: number, total: number]>;
export type DescriptionPreview = { version: string; coverage: Coverage; diagnostics: Diagnostic[] };

const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const parser = 'bird-native-csv-v1';
function checkPath(path: string, directory: boolean) {
  const stats = lstatSync(path);
  if (realpathSync.native(path) !== path || !(directory ? stats.isDirectory() : stats.isFile() && stats.nlink === 1)) {
    throw new Error('原生说明路径无效。');
  }
}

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
  checkPath(dir, true);
  // Never construct a file path from a SQLite name or a model argument.
  return readdirSync(dir).filter(file => /\.csv$/iu.test(file)).sort().map(file => {
    const filename = join(dir, file);
    checkPath(filename, false);
    const bytes = readFileSync(filename);
    checkPath(filename, false);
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
  const raw = readFileSync(binding.file);
  if (digest(raw) !== binding.sha256) throw new Error('原生说明已变化。');
  return descriptionCoverage(JSON.parse(raw.toString('utf8')));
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
  const manifest = { parser, snapshotId, sources, sha256: digest(JSON.stringify(material)) };
  const preview: DescriptionPreview = { version: digest(JSON.stringify(manifest)), coverage: descriptionCoverage(material), diagnostics };
  return { preview, material, manifest, verifySource };
}

function verifyFiles(dir: string, version: string, snapshot: SnapshotFingerprint) {
  checkPath(dir, true);
  const manifestFile = join(dir, 'manifest.json');
  const file = join(dir, 'material.json');
  checkPath(manifestFile, false);
  checkPath(file, false);
  const raw = readFileSync(manifestFile);
  if (digest(raw) !== version) throw new Error('原生说明清单与版本不符。');
  const manifest = JSON.parse(raw.toString('utf8'));
  if (manifest.parser !== parser || manifest.snapshotId !== snapshotVersion(snapshot) ||
      digest(readFileSync(file)) !== manifest.sha256) throw new Error('原生说明内容或数据库版本不符。');
  return { version, file, sha256: manifest.sha256 as string };
}

export function descriptionBinding(root: string, snapshot: SnapshotFingerprint, version: string) {
  if (!validSnapshotVersion(version)) throw new Error('原生说明版本无效。');
  const store = join(root, 'descriptions');
  checkPath(store, true);
  return verifyFiles(join(store, version), version, snapshot);
}

export class DescriptionSourceChanged extends Error {
  constructor(cause?: unknown) { super('原生说明或候选库已变化，请重新预检。', { cause }); }
}

export async function publishDescriptions(root: string, dbRoot: string, snapshot: SnapshotFingerprint, version: string) {
  const { preview, manifest, material, verifySource } = await inspectDescriptions(dbRoot, snapshot)
    .catch(error => { throw new DescriptionSourceChanged(error); });
  if (version !== preview.version) throw new DescriptionSourceChanged();
  if (!preview.coverage.columns[0]) throw new Error('无有效原生说明。');
  const store = join(root, 'descriptions');
  checkPath(root, true);
  mkdirSync(store, { recursive: true, mode: 0o700 });
  checkPath(store, true);
  const directory = join(store, version);
  if (!lstatSync(directory, { throwIfNoEntry: false })) {
    const staged = mkdtempSync(join(store, '.prepare-'));
    try {
      writeFileSync(join(staged, 'manifest.json'), JSON.stringify(manifest), { flag: 'wx', flush: true });
      const file = join(staged, 'material.json');
      writeFileSync(file, JSON.stringify(material), { flag: 'wx', flush: true });
      if (process.platform !== 'win32') chmodSync(file, 0o444);
      verifyFiles(staged, version, snapshot);
      try { verifySource(); } catch (error) { throw new DescriptionSourceChanged(error); }
      // Atomic directory rename cannot overwrite a complete competing publication.
      try { renameSync(staged, directory); }
      catch (error) { if (!lstatSync(directory, { throwIfNoEntry: false })) throw error; }
    } finally { rmSync(staged, { recursive: true, force: true }); }
  }
  return descriptionBinding(root, snapshot, version);
}
