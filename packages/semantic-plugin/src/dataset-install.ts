import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, statSync } from 'node:fs';
import { copyFile, mkdir, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32 } from 'node:zlib';
import { openPromise } from 'yauzl';
import { loadDataset, parseJson, readText } from '../../semantic-eval/src/bird.ts';
import { birdDatabases } from '../../semantic-eval/src/snapshot.ts';
import type { DatasetId } from './evaluation-api.ts';
import { datasets, entDatabases, inventory, kaggleCommit, kaggleDatabases } from './evaluation-datasets.ts';

export class DatasetError extends Error {}

function requireValid(value: unknown): asserts value {
  if (!value) throw new DatasetError('文件内容与指定版本不符，请重试或核对上游版本。');
}

export async function digest(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

// The source archives use UTF-8 even without the UTF-8 flag. Do not materialize
// archive paths directly, or restore modes, links, OS metadata or executables.
export async function extract(archive: string, out: string, limit: number,
  select: (name: string) => string | undefined) {
  const zip = await openPromise(archive, { decodeStrings: false });
  const seen = new Set<string>();
  try {
    requireValid(zip.entryCount > 0 && zip.entryCount <= 256);
    for await (const entry of zip.eachEntry()) {
      const name = new TextDecoder('utf-8', { fatal: true }).decode(entry.fileNameRaw);
      const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
      requireValid(!entry.isEncrypted() && (!mode || mode === 0x4000 || mode === 0x8000) &&
        !/[\\:\x00-\x1f]/u.test(name) && !/^(?:\/)|(?:^|\/)\.{1,2}(?:\/|$)/u.test(name));
      if (name.endsWith('/') || name.startsWith('__MACOSX/') || basename(name) === '.DS_Store') continue;
      const target = select(name);
      if (!target) continue;
      requireValid(target.split('/').every(part => /^[\p{L}\d_.-]+$/u.test(part) && !/^[.]|[.]$/u.test(part) &&
        !/^(?:aux|con|prn|nul|com\d|lpt\d)(?:\.|$)/iu.test(part)));
      requireValid(!seen.has(target.toLowerCase()) && entry.uncompressedSize > 0 &&
        Number.isSafeInteger(entry.uncompressedSize) && (limit -= entry.uncompressedSize) >= 0);
      seen.add(target.toLowerCase());
      const path = join(out, target);
      await mkdir(dirname(path), { recursive: true });
      let crc = 0;
      const stream = await zip.openReadStreamPromise(entry);
      await pipeline(stream, new Transform({
        transform(chunk, _, callback) { crc = crc32(chunk, crc); callback(null, chunk); },
      }), createWriteStream(path, { flags: 'wx', mode: 0o600 }));
      requireValid(crc === entry.crc32);
    }
  } finally { zip.close(); }
  return seen.size;
}

export function checkDatabase(path: string) {
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
  try {
    requireValid(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get());
    const pages = db.prepare('SELECT page_size * page_count AS bytes FROM pragma_page_size, pragma_page_count').get();
    requireValid(pages?.bytes === statSync(path).size);
  } finally { db.close(); }
}

const birdFiles = new Map([
  ['dev.json', '630272f2b1c44d8cef2c3b246f623355cf0bbc1e832c81061df895530dfc2f06'],
  ['dev.sql', '42087d70ed96496b2746a7453e530155076564df127acd1e87d5fa710b6a3805'],
  ['dev_tables.json', '35e7f73f2bc3a3bc4def9466215f7617ff8b37e9b2837f03539a42c9e9c69d97'],
  ['dev_tied_append.json', '872beb775ae240a5cb56cf1e8e5ddeaf2955867af7b483b8df243780eacd5ec0'],
  ['dev_databases.zip', '8132aacfe61ecec7198a62e93cb8512dac89b1d6b9922fe3c7bb94b13f317d8f'],
]);

async function bird(archive: string, out: string) {
  const count = await extract(archive, out, 350_000_000, name => {
    const file = name.slice('dev_20240627/'.length);
    if (name.startsWith('dev_20240627/') && birdFiles.has(file)) return file;
  });
  requireValid(count === birdFiles.size);
  for (const [file, hash] of birdFiles) requireValid(await digest(join(out, file)) === hash);
  const nested = join(out, 'dev_databases.zip');
  const files = await extract(nested, out, 1_500_000_000, name => {
    if (/^dev_databases\/(\w+)\/(?:\1\.sqlite|database_description\/\w+\.csv)$/u.test(name)) {
      return name.replace('dev_databases/', 'databases/');
    }
  });
  requireValid(files === 11 + 75);
  await unlink(nested);
  const { questions } = loadDataset(join(out, 'dev.json'));
  requireValid(questions.length === 1534);
  const root = join(out, 'databases');
  const { databases } = await birdDatabases(root, [...new Set(questions.map(q => q.db_id))]);
  for (const db of databases) checkDatabase(join(root, db.path));
  return questions.length;
}

async function kaggleData(cache: string, out: string) {
  const metadata = ['DATASETS.md', 'LICENSE.md', 'KaggleDBQA_tables.json'];
  const examples = kaggleDatabases.flatMap(db => ['', '_test', '_fewshot'].map(suffix => 'examples/' + db + suffix + '.json'));
  const prefix = 'KaggleDBQA-' + kaggleCommit + '/';
  const paths = new Set([...metadata, ...examples]);
  requireValid(await extract(join(cache, 'KaggleDBQA.zip'), out, 16_000_000, name => {
    const path = name.slice(prefix.length);
    if (name.startsWith(prefix) && paths.has(path)) return path;
  }) === paths.size);
  const tables = parseJson(readText(join(out, 'KaggleDBQA_tables.json')));
  requireValid(Array.isArray(tables) && tables.length === 8 && kaggleDatabases.every(db => tables.some(t => t.db_id === db)));
  let questions = 0;
  for (const path of examples) {
    const rows = parseJson(readText(join(out, path)));
    requireValid(Array.isArray(rows) && rows.length && rows.every(row => row.db_id === basename(path, '.json').split('_')[0] &&
      typeof row.question === 'string' && typeof row.query === 'string'));
    if (path.endsWith('_test.json')) questions += rows.length;
  }
  const databases = kaggleDatabases.map(db => 'databases/' + db + '/' + db + '.sqlite');
  requireValid(questions === 185);
  requireValid(await extract(join(cache, 'databases.zip'), out, 400_000_000,
    name => databases.includes(name) ? name : undefined) === databases.length);
  for (const path of databases) checkDatabase(join(out, path));
  return questions;
}

async function entData(cache: string, out: string) {
  const ids = new Map<string, string>();
  for (const lang of ['en', 'zh']) {
    const path = join(out, lang + '.jsonl');
    await copyFile(join(cache, lang + '.jsonl'), path);
    const rows = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
    const seen = new Set<string>();
    for await (const line of rows) {
      const { id, domain, question, long_doc } = JSON.parse(line);
      requireValid(typeof id === 'string' && id && !seen.has(id) && Object.hasOwn(entDatabases, domain) && question && long_doc);
      if (lang === 'en') ids.set(id, domain);
      else requireValid(ids.get(id) === domain);
      seen.add(id);
    }
    requireValid(seen.size === 1066);
  }
  for (const [domain, names] of Object.entries(entDatabases)) {
    const directory = join(out, 'databases', domain);
    const count = await extract(join(cache, domain + '.zip'), directory, domain === 'Treasury' ? 47_000_000_000 :
      domain === 'Finance' ? 4_800_000_000 : 50_000_000, name => {
      const file = basename(name);
      if (file.endsWith('.db') && names.includes(file.slice(0, -3))) return file;
    });
    requireValid(count === names.length);
    for (const db of names) checkDatabase(join(directory, db + '.db'));
  }
  return ids.size;
}

export async function assembleDataset(id: DatasetId, cache: string, out: string) {
  const questions = id === 'bird-dev' ? await bird(join(cache, 'dev.zip'), out)
    : id === 'kaggledbqa' ? await kaggleData(cache, out) : await entData(cache, out);
  const record = { id, version: datasets[id].version, questions, files: inventory(out) };
  await writeFile(join(out, '.ready.json'), JSON.stringify(record), { flag: 'wx', mode: 0o600 });
}
