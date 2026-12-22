import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { SQLiteSources } from 'dsh-semantic-core';
import { sqliteTools } from '../packages/semantic-plugin/src/sqlite-host.ts';
import { createSQLite } from './support/sqlite-fixture.mjs';

async function fixture(t) {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'semantic-sqlite-'));
  t.after(() => rm(home, { force: true, recursive: true }));
  const root = join(home, 'sources');
  const path = join(root, 'sales # 中文.sqlite');
  const configuration = join(home, 'instance', 'sqlite-source.json');
  await mkdir(root);
  createSQLite(path);
  return { home, root, path, configuration, sources: new SQLiteSources(configuration) };
}

test('only small stable predictions can carry validated rows into scoring on the same snapshot', async t => {
  const { path, configuration, home } = await fixture(t);
  const trace = join(home, 'prediction-executions');
  const worker = join(home, 'trace-worker.mjs');
  const realWorker = new URL('../packages/semantic-core/src/sqlite/worker.ts', import.meta.url);
  await writeFile(worker, `
    import { appendFileSync } from 'node:fs';
    import ${JSON.stringify(realWorker.href)};
    const send = process.send.bind(process);
    process.send = (message, ...args) => {
      if (message.stage === 'prediction') appendFileSync(${JSON.stringify(trace)}, 'P');
      return send(message, ...args);
    };
  `);
  const sources = new SQLiteSources(configuration, pathToFileURL(worker));
  const db = new DatabaseSync(path);
  db.exec('CREATE VIEW clock_value AS SELECT current_timestamp AS value');
  db.close();
  sources.configure({ kind: 'file', path });
  const { databases: [{ id }] } = await sources.list();
  const sql = 'SELECT count(*) FROM "Store Types"';
  let validated;
  assert.deepEqual(await sources.compare(id, sql, 'SELECT 1 WHERE 0', { onValidated: receipt => { validated = receipt; } }), { equal: false });
  assert.ok(validated);
  assert.equal(JSON.stringify(validated), '{}');
  const grade = (prediction, reference) => sources.compare(id, prediction, reference, { validated, projectColumns: true });
  assert.deepEqual(await grade(sql, 'SELECT 1'), { equal: true, birdEqual: true });
  assert.equal(await readFile(trace, 'utf8'), 'P', 'only validation executed the prediction');
  assert.deepEqual(await grade('SELECT 2', 'SELECT 1'), { equal: false, birdEqual: false });
  const changed = new DatabaseSync(path);
  changed.exec(`INSERT INTO "Store Types" VALUES ('WA', 2)`);
  changed.close();
  assert.deepEqual(await grade(sql, 'SELECT 2'), { equal: true, birdEqual: true });
  assert.equal(await readFile(trace, 'utf8'), 'PPP', 'different SQL and a changed snapshot each executed the prediction again');
  for (const prediction of ['SELECT value FROM clock_value', 'SELECT random()', "SELECT datetime('now')",
    'WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<257) SELECT 1 FROM n',
    "WITH RECURSIVE s(i,x) AS (VALUES(0,'a') UNION ALL SELECT i+1,x||x FROM s WHERE i<17) SELECT x FROM s WHERE i=17"]) {
    const result = await sources.compare(id, prediction, 'SELECT 1 WHERE 0', {
      onValidated: () => assert.fail('unexpected reusable result for ' + prediction),
    });
    assert.deepEqual(result, { equal: false });
  }
});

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
  for (const sql of [
    'INSERT INTO "Source Name" VALUES (\'oops\')', 'WITH x AS (SELECT 1) UPDATE "Source Name" SET "Label" = \'oops\' RETURNING *',
    'DELETE FROM "Source Name"', 'DROP TABLE "Source Name"', 'CREATE TEMP TABLE x(y)', 'BEGIN', 'ANALYZE', 'REINDEX',
    'PRAGMA query_only=OFF', 'PRAGMA main.user_version=3', `ATTACH ${literal(outside)} AS ext`, `ATTACH ${literal(output)} AS ext`,
    `VACUUM INTO ${literal(output)}`, `SELECT load_extension(${literal(output)})`,
    'SELECT * FROM pragma_journal_mode', 'SELECT * FROM temp.sqlite_schema', 'SELECT COUNT(*) FROM temp.sqlite_schema',
    'SELECT 1; SELECT 2', 'SELECT 1; -- line\r\n SELECT 2', 'SELECT 1; /* ok */ SELECT 2', 'SELECT 1\0; DELETE FROM "Source Name"',
    'SELECT 1;\u00a0SELECT 2', '/* only comment */',
  ]) {
    await assert.rejects(sources.query(id, sql), /只读|单条|无效/u, sql);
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
    assert.deepEqual(await Promise.all([path, path + '-wal', path + '-shm'].map((file) => readFile(file))), before);
  } finally {
    active.close();
  }

  await writeFile(path + '-journal', 'incomplete');
  await assert.rejects(sources.metadata(id), /快照.*日志/u);
  assert.equal(await readFile(path + '-journal', 'utf8'), 'incomplete');
});

test('interrupts a long-running read in its subprocess and can run another query', async (t) => {
  const { path, sources } = await fixture(t);
  sources.configure({ kind: 'file', path });
  const id = (await sources.list()).databases[0].id;
  const controller = new AbortController();
  const start = Date.now();
  const unbounded = 'WITH RECURSIVE x(n) AS (VALUES(1) UNION ALL SELECT n FROM x) SELECT count(*) FROM x';
  const pending = sources.query(id, unbounded, { signal: controller.signal });
  setTimeout(() => controller.abort(), 400);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.ok(Date.now() - start < 5000);
  await assert.rejects(sources.query(id, unbounded), /超时/u);
  assert.deepEqual((await sources.query(id, 'SELECT 1')).rows, [[1]]);
});

test('rejects a database that changes identity between source resolution and the read process', async (t) => {
  const { home, path, configuration, sources } = await fixture(t);
  sources.configure({ kind: 'file', path });
  const id = (await sources.list()).databases[0].id;
  const replacement = join(home, 'replacement.db');
  createSQLite(replacement, 'Replacement');
  const realWorker = new URL('../packages/semantic-core/src/sqlite/worker.ts', import.meta.url);
  const delayedWorker = pathToFileURL(join(home, 'delayed.mjs'));
  await writeFile(delayedWorker, `
    import { renameSync } from 'node:fs';
    import ${JSON.stringify(realWorker.href)};
    renameSync(${JSON.stringify(path)}, ${JSON.stringify(path + '.old')});
    renameSync(${JSON.stringify(replacement)}, ${JSON.stringify(path)});
  `);
  const delayedRead = new SQLiteSources(configuration, delayedWorker);
  await assert.rejects(delayedRead.query(id, 'SELECT "Label" FROM "Source Name"'), /读取期间发生变化/u);
  assert.deepEqual((await sources.query(id, 'SELECT "Label" FROM "Source Name"')).rows, [['Replacement']]);
});
