import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { SQLiteSources } from 'dsh-semantic-core';
import { sqliteRequest, sqliteTools } from '../packages/semantic-plugin/src/sqlite-host.ts';
import { createSQLite, sqliteFixture as fixture } from './support/sqlite-fixture.mjs';

test('cancelled discovery does not mask a completed scan or let stale scans cross configurations', async (t) => {
  const { root, path, sources } = await fixture(t);
  sources.configure({ kind: 'directory', path: root });
  const first = sources.list();
  const controller = new AbortController();
  const cancelled = sources.list(controller.signal);
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal((await first).databases.length, 1);
  assert.match(sources.discoverySummary(), /=1$/u);

  const late = sources.list();
  sources.configure({ kind: 'file', path });
  sources.configure({ kind: 'directory', path: root });
  await late;
  assert.match(sources.discoverySummary(), /未发现过/u);
});

test('returning to a replaced source configuration cannot revive its old count', async (t) => {
  const { root, path, configuration, sources } = await fixture(t);
  const editor = new SQLiteSources(configuration);
  sources.configure({ kind: 'directory', path: root });
  await sources.list();
  assert.match(sources.discoverySummary(), /=1$/u);
  editor.configure({ kind: 'file', path });
  assert.match(sources.discoverySummary(), /未发现过/u);
  editor.configure({ kind: 'directory', path: root });
  assert.match(sources.discoverySummary(), /未发现过/u);
  await sources.list();
  editor.configure({ kind: 'directory', path: root });
  assert.match(sources.discoverySummary(), /未发现过/u);
});

test('persists one file or scans a nested directory by SQLite signature and rejects external targets', async (t) => {
  const { home, root, path, configuration, sources } = await fixture(t);
  const empty = await sources.list();
  assert.deepEqual(empty, { source: null, databases: [] });
  const outside = join(home, 'outside');
  const nested = join(root, 'nested');
  await mkdir(outside);
  await mkdir(nested);
  await writeFile(join(root, 'fake.sqlite'), 'not a database');
  createSQLite(join(nested, 'sales # 中文.sqlite'), 'South');
  createSQLite(join(nested, 'no-extension'));
  createSQLite(join(outside, 'private.sqlite'));
  await symlink(outside, join(root, 'linked-dir'), process.platform === 'win32' ? 'junction' : 'dir');

  assert.throws(() => sources.configure({ kind: 'file', path: join(root, 'fake.sqlite') }), /SQLite/u);
  assert.throws(() => sources.configure({ kind: 'directory', path: 'relative' }), /绝对路径/u);
  assert.throws(() => sources.configure({ kind: 'directory', path: join(root, 'linked-dir') }), /链接/u);
  assert.deepEqual(sources.configure({ kind: 'file', path }), { kind: 'file', path });
  const reopened = new SQLiteSources(configuration);
  const standalone = await reopened.list();
  assert.deepEqual(standalone.source, { kind: 'file', path });
  assert.deepEqual(standalone.databases.map((db) => db.path), ['sales # 中文.sqlite']);
  assert.throws(() => reopened.configure({ kind: 'file', path: join(root, 'fake.sqlite') }), /SQLite/u);
  assert.deepEqual(await reopened.list(), standalone);

  reopened.configure({ kind: 'directory', path: root });
  const { databases } = await sources.list();
  assert.deepEqual(databases.map((db) => db.path), ['nested/no-extension', 'nested/sales # 中文.sqlite', 'sales # 中文.sqlite']);
  assert.equal(new Set(databases.map((db) => db.id)).size, 3);
  const nestedId = databases[1].id;
  assert.deepEqual((await sources.query(nestedId, 'SELECT "Label" FROM "Source Name"')).rows, [['South']]);
  assert.deepEqual((await sources.query(databases[2].id, 'SELECT "Label" FROM "Source Name"')).rows, [['North']]);
  const idPrefix = nestedId.slice(0, nestedId.indexOf(':'));
  for (const id of [path, standalone.databases[0].id, `${idPrefix}:../outside/private.sqlite`,
    `${idPrefix}:linked-dir/private.sqlite`, `${idPrefix}:fake.sqlite`]) {
    await assert.rejects(sources.metadata(id), /配置|发现/u);
  }
  await rename(root, join(home, 'moved'));
  const unavailable = await sources.list();
  assert.equal(unavailable.source.path, root);
  assert.deepEqual(unavailable.databases, []);
  assert.match(unavailable.warning, /不可用/u);
});

test('reads exact tables, views, columns, primary and foreign keys and preserves result types', async (t) => {
  const { path, sources } = await fixture(t);
  sources.configure({ kind: 'file', path });
  const id = (await sources.list()).databases[0].id;
  const { relations } = await sources.metadata(id);
  assert.deepEqual(relations.map(({ kind, name }) => [kind, name]), [
    ['table', 'Sales Data'], ['view', 'Sales View'], ['table', 'Source Name'], ['table', 'Store Types'],
  ]);
  assert.deepEqual(relations[0].columns.map(({ name, type, primaryKeyPosition, notNull, generated }) =>
    [name, type, primaryKeyPosition, notNull, generated]), [
    ['Order #', 'INTEGER', 1, false, null], ['State Code', 'TEXT', 0, true, null], ['Type ID', 'INTEGER', 0, false, null],
    ['Net "USD"', 'DECIMAL(10,2)', 0, false, null], ['Calculated', 'TEXT', 0, false, 'virtual'],
  ]);
  assert.deepEqual(relations[0].foreignKeys, [{ id: 0, table: 'Store Types', onDelete: 'CASCADE', onUpdate: 'NO ACTION',
    columns: [{ from: 'State Code', to: 'State Code' }, { from: 'Type ID', to: 'Type ID' }] }]);
  assert.deepEqual(relations[1].columns.map(({ name }) => name), ['Order #', 'Region Label']);
  assert.deepEqual(relations[3].columns.map(({ primaryKeyPosition }) => primaryKeyPosition), [1, 2]);

  const result = await sources.query(id, `-- 中文注释\nWITH rows AS (SELECT * FROM "Sales View")
    SELECT "Order #" AS "duplicate", "Region Label" AS "duplicate", x'001eff', NULL FROM rows; /* end */`);
  assert.deepEqual(result, { columns: ['duplicate', 'duplicate', "x'001eff'", 'NULL'], rows: [
    [{ type: 'integer', value: '9007199254740993' }, 'CA', { type: 'blob', hex: '001eff' }, null],
  ], returned_rows: 1, truncated: false });
  assert.deepEqual(await sources.query(id, 'SELECT "Order #" FROM "Sales Data" WHERE 0'),
    { columns: ['Order #'], rows: [], returned_rows: 0, truncated: false });
  assert.deepEqual(await sources.query(id, 'VALUES (1),(2)', { maxRows: 1 }),
    { columns: ['column1'], rows: [[1]], returned_rows: 1, truncated: true, truncation_reason: 'row_limit' });
  assert.deepEqual(await sources.query(id, 'VALUES (1)', { maxRows: 1 }),
    { columns: ['column1'], rows: [[1]], returned_rows: 1, truncated: false });
  assert.deepEqual(await sources.query(id, 'SELECT randomblob(1048576) AS payload'),
    { columns: ['payload'], rows: [], returned_rows: 0, truncated: true, truncation_reason: 'byte_limit' });
  assert.deepEqual((await sources.query(id, 'WITH RECURSIVE x(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM x WHERE n < 3) SELECT count(*) FROM x')).rows, [[3]]);
});

test('only the workbench renders a complete single row of multiple values as pairs within budget', async t => {
  const { path, sources } = await fixture(t);
  sources.configure({ kind: 'file', path });
  const { databases: [{ id }] } = await sources.list();
  const render = async (sql, max_rows, workbench = true) => {
    const tool = sqliteTools(sources, { workbench }).find(tool => tool.name === 'query_sqlite');
    const args = { database_id: id, sql, ...(max_rows && { max_rows }) };
    const result = await tool.execute(args, { agent: { session: { id: 'preview' } }, callId: 'sample', signal: t.signal });
    return JSON.parse(tool.output.render(args, result)[0].text);
  };
  const sql = 'SELECT 1 AS a, 2 AS b';
  const matrix = { columns: ['a', 'b'], rows: [[1, 2]], returned_rows: 1, truncated: false };
  const page = await sqliteRequest(new Request('http://localhost/', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation: 'query', id, sql }) }), sources);
  assert.deepEqual(await page.json(), matrix);
  assert.deepEqual(await render(sql, undefined, false), matrix);
  assert.deepEqual((await render(sql, 1)).pairs, [['a', 1], ['b', 2]]);
  assert.deepEqual((await render(sql + ' WHERE 0')).columns, ['a', 'b']);
  assert.deepEqual((await render(sql + ' UNION ALL SELECT 3, 4')).rows, [[1, 2], [3, 4]]);
  for (const [extra, limit, reason] of [['4', 1, 'row_limit'], ['zeroblob(524288)', 2, 'byte_limit']]) {
    const { query_ref, snapshot_id, ...result } = await render(sql + ' UNION ALL SELECT 3, ' + extra, limit);
    assert.deepEqual(result, { ...matrix, truncated: true, truncation_reason: reason });
  }
  // With pairs the pinned DSH would omit part of this otherwise intact receipt.
  const wide = await render('SELECT hex(zeroblob(24800)) AS c1, ' +
    Array.from({ length: 29 }, (_, i) => '1 AS c' + (i + 2)).join(', '));
  assert.equal(wide.rows?.[0][0].length, 49600);
  assert.equal(wide.columns.length, 30);
  // 1,048,500 UTF-8 bytes fit the SQLite preview. Wrapping the pairs and metadata would exceed 1 MiB.
  const large = await render("SELECT replace(hex(zeroblob(174750)), '0', '界') AS a, 2 AS b");
  assert.equal(large.truncated, false);
  assert.equal(large.rows[0][0].length, 349500);
  assert.equal(large.rows[0][1], 2);
});

test('maintenance database references never switch targets after rediscovery, replacement or revocation', async t => {
  const { root, path, sources } = await fixture(t);
  const [list, schema, query] = sqliteTools(sources, { workbench: true });
  const exec = { agent: { session: { id: 'main' } }, signal: new AbortController().signal, callId: 'query' };
  const sql = 'SELECT Label FROM "Source Name"';
  sources.configure({ kind: 'directory', path: root });
  const discover = () => list.execute({}, exec);
  const read = database_id => query.execute({ database_id, sql }, exec);
  await assert.rejects(query.execute({ sql }, exec), /database_id/u);
  const { databases: [first] } = await discover();
  assert.match(first.id, /^d_\d{12}$/u);
  await assert.rejects(query.execute({ sql }, exec), /database_id/u);
  await mkdir(join(root, 'a'));
  createSQLite(join(root, 'a', first.path), 'South');
  const { databases: [other, same] } = await discover();
  assert.equal(first.id, same.id);
  assert.deepEqual((await read(other.id)).rows, [['South']]);
  assert.deepEqual((await read(first.id)).rows, [['North']]);
  await assert.rejects(schema.execute({ database_id: first.id }, { ...exec, agent: { session: { id: 'other' } } }), /database_id/u);
  const db = new DatabaseSync(path);
  try { db.exec('CREATE TABLE added(x)'); } finally { db.close(); }
  await assert.rejects(read(first.id), /快照/u);
  await assert.rejects(read((await sources.list()).databases[1].id), /快照/u);
  await assert.rejects(schema.execute({ database_id: first.id }, exec), /快照/u);
  sources.configure({ kind: 'file', path });
  await assert.rejects(read(other.id), /配置|发现/u);
  const { databases: [file] } = await discover();
  assert.deepEqual(await schema.execute({}, exec), await schema.execute({ database_id: file.id }, exec));
  sources.configure({ kind: 'file', path: join(root, 'a', first.path) });
  await assert.rejects(query.execute({ sql }, exec), /配置|发现/u);
});

test('workbench schema lookup returns only the exact table or view and keeps source checks', async (t) => {
  const { path, root, sources } = await fixture(t);
  sources.configure({ kind: 'file', path });
  const { databases: [{ id: database_id }] } = await sources.list();
  const schema = (options) => sqliteTools(sources, options).find(tool => tool.name === 'get_sqlite_schema');
  const tool = schema({ workbench: true });
  const context = { agent: { session: { id: 'schema' } }, signal: new AbortController().signal };
  const lookup = (table) => tool.execute({ database_id, table }, context);
  const { relations } = await schema().execute({ database_id }, context);
  assert.deepEqual(await tool.execute({ database_id }, context), { relations });
  assert.deepEqual(Object.keys(schema().parameters.properties), ['database_id', 'table']);
  for (const table of ['Sales Data', 'Sales View']) {
    assert.deepEqual(await lookup(table), { relations: [relations.find(item => item.name === table)] });
    assert.deepEqual(await schema().execute({ database_id, table }, context), await lookup(table));
  }
  await assert.rejects(lookup('sales data'), /table/u);
  sources.configure({ kind: 'directory', path: root });
  await assert.rejects(lookup('Sales Data'), /发现|配置/u);
});

test('keeps schema introspection independent of real tables named like SQLite pragma helpers', async (t) => {
  const { path, sources } = await fixture(t);
  const writer = new DatabaseSync(path);
  try {
    writer.exec(`
      CREATE TABLE pragma_table_list(x);
      CREATE TABLE pragma_table_xinfo(x);
      CREATE TABLE pragma_foreign_key_list(x);
      CREATE TABLE pragma_module_list(x);
      CREATE TABLE pragma_function_list(x);
      CREATE TABLE "A's; Data" ("A's Key" INTEGER PRIMARY KEY);
      CREATE VIEW "Broken View" AS SELECT * FROM "Missing Table";
      INSERT INTO pragma_function_list VALUES ('a');
    `);
  } finally {
    writer.close();
  }
  sources.configure({ kind: 'file', path });
  const id = (await sources.list()).databases[0].id;
  const { relations } = await sources.metadata(id);
  assert.equal(relations.find(({ name }) => name === "A's; Data").columns[0].name, "A's Key");
  const broken = relations.find(({ name }) => name === 'Broken View');
  assert.equal(broken.kind, 'view');
  assert.match(broken.error, /Missing Table/u);
  assert.deepEqual(await sources.metadata(id, undefined, broken.name), { relations: [broken] });
  assert.deepEqual((await sources.metadata(id, undefined, "A's; Data")).relations.map(item => item.name), ["A's; Data"]);
  assert.deepEqual((await sources.query(id, 'SELECT upper(x), count(*) FROM pragma_function_list')).rows, [['A', 1]]);
  await assert.rejects(sources.query(id, "SELECT load_extension('disabled')"), /只读/u);
});

test('rejects side effects and batches without altering any source or creating sidecars', async (t) => {
  const { home, root, path, sources } = await fixture(t);
  const outside = join(home, 'outside.db');
  const output = join(home, 'created.db');
  const literal = (name) => `'${name.replaceAll("'", "''")}'`;
  createSQLite(outside);
  const before = await readFile(path);
  const outsideBefore = await readFile(outside);
  const entries = (await readdir(home)).sort();
  sources.configure({ kind: 'file', path });
  const id = (await sources.list()).databases[0].id;
  const forbidden = [
    'INSERT INTO "Source Name" VALUES (\'oops\')', 'WITH x AS (SELECT 1) UPDATE "Source Name" SET "Label" = \'oops\' RETURNING *',
    'DELETE FROM "Source Name"', 'DROP TABLE "Source Name"', 'CREATE TEMP TABLE x(y)', 'BEGIN', 'ANALYZE', 'REINDEX',
    'PRAGMA query_only=OFF', 'PRAGMA main.user_version=3', `ATTACH ${literal(outside)} AS ext`, `ATTACH ${literal(output)} AS ext`,
    `VACUUM INTO ${literal(output)}`, `SELECT load_extension(${literal(output)})`,
    'SELECT * FROM pragma_journal_mode', 'SELECT * FROM temp.sqlite_schema', 'SELECT COUNT(*) FROM temp.sqlite_schema',
    'SELECT 1; SELECT 2', 'SELECT 1; -- line\r\n SELECT 2', 'SELECT 1; /* ok */ SELECT 2', 'SELECT 1\0; DELETE FROM "Source Name"',
    'SELECT 1;\u00a0SELECT 2', '/* only comment */',
  ];
  // Each rejected statement runs in its own read process, up to the source's four-read limit.
  for (let i = 0; i < forbidden.length; i += 4) {
    await Promise.all(forbidden.slice(i, i + 4).map(sql =>
      assert.rejects(sources.query(id, sql), /只读|单条|无效/u, sql)));
  }
  await assert.rejects(sources.query(id, 'SELECT * FROM sqlite_dbpage'), /只读|no such table/u);
  assert.deepEqual((await sources.query(id, `SELECT '; SELECT 2' AS "Value"; -- comment`)).rows, [['; SELECT 2']]);
  assert.deepEqual(await readFile(path), before);
  assert.deepEqual(await readFile(outside), outsideBefore);
  assert.deepEqual(await readdir(root), [path.slice(root.length + 1)]);
  assert.deepEqual((await readdir(home)).sort(), [...entries, 'instance'].sort());
});

test('reads clean WAL-mode snapshots without sidecars and rejects an active WAL or journal without changing files', async (t) => {
  const { path, root, sources } = await fixture(t);
  const writer = new DatabaseSync(path);
  writer.exec('PRAGMA journal_mode = WAL');
  writer.close();
  sources.configure({ kind: 'file', path });
  const id = (await sources.list()).databases[0].id;
  const clean = await readFile(path);
  assert.deepEqual((await sources.query(id, 'SELECT 1')).rows, [[1]]);
  assert.deepEqual(await readFile(path), clean);
  assert.equal((await readdir(root)).length, 1);

  const active = new DatabaseSync(path);
  try {
    active.exec('INSERT INTO "Source Name" VALUES (\'pending checkpoint\')');
    const before = await Promise.all([path, path + '-wal', path + '-shm'].map((file) => readFile(file)));
    await assert.rejects(sources.metadata(id), /快照.*日志/u);
    await assert.rejects(sources.query(id, 'SELECT 1'), /快照.*日志/u);
    const [list] = sqliteTools(sources, { workbench: true });
    const discovery = await list.execute({}, { agent: { session: { id: 'wal' } }, signal: new AbortController().signal });
    assert.match(discovery.warning, /快照/u);
    assert.deepEqual(discovery.databases, []);
    assert.match(sources.discoverySummary(), /不完整/u);
    assert.deepEqual(await Promise.all([path, path + '-wal', path + '-shm'].map((file) => readFile(file))), before);
  } finally {
    active.close();
  }

  await writeFile(path + '-journal', 'incomplete');
  await assert.rejects(sources.metadata(id), /快照.*日志/u);
  assert.equal(await readFile(path + '-journal', 'utf8'), 'incomplete');
});
