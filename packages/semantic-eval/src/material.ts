import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { completeCandidates } from './dataset.ts';
import { isCanonicalPath, snapshotVersion, validSnapshotVersion, type SnapshotFingerprint } from './snapshot.ts';

export type MaterialKind = 'descriptions' | 'semantic';
export const documentFormat = 'business-documents-v1';
const parsers = { descriptions: 'bird-csv-' + documentFormat, semantic: 'bird-semantic-v1' };

export const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
function materialParser(kind: MaterialKind, snapshot: SnapshotFingerprint) {
  return kind === 'descriptions' && completeCandidates(snapshot.map(row => row.db_id), 'kaggledbqa')
    ? 'kaggledbqa-json-' + documentFormat : parsers[kind];
}

export function materialManifest(kind: MaterialKind, snapshot: SnapshotFingerprint, material: unknown, sources?: unknown) {
  const manifest = { parser: materialParser(kind, snapshot), snapshotId: snapshotVersion(snapshot), sources, sha256: digest(JSON.stringify(material)) };
  return { manifest, version: digest(JSON.stringify(manifest)) };
}

export function checkPath(path: string, kind: 'directory' | 'file') {
  if (!isCanonicalPath(path, kind)) throw new Error('资料路径无效。');
}

function verifyFiles(kind: MaterialKind, dir: string, version: string, snapshot: SnapshotFingerprint) {
  checkPath(dir, 'directory');
  const manifestFile = join(dir, 'manifest.json');
  const file = join(dir, 'material.json');
  checkPath(manifestFile, 'file');
  checkPath(file, 'file');
  const raw = readFileSync(manifestFile);
  if (digest(raw) !== version) throw new Error('评测资料清单与版本不符。');
  const manifest = JSON.parse(raw.toString('utf8'));
  if (manifest.parser !== materialParser(kind, snapshot) || manifest.snapshotId !== snapshotVersion(snapshot) ||
      digest(readFileSync(file)) !== manifest.sha256) throw new Error('评测资料内容或数据库版本不符。');
  return { version, file, sha256: manifest.sha256 as string };
}

export function materialBinding(kind: MaterialKind, root: string, snapshot: SnapshotFingerprint, version: string) {
  if (!validSnapshotVersion(version)) throw new Error('评测资料版本无效。');
  const store = join(root, kind);
  checkPath(store, 'directory');
  return verifyFiles(kind, join(store, version), version, snapshot);
}

export class MaterialSourceChanged extends Error {
  constructor(cause?: unknown) { super('评测资料或候选库已变化，请重新预检。', { cause }); }
}

export function publishMaterial(kind: MaterialKind, root: string, snapshot: SnapshotFingerprint, version: string,
  manifest: object, material: unknown, verifySource: () => void) {
  const store = join(root, kind);
  checkPath(root, 'directory');
  mkdirSync(store, { recursive: true, mode: 0o700 });
  checkPath(store, 'directory');
  const directory = join(store, version);
  if (!lstatSync(directory, { throwIfNoEntry: false })) {
    const staged = mkdtempSync(join(store, '.prepare-'));
    try {
      writeFileSync(join(staged, 'manifest.json'), JSON.stringify(manifest), { flag: 'wx', flush: true });
      const file = join(staged, 'material.json');
      writeFileSync(file, JSON.stringify(material), { flag: 'wx', flush: true });
      if (process.platform !== 'win32') chmodSync(file, 0o444);
      verifyFiles(kind, staged, version, snapshot);
      try { verifySource(); } catch (error) { throw new MaterialSourceChanged(error); }
      // Atomic directory rename cannot overwrite a complete competing publication.
      try { renameSync(staged, directory); }
      catch (error) { if (!lstatSync(directory, { throwIfNoEntry: false })) throw error; }
    } finally { rmSync(staged, { recursive: true, force: true }); }
  }
  return materialBinding(kind, root, snapshot, version);
}
