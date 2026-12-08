import { createHash } from 'node:crypto';
import { chmodSync, constants, copyFileSync, createReadStream, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { snapshotIdentity } from 'dsh-semantic-core';
import { discoverDatabases, type Discovery } from './run.ts';

export async function birdDatabases(root: string, targets: string[]): Promise<Discovery> {
  const original = await discoverDatabases(root);
  const databases = original.databases.filter(({ db_id }) => db_id !== null);
  if (original.discovery_warning || databases.length !== 11 ||
      !targets.every((id) => databases.some(({ db_id }) => db_id === id))) {
    throw new Error('需要可完整发现的 11 个 BIRD Dev 候选库，其中应包含所选题的目标库。');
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
