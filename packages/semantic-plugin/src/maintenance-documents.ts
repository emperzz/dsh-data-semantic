import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { SQLiteSourceError, type SQLiteSources } from 'dsh-semantic-core';
import { writeDocuments } from '../../semantic-eval/headless/descriptions.ts';
import { inspectDescriptions } from '../../semantic-eval/src/descriptions.ts';
import { digest, documentFormat } from '../../semantic-eval/src/material.ts';
import { managedDataset } from './evaluation-datasets.ts';
import { checkLocalPath, workspace } from './evaluation-environment.ts';

type Dataset = NonNullable<ReturnType<typeof managedDataset>>;
const marker = '.semantic-documents.json';
const destination = (home: string) => join(home, workspace, 'database-documents');

function sourceFor(dataset: Dataset, name: string) {
  if (name === '*') return { kind: 'directory' as const, path: dataset.dbRoot };
  if (!dataset.databases.includes(name)) throw new SQLiteSourceError(422, '未知候选库。');
  return { kind: 'file' as const, path: join(dataset.dbRoot, name, name + '.sqlite') };
}

function release(dataset: Dataset) {
  return documentFormat + '/' + digest(readFileSync(join(dirname(dataset.dbRoot), '.ready.json')));
}

function readGrant(home: string) {
  const dir = destination(home);
  checkLocalPath(dir);
  checkLocalPath(join(dir, marker));
  const grant = JSON.parse(readFileSync(join(dir, marker), 'utf8'));
  if (grant.format !== 1 || typeof grant.candidate !== 'string' || !Array.isArray(grant.files))
    throw new Error('评测文档目录已被占用。');
  return grant as { candidate: string; release: string; files: string[] };
}

export function documentsAuthorized(home: string) {
  try {
    if (!lstatSync(destination(home), { throwIfNoEntry: false })) return true;
    const dataset = managedDataset(home);
    if (!dataset) return false;
    const grant = readGrant(home);
    const expected = sourceFor(dataset, grant.candidate);
    const config = join(home, 'semantic-sqlite-source.json');
    checkLocalPath(config);
    const source = JSON.parse(readFileSync(config, 'utf8'));
    return grant.release === release(dataset) && expected.kind === source.kind && expected.path === source.path;
  } catch { return false; }
}

export async function restoreDocuments(home: string, sources: SQLiteSources) {
  const config = join(home, 'semantic-sqlite-source.json');
  if (!existsSync(config) || (existsSync(destination(home)) && documentsAuthorized(home))) return;
  checkLocalPath(config);
  const saved = readFileSync(config, 'utf8');
  const source = JSON.parse(saved);
  const dataset = managedDataset(home);
  if (!dataset) return;
  const candidate = ['*', ...dataset.databases].find(name => {
    const expected = sourceFor(dataset, name);
    return expected.kind === source.kind && expected.path === source.path;
  });
  if (candidate) await configureDocuments(home, sources, dataset, candidate, () => readFileSync(config, 'utf8') === saved);
}

export async function configureDocuments(home: string, sources: SQLiteSources, dataset: Dataset, candidate: string,
  stillCurrent = () => true) {
  const source = sourceFor(dataset, candidate);
  const stamp = release(dataset);
  const dir = destination(home);
  if (!stillCurrent()) throw new SQLiteSourceError(409, '评测来源已变更，请重新配置。');
  if (existsSync(dir) && documentsAuthorized(home) && readGrant(home).candidate === candidate)
    return sources.configure(source);
  const temp = join(home, 'tmp');
  checkLocalPath(join(home, workspace));
  checkLocalPath(temp);
  mkdirSync(temp, { recursive: true });
  const stage = mkdtempSync(join(temp, 'documents-'));
  try {
    const next = join(stage, 'next');
    const checked = await inspectDescriptions(dataset.dbRoot, undefined, dataset.id);
    const files = writeDocuments(next, checked.material, candidate === '*' ? undefined : candidate);
    writeFileSync(join(next, marker), JSON.stringify({ format: 1, candidate, release: stamp, files }), { flag: 'wx' });
    checked.verifySource();
    if (!stillCurrent() || !managedDataset(home) || stamp !== release(dataset))
      throw new SQLiteSourceError(409, '评测来源已变更，请重新配置。');
    // Exchange the complete directory synchronously with the source grant. Never remove operator files.
    checkLocalPath(dir);
    if (existsSync(dir)) {
      const expected = new Set(readGrant(home).files.concat(marker));
      for (const file of readdirSync(dir, { recursive: true, withFileTypes: true })) {
        const path = join(file.parentPath, file.name);
        checkLocalPath(path);
        const local = relative(dir, path).replaceAll('\\', '/');
        if (file.isDirectory() ? ![...expected].some(key => key.startsWith(local + '/')) : !expected.has(local))
          throw new SQLiteSourceError(409, '业务文档目录含自有文件，请移至工作区其他位置后重试。');
      }
      renameSync(dir, join(stage, 'previous'));
    }
    try {
      renameSync(next, dir);
      return sources.configure(source);
    } catch (error) {
      if (existsSync(dir)) renameSync(dir, next);
      if (existsSync(join(stage, 'previous'))) renameSync(join(stage, 'previous'), dir);
      throw error;
    }
  } finally { rmSync(stage, { recursive: true, force: true }); }
}
