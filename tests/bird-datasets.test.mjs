import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { crc32 } from 'node:zlib';
import { DatasetDownloads, download, resources } from '../packages/semantic-plugin/src/dataset-download.ts';
import { extract } from '../packages/semantic-plugin/src/dataset-install.ts';
import { kaggleFiles } from './support/kaggle-fixture.mjs';
import { kaggleDatabases } from '../packages/semantic-eval/src/dataset.ts';
import { datasets, kaggleCommit } from '../packages/semantic-plugin/src/evaluation-datasets.ts';
import { checkFormalPaths } from '../packages/semantic-plugin/src/evaluation-environment.ts';

async function temporary(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'semantic-download-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  return root;
}

// Stored members with raw UTF-8 names.
function zip(names, bytes, mode = 0) {
  const files = [], index = [];
  let offset = 0;
  for (const raw of names) {
    const name = Buffer.from(raw);
    const data = typeof bytes === 'function' ? Buffer.from(bytes(raw)) : bytes;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    header.copy(record, 6, 4);
    record.writeUInt16LE(mode, 40);
    record.writeUInt32LE(offset, 42);
    files.push(header, name, data);
    index.push(record, name);
    offset += header.length + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(Buffer.concat(index).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...index, end]);
}

test('download rejects off-site redirects, HTML, length changes and hash errors', async t => {
  const root = await temporary(t);
  const file = { name: 'test.zip', size: 5, url: resources['bird-dev'][0].url, sha256: 'invalid' };
  const calls = [];
  const responses = [Response.redirect('https://example.org/elsewhere'), new Response('login', { headers: { 'content-type': 'text/html' } }),
    new Response('excess'), new Response('wrong')];
  t.mock.method(globalThis, 'fetch', async url => { calls.push(url.href); return responses.shift(); });
  for (const reason of [/重定向/u, /长度/u, /超出/u, /SHA-256/u]) {
    await assert.rejects(download(file, root, () => {}), reason);
  }
  assert.deepEqual(calls, Array(4).fill(file.url));
  assert.deepEqual(await readdir(root), []);
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch', { cause: { code: 'ENOTFOUND' } }); });
  await assert.rejects(download(resources.kaggledbqa[1], root, () => {}), /drive\.usercontent\.google\.com.*DNS/u);
});

test('archives cannot escape staging, write links, collide or inflate beyond the limit', async t => {
  const root = await temporary(t);
  const archive = join(root, 'input.zip');
  const data = Buffer.from('ok');
  for (const [index, [names, mode, limit = 999]] of [
    [['../escape']], [['C:\\outside']], [['link'], 0xa000], [['same', 'SAME']], [['oversize'], 0, 1],
  ].entries()) {
    await writeFile(archive, zip(names, data, mode));
    await assert.rejects(extract(archive, join(root, String(index)), limit, name => name));
  }
  assert.equal(existsSync(join(root, 'escape')), false);
});

async function settled(service, id) {
  for (let i = 0; i < 500; i++) {
    const item = service.status(id);
    if (item.state === 'failed' || item.state === 'ready') return item;
    await setTimeout(20);
  }
  assert.fail('Download did not settle');
}

test('one writer resumes a short response, publishes verified KaggleDBQA data and detects changed files', async t => {
  const root = await temporary(t);
  const file = join(root, 'empty.db');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE example(id)');
  db.close();
  const sqlite = await readFile(file);
  const files = kaggleFiles();
  const prefix = 'KaggleDBQA-' + kaggleCommit + '/';
  const fixture = new Map([
    ['KaggleDBQA.zip', zip([...files.keys()].map(path => prefix + path), path => files.get(path.slice(prefix.length)))],
    ['databases.zip', zip(kaggleDatabases.map(name => 'databases/' + name + '/' + name + '.sqlite'), sqlite)],
  ]);
  const id = 'kaggledbqa';
  const original = resources[id];
  const space = datasets[id].space;
  t.after(() => { resources[id] = original; datasets[id].space = space; });
  resources[id] = original.map(part => ({ ...part, size: fixture.get(part.name).length,
    sha256: createHash('sha256').update(fixture.get(part.name)).digest('hex') }));
  const first = new DatasetDownloads(root);
  const second = new DatasetDownloads(root);
  const calls = [];
  const gate = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    const name = original.find(part => part.url === url.href).name;
    const data = fixture.get(name);
    calls.push(name);
    if (calls.length === 2) { await gate.promise; return new Response(data.subarray(0, 17)); }
    if (calls.length === 3) {
      assert.equal(headers.get('range'), 'bytes=17-');
      return new Response(data.subarray(17), { status: 206, headers: { 'content-range': 'bytes 17-' + (data.length - 1) + '/' + data.length } });
    }
    return new Response(data);
  });
  datasets[id].space = Number.MAX_SAFE_INTEGER;
  first.start(id);
  assert.match((await settled(first, id)).message, /空间/u);
  assert.equal(calls.length, 0);
  datasets[id].space = 1_000_000;
  first.start(id);
  second.start(id);
  assert.equal(second.status(id).state, 'downloading');
  gate.resolve();
  assert.match((await settled(second, id)).message, /未完成/u);
  assert.equal(existsSync(join(root, id)), false);
  second.start(id);
  const result = await settled(first, id);
  assert.equal(result.state, 'ready', JSON.stringify(result));
  first.start(id);
  assert.deepEqual(calls, ['KaggleDBQA.zip', 'databases.zip', 'databases.zip']);
  const database = join(root, id, 'databases', 'Pesticide', 'Pesticide.sqlite');
  assert.deepEqual(await readFile(database), sqlite);
  await truncate(database, 0);
  assert.equal(first.status(id).state, 'failed');
  first.start(id);
  assert.equal((await settled(second, id)).state, 'ready');
  assert.ok((await readdir(root)).some(name => name.startsWith('kaggledbqa.previous-')));
  assert.deepEqual(await readFile(database), sqlite);
});

test('an interrupted staging area is retryable and a linked dataset root is never followed', async t => {
  const parent = await temporary(t);
  const root = join(parent, 'datasets');
  const outside = join(parent, 'outside');
  await mkdir(outside);
  await symlink(outside, root, 'junction');
  const service = new DatasetDownloads(root);
  assert.throws(() => checkFormalPaths(join(parent, 'formal'), join(root, 'catalog'), outside), /评测数据/u);
  assert.throws(() => service.start('bird-dev'));
  assert.deepEqual(await readdir(outside), []);
  const cache = join(outside, '.bird-dev.partial');
  await mkdir(cache);
  await writeFile(join(cache, 'progress.json'), '{"state":"downloading"}');
  assert.match(new DatasetDownloads(outside).status('bird-dev').message, /中断/u);
});
