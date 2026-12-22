import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { SQLiteSources } from 'dsh-semantic-core';
import { createSQLite, sqliteFixture as fixture } from './support/sqlite-fixture.mjs';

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
