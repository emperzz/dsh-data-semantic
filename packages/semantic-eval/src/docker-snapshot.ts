import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { isRecord } from './inputs.ts';
import type { AnswerContainerIdentity } from './container.ts';
import { snapshotVersion, validSnapshotVersion, type SnapshotFile } from './snapshot.ts';

export const snapshotPublicationTimeoutMs = 900_000;
const label = 'dsh.semantic-eval.snapshot';
type Check = 'info' | 'version';
type CheckDetail = { command: Check; attempts: number; elapsed_ms: number; timed_out: boolean;
  exit_code: number | null; error_code: string | null; exit_signal: string | null };

export class SnapshotCheckError extends Error {
  readonly code: `snapshot_${Check}_${'timeout' | 'failed'}`;
  readonly detail: CheckDetail;

  constructor(detail: CheckDetail) {
    super('Docker snapshot check failed: ' + detail.command);
    this.detail = detail;
    this.code = `snapshot_${detail.command}_${detail.timed_out ? 'timeout' : 'failed'}`;
  }
}

export async function runSnapshotCheck(command: Check, signal: AbortSignal, run: (signal: AbortSignal) => Promise<string>) {
  const start = performance.now();
  for (let attempts = 1; ; attempts++) {
    signal.throwIfAborted();
    const deadline = AbortSignal.timeout(8000);
    try {
      return await run(AbortSignal.any([signal, deadline]));
    } catch (error) {
      signal.throwIfAborted();
      const failure = isRecord(error) ? error : {};
      const timedOut = deadline.aborted && failure.cause === deadline.reason;
      if (timedOut && attempts === 1) {
        await delay(250, undefined, { signal });
        continue;
      }
      throw new SnapshotCheckError({ command, attempts, elapsed_ms: Math.round(performance.now() - start), timed_out: timedOut,
        exit_code: typeof failure.code === 'number' ? failure.code : null,
        error_code: typeof failure.code === 'string' ? failure.code : null,
        exit_signal: typeof failure.signal === 'string' ? failure.signal : null });
    }
  }
}

export const dockerSnapshotSubpath = 'ready/databases';
export const dockerSnapshotVolumeName = (version: string) => 'dsh-semantic-bird-v1-' + version;

export function dockerSnapshotMount({ name, version }: { name: string; version: string }, target: string) {
  return `type=volume,source=${name},target=${target},volume-nocopy,volume-label=${label}=${version}`;
}

// The publisher runs in the pinned answer image so existing batches can use the volume.
const publish = String.raw`
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { snapshotIdentity } from '/runtime/packages/semantic-core/src/sqlite/snapshot.ts';

const manifest = JSON.parse(process.argv[1]);
const ready = '/snapshot/ready';
const stage = '/snapshot/.prepare';
const record = '/version.json';
const expected = JSON.stringify(manifest);
const identity = (root, { path }) => snapshotIdentity(root + '/databases/' + path);
const published = await lstat(ready).catch(error => {
  if (error.code !== 'ENOENT') throw error;
});
if (published) {
  if (!published.isDirectory()) throw new Error('Invalid published directory');
  const saved = JSON.parse(await readFile(ready + record, 'utf8'));
  const directories = await readdir(ready + '/databases');
  if (JSON.stringify(saved.manifest) !== expected || directories.length !== manifest.files.length ||
      !Array.isArray(saved.identities) || saved.identities.length !== manifest.files.length) {
    throw new Error('Published snapshot manifest mismatch');
  }
  for (const [index, file] of manifest.files.entries()) {
    const [directory, filename] = file.path.split('/');
    const entries = await readdir(ready + '/databases/' + directory);
    if (entries.length !== 1 || entries[0] !== filename || identity(ready, file) !== saved.identities[index]) {
      throw new Error('Published database changed');
    }
  }
  console.log('reused');
} else {
  await rm(stage, { recursive: true, force: true });
  await mkdir(stage + '/databases', { recursive: true, mode: 0o755 });
  for (const { path, bytes, sha256 } of manifest.files) {
    const from = '/source/' + path;
    const to = stage + '/databases/' + path;
    const info = await lstat(from);
    if (!info.isFile() || info.size !== bytes) throw new Error('Source size mismatch');
    await mkdir(stage + '/databases/' + path.split('/')[0], { mode: 0o755 });
    const hash = createHash('sha256');
    const input = createReadStream(from, { highWaterMark: 1024 * 1024 });
    input.on('data', chunk => hash.update(chunk));
    await pipeline(input, createWriteStream(to, { flags: 'wx', mode: 0o444, flush: true }));
    if ((await lstat(to)).size !== bytes || hash.digest('hex') !== sha256) {
      throw new Error('Copied database digest mismatch');
    }
    await chmod(to, 0o444);
  }
  const identities = manifest.files.map(file => identity(stage, file));
  await writeFile(stage + record, JSON.stringify({ manifest, identities }), { mode: 0o444, flag: 'wx', flush: true });
  await rename(stage, ready);
  console.log('published');
}
`;

export async function prepareDockerSnapshot(source: string, files: readonly SnapshotFile[],
  { image, target: { args, daemon } }: AnswerContainerIdentity, signal: AbortSignal) {
  const directories = new Set<string>();
  for (const file of files) {
    const [directory, filename, extra] = file.path.split('/');
    if (!directory || directory === '.' || directory === '..' || /[\\:\0]/u.test(directory) ||
        filename !== directory + '.sqlite' || extra !== undefined || directories.has(directory) ||
        !Number.isSafeInteger(file.bytes) || file.bytes <= 0 || !validSnapshotVersion(file.sha256)) {
      throw new Error('Invalid database snapshot manifest');
    }
    directories.add(directory);
  }
  if (!directories.size) throw new Error('Empty database snapshot manifest');
  const version = snapshotVersion(files);
  const name = dockerSnapshotVolumeName(version);
  const docker = async (parameters: string[], timeout = 8000, cancel: AbortSignal | null = signal) =>
    (await promisify(execFile)('docker', [...args, ...parameters], {
      windowsHide: true, timeout, signal: cancel ?? undefined,
    })).stdout.trim();

  const check = (command: Check, format: string) => runSnapshotCheck(command, signal,
    checkSignal => docker([command, '--format', format], 0, checkSignal));
  if (await check('info', '{{.ID}}') !== daemon) throw new Error('Wrong Docker daemon for snapshot publication');
  const [os, client, server] = (await check('version', '{{.Server.Os}} {{.Client.APIVersion}} {{.Server.APIVersion}}')).split(' ');
  const supportsSubpaths = (api: string) => {
    const [major, minor] = api.split('.').map(Number);
    return major > 1 || (major === 1 && minor >= 45);
  };
  if (os !== 'linux' || !client || !server || !supportsSubpaths(client) || !supportsSubpaths(server)) {
    throw new Error('Snapshot volumes require Docker Linux with API 1.45 or newer');
  }
  signal.throwIfAborted();
  await docker(['volume', 'create', '--driver', 'local', '--label', label + '=' + version, name]);
  const volume: unknown = JSON.parse(await docker(['volume', 'inspect', '--format', '{{json .}}', name]));
  if (!isRecord(volume) || volume.Driver !== 'local' || volume.Scope !== 'local' ||
      (volume.Options != null && Object.keys(volume.Options).length !== 0) ||
      !isRecord(volume.Labels) || volume.Labels[label] !== version) {
    throw new Error('Docker snapshot volume ownership mismatch');
  }
  const worker = 'eval-snapshot-' + randomUUID();
  const expected = { version, files: files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 }))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0) };
  let status;
  try {
    status = await docker(['run', '--rm', '--name', worker, '--pull=never', '--network=none', '--read-only',
      '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=0:0', '--pids-limit=128', '--memory=512m',
      '--mount', `type=bind,"source=${source.replaceAll('"', '""')}",target=/source,readonly,bind-recursive=disabled`,
      '--mount', dockerSnapshotMount({ name, version }, '/snapshot'),
      '--entrypoint', 'timeout', image, '--kill-after=5s', '15m', 'flock', '-x', '/snapshot/.publish.lock',
      'node', '--input-type=module', '-e', publish, JSON.stringify(expected)], snapshotPublicationTimeoutMs + 10_000);
  } catch (error) {
    // The attached client can exit before the publisher. The container also has its own deadline.
    if (await docker(['info', '--format', '{{.ID}}'], 8000, null).catch(() => '') === daemon) {
      await docker(['container', 'rm', '--force', worker], 8000, null).catch(() => {});
    }
    throw error;
  }
  if (status !== 'published' && status !== 'reused') throw new Error('Docker snapshot publisher did not confirm readiness');
  return { name, version, reused: status === 'reused' };
}
