import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { open, opendir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, parse, relative, sep } from 'node:path';
import { publishText } from '../fs/atomic-write.ts';
import { snapshotIdentity } from './snapshot.ts';
import {
  sqliteLimits, sqliteComparisonLimits, largeComparisonLimits, SQLiteSourceError, type SQLiteComparison, type SQLiteComparisonStage,
  type SQLiteDatabase, type SQLiteDiscovery, type SQLiteMetadata, type SQLiteRead, type SQLiteResult, type SQLiteSource,
  type SQLiteWorkerMessage, type SQLiteWorkerRequest, type SQLiteWorkerResult, type SmallPrediction,
} from './types.ts';

const signature = Buffer.from('SQLite format 3\0');
const requestTimeoutMs = 10_000;
const concurrentReads = 4;
// A serialized answer cannot supply a receipt. Only this module can issue one after a successful read.
const verified = Symbol('verified SQLite prediction');
export type ValidatedPrediction = { [verified]: {
  path: string; snapshot: string; sql: string; largeResults: boolean; timeoutMs: number; rows: SmallPrediction;
} };
type PredictionHandoff = { onValidated?: (prediction: ValidatedPrediction) => void; validated?: ValidatedPrediction };

function checkedSource(value: unknown): SQLiteSource {
  if (!value || typeof value !== 'object' || !('kind' in value) || !('path' in value) || Object.keys(value).length !== 2 ||
      (value.kind !== 'file' && value.kind !== 'directory') || typeof value.path !== 'string' || !isAbsolute(value.path) ||
      value.path.includes('\0') || (process.platform === 'win32' && !/^[A-Za-z]:[\\/]$/u.test(parse(value.path).root))) {
    throw new SQLiteSourceError(400, '请选择 SQLite 文件或目录，并输入 DSH 宿主的本地绝对路径。');
  }
  return { kind: value.kind, path: value.path };
}

function snapshotId(identity: string) {
  return createHash('sha256').update(identity).digest('hex').slice(0, 24);
}

function discoveryPrefix(source: SQLiteSource): string {
  const key = createHash('sha256').update(source.kind).update('\0').update(source.path).digest('hex').slice(0, 32);
  return `${key}:`;
}

function identify(source: SQLiteSource, paths: string[]): SQLiteDatabase[] {
  const prefix = discoveryPrefix(source);
  return paths.map((path) => ({ id: `${prefix}${path}`, path }));
}

/** Encode a known relative path for this source. File access still requires discovery and resolution. */
export function sqliteDiscoveryId(source: SQLiteSource, path: string): string {
  return `${discoveryPrefix(source)}${path}`;
}

/** Read the relative path encoded in a discovery ID for this source. File access still requires resolution. */
export function sqliteDiscoveryPath(source: SQLiteSource, id: string): string | undefined {
  const prefix = discoveryPrefix(source);
  return id.startsWith(prefix) ? id.slice(prefix.length) : undefined;
}

function checkPath(path: string, kind: SQLiteSource['kind'], configured = true): string {
  let actual: string;
  try {
    const info = lstatSync(path);
    actual = realpathSync.native(path);
    const linked = new SQLiteSourceError(422, '数据源路径不得经过符号链接或目录联接。');
    if (info.isSymbolicLink() || (configured && relative(path, actual) !== '')) {
      throw linked;
    }
    if (!configured) {
      for (let parent = dirname(path); parent !== dirname(parent); parent = dirname(parent)) {
        if (lstatSync(parent).isSymbolicLink()) throw linked;
      }
    }
    if (kind === 'file' ? info.isFile() : info.isDirectory()) return actual;
  } catch (error) {
    if (error instanceof SQLiteSourceError) throw error;
  }
  throw new SQLiteSourceError(422, '数据源路径不可用，或与所选文件类型不符。');
}

export function isSQLiteFile(path: string): boolean {
  const fd = openSync(path, 'r');
  try {
    const header = Buffer.alloc(signature.length);
    return readSync(fd, header) === header.length && header.equals(signature);
  } finally {
    closeSync(fd);
  }
}

async function scan(root: string, signal?: AbortSignal): Promise<{ paths: string[]; skipped: number }> {
  const paths: string[] = [];
  const directories = [root];
  let skipped = 0;
  while (directories.length) {
    signal?.throwIfAborted();
    const directory = directories.pop()!;
    try {
      checkPath(directory, 'directory');
      for await (const entry of await opendir(directory)) {
        signal?.throwIfAborted();
        const path = join(directory, entry.name);
        if (entry.isDirectory()) directories.push(path);
        if (!entry.isFile()) continue;
        try {
          checkPath(path, 'file');
          const fd = await open(path, 'r');
          try {
            const header = Buffer.alloc(signature.length);
            if ((await fd.read(header)).bytesRead === header.length && header.equals(signature)) {
              paths.push(relative(root, path).split(sep).join('/'));
            }
          } finally {
            await fd.close();
          }
        } catch {
          skipped++;
        }
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (directory === root) throw error;
      skipped++;
    }
  }
  return { paths: paths.sort(), skipped };
}

type SourceScope = (source: SQLiteSource, operation: 'configure' | 'read') => (file: string) => boolean;

/** One SQLite source per instance. Only discovery IDs from that source can reach the reader. */
export class SQLiteSources {
  private discovery?: { at: number; count?: number };
  private configVersion?: string;
  private nextScan = 0;
  private lastAppliedScan = 0;
  private activeReads = 0;
  private readonly configFile: string;
  private readonly worker: URL;
  private readonly scope?: SourceScope;

  constructor(configFile: string, worker = new URL('./worker.ts', import.meta.url),
    scope?: SourceScope) {
    this.scope = scope;
    this.configFile = configFile;
    this.worker = worker;
  }

  private invalidateDiscovery() {
    this.lastAppliedScan = ++this.nextScan;
    this.discovery = undefined;
    this.configVersion = undefined;
  }

  private configuration(): SQLiteSource | null {
    try {
      const stat = lstatSync(this.configFile, { bigint: true });
      if (!stat.isFile()) throw new Error();
      const source = checkedSource(JSON.parse(readFileSync(this.configFile, 'utf8')));
      const version = [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs, source.kind, source.path].join('/');
      if (version !== this.configVersion) {
        this.invalidateDiscovery();
        this.configVersion = version;
      }
      return source;
    } catch (error) {
      this.invalidateDiscovery();
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new SQLiteSourceError(500, '无法读取已保存的 SQLite 数据源配置。');
    }
  }

  configure(input: unknown): SQLiteSource {
    const requested = checkedSource(input);
    this.scope?.(requested, 'configure');
    const path = checkPath(normalize(requested.path), requested.kind, false);
    if (requested.kind === 'file' && !isSQLiteFile(path)) {
      throw new SQLiteSourceError(422, '所选文件没有有效的 SQLite 文件头。');
    }
    const source = { kind: requested.kind, path };
    const existing = this.configuration();
    mkdirSync(dirname(this.configFile), { recursive: true });
    publishText(this.configFile, JSON.stringify(source, null, 2) + '\n', existing ? 'replace' : 'create');
    this.invalidateDiscovery();
    return source;
  }

  /** Advisory only. Never discover databases while assembling a prompt. */
  discoverySummary(now = Date.now()): string {
    const source = this.configuration();
    if (!source) return '未配置';
    const last = this.discovery;
    const count = !last ? '未知（未发现过）'
      : last.count === undefined ? '未知（发现不完整）'
      : now < last.at || now - last.at >= 300_000 ? '未知（已过期）' : String(last.count);
    return '已配置，最近完整发现库数（5 分钟内）=' + count;
  }

  async list(signal?: AbortSignal, snapshots?: Map<string, string>): Promise<SQLiteDiscovery> {
    signal?.throwIfAborted();
    const source = this.configuration();
    if (!source) return { source, databases: [] };
    const scanId = ++this.nextScan;
    const result = await this.discover(source, signal);
    // Pin the authorized scan in one pass. Resolving each ID here would
    // revalidate the entire managed inventory once per database.
    if (snapshots) {
      const count = result.databases.length;
      result.databases = result.databases.filter(db => {
        const path = source.kind === 'file' ? source.path : join(source.path, db.path);
        try {
          snapshots.set(db.id, snapshotId(snapshotIdentity(path)));
          return true;
        } catch {
          return false;
        }
      });
      const skipped = count - result.databases.length;
      if (skipped) result.warning = (result.warning ?? '') + `有 ${skipped} 个快照不可用，已跳过。`;
    }
    // Only a completed newer scan or a configuration change supersedes this result.
    if (scanId > this.lastAppliedScan) {
      this.lastAppliedScan = scanId;
      this.discovery = { at: Date.now(),
        count: result.warning ? undefined : result.databases.length };
    }
    return result;
  }

  private async discover(source: SQLiteSource, signal?: AbortSignal): Promise<SQLiteDiscovery> {
    try {
      const allowed = this.scope?.(source, 'read');
      checkPath(source.path, source.kind);
      if (source.kind === 'file') {
        if (!isSQLiteFile(source.path)) throw new Error();
        return { source, databases: identify(source, [basename(source.path)]) };
      }
      const { paths, skipped } = await scan(source.path, signal);
      signal?.throwIfAborted();
      return { source, databases: identify(source, allowed ? paths.filter(path => allowed(join(source.path, path))) : paths),
        ...(skipped && { warning: `有 ${skipped} 个项目无法读取，已跳过。` }) };
    } catch {
      signal?.throwIfAborted();
      return { source, databases: [], warning: '已配置的 SQLite 数据源不可用。请检查路径或重新配置。' };
    }
  }

  private resolveDatabase(id: string): string {
    const source = this.configuration();
    const invalid = new SQLiteSourceError(404, '数据库不在当前配置的 SQLite 发现范围内。');
    if (!source) throw invalid;
    const allowed = this.scope?.(source, 'read');
    const path = sqliteDiscoveryPath(source, id);
    if (path === undefined) throw invalid;
    const parts = path.split('/');
    if (parts.some((part) => !part || part === '.' || part === '..' || basename(part) !== part ||
      part.includes('\0') || (process.platform === 'win32' && part.includes(':')))) throw invalid;
    try {
      checkPath(source.path, source.kind);
      if (source.kind === 'file') {
        if (path !== basename(source.path) || !isSQLiteFile(source.path)) throw invalid;
        return source.path;
      }
      const target = join(source.path, ...parts);
      if (allowed && !allowed(target)) throw invalid;
      const actual = checkPath(target, 'file');
      if (relative(source.path, actual).split(sep).join('/') !== path || !isSQLiteFile(actual)) throw invalid;
      return actual;
    } catch {
      throw invalid;
    }
  }

  async metadata(id: string, signal?: AbortSignal, table?: string, onSnapshot?: (id: string) => void): Promise<SQLiteMetadata> {
    return await this.read(id, { kind: 'metadata', table }, signal, requestTimeoutMs, onSnapshot) as SQLiteMetadata;
  }

  /** Recheck the configured scope and file identity without repeating the SQL. */
  currentSnapshotId(id: string): string {
    return snapshotId(snapshotIdentity(this.resolveDatabase(id)));
  }

  async query(id: string, sql: string, { maxRows = sqliteLimits.defaultRows, signal, onSnapshot, review }: {
    maxRows?: number; signal?: AbortSignal; onSnapshot?: (id: string) => void; review?: boolean;
  } = {}): Promise<SQLiteResult> {
    if (typeof sql !== 'string' || !sql.trim() || sql.length > sqliteLimits.sqlLength || sql.includes('\0') ||
        !Number.isInteger(maxRows) || maxRows < 1 || maxRows > sqliteLimits.maxRows) {
      throw new SQLiteSourceError(400, 'SQL 或行数上限无效。请提交单条 SQL，行数上限可设为 1 至 500。');
    }
    return await this.read(id, { kind: 'query', sql, maxRows, review }, signal, requestTimeoutMs, onSnapshot) as SQLiteResult;
  }

  async compare(id: string, prediction: string, reference: string,
      { largeResults, timeoutMs = (largeResults ? largeComparisonLimits : sqliteComparisonLimits).timeoutMs, projectColumns, signal, ...handoff }: {
        timeoutMs?: number; projectColumns?: boolean; largeResults?: boolean; signal?: AbortSignal;
      } & PredictionHandoff = {}): Promise<SQLiteComparison> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
      throw new RangeError('SQLite 比较的超时设置无效。');
    }
    return await this.read(id, { kind: 'compare', prediction, reference, projectColumns, largeResults }, signal, timeoutMs, undefined, handoff) as SQLiteComparison;
  }

  private async read(id: string, read: SQLiteRead, signal?: AbortSignal,
      timeoutMs = requestTimeoutMs, onSnapshot?: (id: string) => void, handoff?: PredictionHandoff): Promise<SQLiteMetadata | SQLiteResult | SQLiteComparison> {
    signal?.throwIfAborted();
    const path = this.resolveDatabase(id);
    if (this.activeReads >= concurrentReads) throw new SQLiteSourceError(429, 'SQLite 读取繁忙，请稍后重试。');
    const request: SQLiteWorkerRequest = { path, snapshot: snapshotIdentity(path), read };
    if (read.kind === 'compare') {
      read.captureSmall = !!handoff?.onValidated;
      const saved = handoff?.validated?.[verified];
      if (saved && saved.path === path && saved.snapshot === request.snapshot && saved.sql === read.prediction &&
          saved.largeResults === !!read.largeResults && saved.timeoutMs === timeoutMs && saved.rows.elapsedMs < timeoutMs) {
        read.validated = saved.rows;
        timeoutMs -= saved.rows.elapsedMs;
      }
    }
    onSnapshot?.(snapshotId(request.snapshot));
    const worker = fork(this.worker, [], { execArgv: [], windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    this.activeReads++;
    return new Promise((resolve, reject) => {
      const failed = new SQLiteSourceError(500, 'SQLite 读取进程未能完成。');
      const timedOut = new SQLiteSourceError(408, 'SQLite 读取超时。');
      // Review previews and checks share the question's deadline.
      const timer = read.kind === 'query' && read.review && signal ? undefined : setTimeout(() => stop(timedOut), timeoutMs);
      const abort = () => stop(signal?.reason);
      let response: SQLiteWorkerResult | undefined;
      let failure: unknown;
      let stage: SQLiteComparisonStage = 'infrastructure';
      let birdEqual: boolean | undefined;
      function stop(error: unknown) {
        failure ??= error;
        worker.kill('SIGKILL');
      }
      signal?.addEventListener('abort', abort, { once: true });
      worker.on('message', (message: SQLiteWorkerMessage) => {
        if ('stage' in message) {
          stage = message.stage;
          birdEqual = message.birdEqual;
        }
        else response = message;
      });
      worker.on('error', () => stop(failed));
      worker.once('close', (code) => {
        this.activeReads--;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (failure === timedOut && read.kind === 'compare') {
          try {
            if (request.snapshot !== snapshotIdentity(path)) {
              throw new SQLiteSourceError(409, 'SQLite 数据库在读取期间发生变化，请使用稳定快照。');
            }
            resolve({ kind: 'timeout', stage, message: timedOut.message, ...(birdEqual !== undefined && { birdEqual }) });
          } catch (error) {
            reject(error);
          }
        } else if (failure || code !== 0 || !response) reject(failure ?? failed);
        else if ('error' in response) reject(new SQLiteSourceError(response.error.status, response.error.message));
        else {
          const data = response.data;
          if (read.kind === 'compare' && 'smallPrediction' in data && data.smallPrediction) {
            const receipt = { [verified]: { path, snapshot: request.snapshot, sql: read.prediction,
              largeResults: !!read.largeResults, timeoutMs, rows: data.smallPrediction } };
            delete data.smallPrediction;
            try { handoff?.onValidated?.(receipt); } catch (error) { reject(error); return; }
          }
          resolve(data);
        }
      });
      worker.send(request, (error) => { if (error) stop(failed); });
    });
  }
}
