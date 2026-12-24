import { createHash } from 'node:crypto';
import { chmodSync, constants, copyFileSync, createReadStream, lstatSync, mkdirSync, mkdtempSync, readdirSync,
  realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';
import { snapshotIdentity } from 'dsh-semantic-core';
import { isRecord, parseJson, readText } from './inputs.ts';
import { completeCandidates, type DatasetKind } from './dataset.ts';
import { discoverDatabases, type Discovery } from './run.ts';

export async function candidateDatabases(root: string, targets: string[], kind: DatasetKind = 'bird-dev'): Promise<Discovery> {
  const original = await discoverDatabases(root);
  const databases = original.databases.filter(({ db_id }) => db_id !== null);
  if (original.discovery_warning || !completeCandidates(databases.map(db => db.db_id), kind) ||
      !targets.every((id) => databases.some(({ db_id }) => db_id === id))) {
    throw new Error('需要完整的候选库，其中应包含所选题的目标库。');
  }
  return { ...original, databases };
}

export async function stageSnapshot(original: Discovery, snapshot: string): Promise<Discovery> {
  mkdirSync(snapshot);
  if (process.platform !== 'win32') chmodSync(snapshot, 0o755);
  for (const { path } of original.databases) {
    const [directory, filename] = path.split('/');
    const source = join(original.db_root, directory, filename);
    const before = snapshotIdentity(source);
    const candidate = join(snapshot, directory);
    mkdirSync(candidate);
    if (process.platform !== 'win32') chmodSync(candidate, 0o755);
    const copy = join(candidate, filename);
    copyFileSync(source, copy, constants.COPYFILE_EXCL);
    if (process.platform !== 'win32') chmodSync(copy, 0o444);
    if (snapshotIdentity(source) !== before) throw new Error('SQLite 源文件在复制期间发生了变化。');
  }
  const grading = await discoverDatabases(snapshot);
  if (grading.discovery_warning || grading.databases.length !== original.databases.length ||
      grading.databases.some(({ path }) => !original.databases.some((source) => source.path === path))) {
    throw new Error('评分快照映射不完整。');
  }
  return grading;
}

export async function fingerprintSnapshot(grading: Discovery) {
  const manifest = [];
  const identities = new Map<string, string>();
  for (const database of grading.databases) {
    const file = join(grading.db_root, database.path);
    const identity = snapshotIdentity(file);
    const { size: bytes } = statSync(file);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    identities.set(file, identity);
    manifest.push({ ...database, sha256: hash.digest('hex'), bytes });
  }
  const verifyStable = () => {
    for (const [file, identity] of identities) {
      if (snapshotIdentity(file) !== identity) throw new Error('批次 SQLite 快照在执行期间发生了变化。');
    }
  };
  verifyStable();
  return { manifest, verifyStable };
}

export type SnapshotFingerprint = Awaited<ReturnType<typeof fingerprintSnapshot>>['manifest'];
export type SnapshotFile = Pick<SnapshotFingerprint[number], 'path' | 'bytes' | 'sha256'>;

function contentManifest(fingerprints: readonly SnapshotFile[]) {
  return { format_version: 1, files: fingerprints.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 }))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0) };
}

export function snapshotVersion(fingerprints: readonly SnapshotFile[]) {
  return createHash('sha256').update(JSON.stringify(contentManifest(fingerprints))).digest('hex');
}

export function validSnapshotVersion(value: unknown): value is string {
  return typeof value === 'string' && value.length === 64 && /^[a-f0-9]+$/u.test(value);
}

type PathKind = 'directory' | 'file';

export function isCanonicalPath(path: string, kind: PathKind, info = lstatSync(path)) {
  return (kind === 'directory' ? info.isDirectory() : info.isFile() && info.nlink === 1) &&
    realpathSync.native(path) === path;
}

function checkPath(path: string, kind: PathKind, optional = false) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info && optional) return false;
  if (!info || !isCanonicalPath(path, kind, info)) throw new Error('共享快照位置或文件类型无效。');
  return true;
}

function checkDatabases(root: string, fingerprints: SnapshotFingerprint) {
  const directories = fingerprints.map(({ path }) => dirname(path));
  if (JSON.stringify(readdirSync(root).sort()) !== JSON.stringify(directories.sort())) {
    throw new Error('共享快照候选库目录不完整。');
  }
  for (const { path } of fingerprints) {
    const [directory, filename] = path.split('/');
    const parent = join(root, directory);
    checkPath(parent, 'directory');
    checkPath(join(parent, filename), 'file');
    if (readdirSync(parent).some((entry) => entry !== filename)) throw new Error('共享快照候选库目录包含额外文件。');
  }
}

export async function readSharedSnapshot(root: string, expected: SnapshotFingerprint) {
  const version = dirname(root);
  const id = snapshotVersion(expected);
  if (version !== join(dirname(version), id)) throw new Error('共享快照版本与候选库指纹不符。');
  const file = join(version, 'manifest.json');
  const checkPaths = () => {
    checkPath(dirname(version), 'directory');
    checkPath(version, 'directory');
    checkPath(root, 'directory');
    checkPath(file, 'file');
    checkDatabases(root, expected);
  };
  checkPaths();
  const raw = readText(file);
  const manifest = parseJson(raw);
  if (!isRecord(manifest) || manifest.snapshot_id !== id || manifest.format_version !== 1 ||
      JSON.stringify(manifest.files) !== JSON.stringify(contentManifest(expected).files)) {
    throw new Error('共享快照清单与候选库指纹不符。');
  }
  const grading = await discoverDatabases(root);
  const checked = await fingerprintSnapshot(grading);
  if (grading.discovery_warning || snapshotVersion(checked.manifest) !== id) throw new Error('共享快照数据库内容与清单不符。');
  const verifyStable = () => {
    checkPaths();
    if (readText(file) !== raw) throw new Error('共享快照清单在执行期间发生了变化。');
    checked.verifyStable();
  };
  verifyStable();
  return { grading, manifest: checked.manifest, verifyStable };
}

export async function publishSharedSnapshot(runRoot: string, original: Discovery, expected: SnapshotFingerprint,
  verifySource: () => Promise<void>) {
  const id = snapshotVersion(expected);
  const store = join(runRoot, 'snapshots');
  checkPath(runRoot, 'directory');
  mkdirSync(store, { mode: 0o700, recursive: true });
  checkPath(store, 'directory');
  const version = join(store, id);
  const lockFile = join(store, `.lock-${id}`);
  checkPath(lockFile, 'file', true);
  // SQLite releases the per-version lock when the publishing process exits.
  const lock = new DatabaseSync(lockFile, { timeout: 0 });
  const deadline = performance.now() + 300_000;
  try {
    for (;;) {
      try { lock.exec('BEGIN EXCLUSIVE'); break; }
      catch (error) {
        if (!isRecord(error) || (error.errcode !== 5 && error.errcode !== 6) || performance.now() >= deadline) throw error;
        await setTimeout(100);
      }
    }
    checkPath(store, 'directory');
    if (!checkPath(version, 'directory', true)) {
      const temporary = mkdtempSync(join(store, '.prepare-'));
      try {
        const staged = await stageSnapshot(original, join(temporary, 'databases'));
        const checked = await fingerprintSnapshot(staged);
        if (snapshotVersion(checked.manifest) !== id) throw new Error('SQLite 源文件内容与预检快照不符。');
        const manifest = { ...contentManifest(expected), snapshot_id: id };
        writeFileSync(join(temporary, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', flush: true });
        await verifySource();
        checked.verifyStable();
        renameSync(temporary, version);
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    }
    const snapshot = await readSharedSnapshot(join(version, 'databases'), expected);
    return { id, ...snapshot };
  } finally {
    lock.close();
  }
}
