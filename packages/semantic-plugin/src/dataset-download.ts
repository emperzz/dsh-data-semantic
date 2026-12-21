import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statfsSync } from 'node:fs';
import { mkdir, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { publishText } from 'dsh-semantic-core';
import type { DatasetId, DatasetProgress, DatasetStatus } from './evaluation-api.ts';
import { checkLocalPath } from './evaluation-environment.ts';
import { checkDatasetRoot, datasetInventory, datasets, ent, entCommit, kaggle, kaggleCommit } from './evaluation-datasets.ts';
import { assembleDataset, DatasetError, digest } from './dataset-install.ts';

type Resource = { name: string; url: string; size: number; sha256?: string };

function hf(path: string, size: number, sha256: string): Resource {
  return { name: path.split('/').at(-1)!, url: ent + '/resolve/' + entCommit + '/' + path, size, sha256 };
}

export const resources: Record<DatasetId, Resource[]> = {
  'bird-dev': [{ name: 'dev.zip', url: 'https://bird-bench.oss-cn-beijing.aliyuncs.com/dev.zip', size: 346207293 }],
  kaggledbqa: [
    { name: 'KaggleDBQA.zip', url: 'https://codeload.github.com/' + kaggle + '/zip/' + kaggleCommit,
      size: 312610, sha256: '582a7798b200f66cd96c6ee6b0c4642b63c125292fce155e09adc3b8da12d64f' },
    { name: 'databases.zip', size: 91795834,
      sha256: '242900cf8e4b92e56c2a44c79749fa71cedb41d0233a694c8baa2f83c73edd36',
      url: 'https://drive.usercontent.google.com/download?id=1YM3ZK-yyUflnUKWNuduVZxGdwEnQr77c&export=download&confirm=t' },
  ],
  entsql: [
    hf('releases/2026-12-13/en.jsonl', 26995581, 'bf02334ce64e2b3c8fc8ce4802fea7ec326978552e728ba5754a859b56c4ed1a'),
    hf('releases/2026-12-13/zh.jsonl', 20880590, '674edaa1103708b4d5c161ec65f777ca3913c4cef9bcd1593614f82e8344f5d4'),
    hf('DB/Union.zip', 133316, '096136f2aefdf3db12a793f2e7817d3df43003b572827396bad4b7eac7055f67'),
    hf('DB/HR.zip', 1759543, '22e153f188ad45ef0aead0b1213eaf7e0f1a9a4900505e05e6126b9370861dd1'),
    hf('DB/Management.zip', 8917454, '809a2d0454caf1de30f9b6da982eca3ad1b0390d2d6ec6b4b79a1db768bb9f80'),
    hf('DB/Finance.zip', 703551313, '9550801c412788cc7c31d27be68aa7f8b6414a792f214533dbae48ea64f8433b'),
    hf('DB/Treasury.zip', 7956954759, '66c10498fbb5819eb978f73c7470ffc02f8ad67f6f80947fd42c499c477cae73'),
  ],
};

function localSize(file: string) {
  checkLocalPath(file);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (info && !info.isFile()) throw new DatasetError(storageError);
  return info?.size ?? 0;
}

async function remote(file: Resource, start: number, signal: AbortSignal) {
  let url = new URL(file.url);
  const origin = url.hostname;
  for (let redirects = 0; redirects <= 5; redirects++) {
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        (url.hostname !== origin && !(origin === 'huggingface.co' && url.hostname.endsWith('.hf.co')) &&
          !(origin === 'drive.usercontent.google.com' && url.hostname.endsWith('.googleusercontent.com')))) break;
    const headers = new Headers({ 'accept-encoding': 'identity' });
    if (start) headers.set('range', 'bytes=' + start + '-');
    const response = await fetch(url, { signal, headers, redirect: 'manual' }).catch(error => {
      if (error.cause?.code === 'ENOTFOUND' || error.cause?.code === 'EAI_AGAIN') {
        throw new DatasetError('无法解析 ' + url.hostname + '，请检查宿主网络和 DNS 后重试。');
      }
      throw new DatasetError('无法连接 ' + url.hostname + '，请检查宿主网络后重试。');
    });
    if (response.status < 300 || response.status >= 400) return response;
    await response.body?.cancel();
    const next = response.headers.get('location');
    if (!next) break;
    url = new URL(next, url);
  }
  throw new DatasetError('下载源返回了未获准的重定向，请检查上游发布页。');
}

export async function download(file: Resource, cache: string, update: (bytes: number, checking: boolean) => void) {
  const path = join(cache, file.name);
  let bytes = localSize(path);
  if (bytes > file.size) { await rm(path); bytes = 0; }
  update(bytes, false);
  if (bytes < file.size) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    try {
      const response = await remote(file, bytes, controller.signal);
      if (response.status === 200) bytes = 0;
      else if (response.status !== 206 ||
          response.headers.get('content-range') !== 'bytes ' + bytes + '-' + (file.size - 1) + '/' + file.size) {
        if (response.status === 416) await rm(path, { force: true });
        throw new DatasetError('下载源返回 HTTP ' + response.status + '，请检查网络或稍后重试。');
      }
      const length = response.headers.get('content-length');
      const body = response.body;
      if (!body || /text\/html/iu.test(response.headers.get('content-type') ?? '') ||
          (length !== null && Number(length) !== file.size - bytes)) {
        throw new DatasetError('下载内容或长度不符，请检查网络、登录限制和上游版本。');
      }
      async function* chunks() {
        for await (const chunk of body!) {
          timer.refresh();
          bytes += chunk.length;
          if (bytes > file.size) throw new DatasetError('下载超出预期大小，请检查上游版本。');
          update(bytes, false);
          yield chunk;
        }
      }
      await pipeline(chunks(), createWriteStream(path, { flags: bytes ? 'a' : 'w', mode: 0o600 }));
      if (bytes !== file.size) throw new DatasetError('下载未完成，请重试以继续传输。');
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  update(bytes, true);
  if (file.sha256 && await digest(path) !== file.sha256) {
    await rm(path);
    throw new DatasetError('SHA-256 校验失败，已丢弃该文件，请重试。');
  }
}

function lock(path: string) {
  for (const suffix of ['', '-journal', '-shm', '-wal']) checkLocalPath(path + suffix);
  const db = new DatabaseSync(path, { timeout: 0 });
  try { db.exec('BEGIN EXCLUSIVE'); return db; }
  catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode !== 5) throw error;
  }
}

const storageError = '请检查受管目录、文件链接、空间和写入权限后重试。';

export class DatasetDownloads {
  private readonly root: string;
  constructor(root: string) { this.root = root; }

  private paths(id: DatasetId) {
    checkDatasetRoot(this.root);
    const cache = join(this.root, '.' + id + '.partial');
    const target = join(this.root, id);
    const progress = join(cache, 'progress.json');
    for (const path of [cache, target, progress]) checkLocalPath(path);
    return { cache, target, progress, mutex: join(this.root, '.' + id + '.sqlite') };
  }

  status(id: DatasetId): DatasetStatus {
    const info = datasets[id];
    try {
      const { cache, target, progress, mutex } = this.paths(id);
      let saved: DatasetProgress | undefined;
      if (existsSync(cache) && existsSync(mutex)) {
        const probe = lock(mutex);
        probe?.close();
        if (existsSync(progress)) saved = JSON.parse(readFileSync(progress, 'utf8'));
        if (!probe) return { ...info, state: saved?.state === 'checking' || saved?.state === 'extracting' ? saved.state : 'downloading',
          file: saved?.file, received: saved?.received };
      }
      if (datasetInventory(this.root, id)) return { ...info, state: 'ready' };
      if (saved?.state === 'failed') return { ...info, state: 'failed', message: saved.message, file: saved.file, received: saved.received };
      if (existsSync(target)) return { ...info, state: 'failed', message: '文件缺失或有变化。重试会保留原目录并重新下载。' };
      return existsSync(cache) ? { ...info, state: 'failed', message: '下载已中断，请重试。' } : { ...info, state: 'missing' };
    } catch { return { ...info, state: 'failed', message: storageError }; }
  }

  start(id: DatasetId) {
    const { cache, target, progress, mutex } = this.paths(id);
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const lease = lock(mutex);
    if (!lease) return;
    try {
      if (datasetInventory(this.root, id)) { lease.close(); return; }
      mkdirSync(cache, { recursive: true, mode: 0o700 });
      if (!existsSync(progress) && readdirSync(cache).length) throw new DatasetError(storageError);
      const report = (data: DatasetProgress) => publishText(progress, JSON.stringify(data), 'replace');
      report({ state: 'downloading', received: 0 });
      void this.install(id, cache, target, report).catch(() => {
        try { report({ state: 'failed', message: storageError }); } catch { /* status reports interruption */ }
      }).finally(() => lease.close());
    } catch (error) { lease.close(); throw error; }
  }

  private async install(id: DatasetId, cache: string, target: string, report: (data: DatasetProgress) => void) {
    const build = join(cache, 'unpacked');
    let file = '';
    let received = 0;
    let stage: DatasetProgress['state'] = 'downloading';
    try {
      checkLocalPath(build);
      await rm(build, { recursive: true, force: true });
      const available = statfsSync(cache);
      const saved = resources[id].reduce((sum, part) => sum + Math.min(part.size, localSize(join(cache, part.name))), 0);
      if (available.bavail * available.bsize < datasets[id].space - saved) {
        throw new DatasetError('磁盘空间不足，请按预计空间释放磁盘后重试。');
      }
      for (const part of resources[id]) {
        file = part.name;
        const previous = received;
        let last = 0;
        await download(part, cache, (bytes, checking) => {
          received = previous + bytes;
          stage = checking ? 'checking' : 'downloading';
          if (checking || Date.now() - last > 1000) {
            report({ state: stage, file, received });
            last = Date.now();
          }
        });
      }
      stage = 'extracting';
      file = '';
      report({ state: stage, received });
      await mkdir(build, { mode: 0o700 });
      await assembleDataset(id, cache, build);
      checkDatasetRoot(this.root);
      checkLocalPath(target);
      const backup = target + '.previous-' + randomUUID();
      if (existsSync(target)) renameSync(target, backup);
      try { renameSync(build, target); }
      catch (error) {
        if (existsSync(backup) && !existsSync(target)) renameSync(backup, target);
        throw error;
      }
    } catch (error) {
      const disk = (error as NodeJS.ErrnoException).code === 'ENOSPC';
      if (stage === 'extracting' && !disk && !(error as NodeJS.ErrnoException).syscall) {
        // Files without a published digest are checked against the ZIP contents.
        for (const part of resources[id]) if (!part.sha256) await rm(join(cache, part.name), { force: true });
      }
      const message = error instanceof DatasetError ? error.message : disk ? storageError :
        stage === 'extracting' ? '解压或校验失败，请检查文件版本和磁盘后重试。' :
          '无法下载，请检查网络、域名解析和磁盘权限后重试。';
      report({ state: 'failed', message, received, file });
      return;
    }
    for (const part of resources[id]) await rm(join(cache, part.name), { force: true });
    await rm(join(cache, 'progress.json'), { force: true });
    await rmdir(cache);
  }
}
