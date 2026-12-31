import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { link, mkdir, readFile, symlink, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { KnowledgeStore, SQLiteSources, sqliteDiscoveryId } from 'dsh-semantic-core';
import { evaluationEnvironment, createEvaluationHome, stopEvaluation } from '../scripts/evaluation.mjs';
import { assertFormalPath, checkEvaluationHome, marker } from '../packages/semantic-plugin/src/evaluation-environment.ts';
import { evaluationSourceScope } from '../packages/semantic-plugin/src/evaluation-access.ts';
import { configureDocuments } from '../packages/semantic-plugin/src/maintenance-documents.ts';
import { birdFixture, installFixture } from './support/evaluation-fixture.mjs';
import { hostFixture, launcherFixture } from './support/dev-host.mjs';
import { seedDocument } from './support/seed-document.mjs';

async function login(url) {
  const auth = await fetch(url, { redirect: 'manual' });
  const cookie = auth.headers.getSetCookie().map(entry => entry.split(';', 1)[0]).join('; ');
  assert.ok(cookie);
  return (path, init) => fetch(new URL('/api/semantic-workbench.' + path, url), { ...init, headers: { cookie, ...init?.headers } });
}

test('formal DSH ignores the registered evaluation store including a configured override', { timeout: 120_000 }, async t => {
  const { home, start } = await hostFixture(t);
  const config = join(home, 'semantic-evaluation.json');
  await writeFile(config, '{"version":1}');
  const instance = start(0, { SEMANTIC_EVAL_CONFIG: config });
  const request = await login(await instance.ready);
  assert.deepEqual(await (await request('environment')).json(), { environment: 'formal' });
  for (const path of ['evaluation?view=batches', 'evaluation-settings']) {
    for (const method of ['GET', 'POST']) assert.ok(!(await request(path, { method })).ok);
  }
  assert.equal(existsSync(join(home, 'semantic-eval')), false);
});

test('a single evaluation host keeps owner settings and knowledge across stop, reopen and interruption', { timeout: 240_000 }, async t => {
  const { home, start } = await hostFixture(t, { dataset: 'bird-dev' });
  const instance = start();
  const url = await instance.ready;
  const request = await login(url);
  assert.deepEqual(await (await request('environment')).json(), { environment: 'bird-dev' });
  assert.deepEqual(await (await request('assets')).json(), []);
  const policy = await (await request('auto-review-policy')).json();
  assert.equal(policy.enabled, false);
  const duplicate = await start().exited;
  assert.notEqual(duplicate.code, 0);
  assert.match(duplicate.output, /已启动/u);
  const store = new KnowledgeStore(join(home, 'knowledge'));
  const field = { id: '01K00000000000000000000001', name: 'value', semantic_type: 'identifier' };
  seedDocument(store.catalogRoot, 'field', field);
  const pending = store.submitAssetCreation({ asset: { id: 'db0.sample', database: 'db0', table_name: 'sample', kind: 'table',
    columns: [{ name: 'value', data_type: 'int', field_id: field.id }], source_system: 'sqlite' },
    rationale: 'Fixture', proposer: 'assistant', dshSessionId: 'session-test' });
  assert.equal(pending.status, 'pending');
  const enable = await request('auto-review-policy', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scope: { enabled: true }, version: policy.version }) });
  assert.equal(enable.status, 200);
  await stopEvaluation(home);
  assert.equal((await instance.exited).code, 130);
  const reopened = start(Number(url.port));
  const get = await login(await reopened.ready);
  assert.equal((await (await get('auto-review-policy')).json()).enabled, true);
  assert.equal((await (await get('asset-creations?id=' + pending.id)).json()).status, 'pending');
  await reopened.interrupt();
  const recovered = start();
  assert.ok(await recovered.ready);
  assert.equal((await recovered.stop()).code, 130);
});

test('reopening rejects a foreign identity, unmarked directories and linked state', async t => {
  const { home } = await hostFixture(t, { dataset: 'bird-dev' });
  const env = evaluationEnvironment(home);
  assert.deepEqual(Object.keys(env).filter(name => /^(SEMANTIC_|OPENAI_|DEEPSEEK_|DSH_(?!HOME))|_API_KEY$/iu.test(name)), []);
  assert.equal(createEvaluationHome(home), home);
  assert.throws(() => assertFormalPath(join(home, 'knowledge')), /评测/u);
  const other = join(dirname(home), 'other');
  await mkdir(other);
  assert.throws(() => createEvaluationHome(other));
  await writeFile(join(other, marker), await readFile(join(home, marker)));
  assert.throws(() => checkEvaluationHome(other), /不符/u);
  for (const name of ['knowledge', 'semantic-eval']) {
    const path = join(home, name);
    await symlink(other, path, 'junction');
    assert.throws(() => createEvaluationHome(home), /链接/u);
    await unlink(path);
  }
});

test('evaluation host rejects a shared DSH home-level configuration before loading the host', async t => {
  const { home } = await hostFixture(t, { dataset: 'bird-dev' });
  const patch = join(dirname(home), 'cordis.patch.yml');
  await writeFile(patch, '[]');
  await link(patch, join(home, 'cordis.patch.yml'));
  assert.throws(() => createEvaluationHome(home), /链接/u);
});

test('formal startup refuses a profile junction into an evaluation home before writing the manifest', async t => {
  const { root, formal, home, cli } = await launcherFixture(t);
  cli.createEvaluationHome();
  await mkdir(formal);
  const profiles = join(home, 'profiles');
  await mkdir(profiles);
  await symlink(profiles, join(formal, 'profiles'), 'junction');
  const result = spawnSync(process.execPath, ['scripts/dev.mjs', '--dump-config'], {
    cwd: root, env: { ...process.env, SEMANTIC_DSH_HOME: formal, SEMANTIC_CATALOG_ROOT: join(formal, 'knowledge') },
    encoding: 'utf8',
  });
  assert.equal(existsSync(join(profiles, 'semantic-workbench-fullpage')), false);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /评测/u);
});

test('SQLite authorization follows the candidate layout on discovery, direct IDs and source changes', async t => {
  const { home } = await hostFixture(t, { dataset: 'bird-dev' });
  const f = await birdFixture(t);
  const registry = join(home, 'semantic-evaluation.json');
  const sqlite = new SQLiteSources(join(home, 'semantic-sqlite-source.json'), undefined, evaluationSourceScope(home));
  const old = { kind: 'directory', path: f.dbRoot };
  await writeFile(registry, JSON.stringify({ version: 1, datasets: [
    { id: 'dev', label: 'BIRD Dev', datasetFile: f.dataset, dbRoot: f.dbRoot },
  ] }));
  assert.throws(() => sqlite.configure(old));
  await installFixture(home, f);
  assert.throws(() => sqlite.configure(old));
  const source = { kind: 'directory', path: f.dbRoot };
  const single = { kind: 'file', path: join(f.dbRoot, 'db0', 'db0.sqlite') };
  const extra = join(f.dbRoot, 'control.sqlite');
  await writeFile(extra, await readFile(single.path));
  assert.throws(() => sqlite.configure({ kind: 'file', path: extra }));
  await unlink(extra);
  const sibling = join(dirname(f.dbRoot), '...sqlite');
  await writeFile(sibling, await readFile(single.path));
  assert.throws(() => sqlite.configure({ kind: 'file', path: sibling }), { status: 422 });
  await unlink(sibling);
  await configureDocuments(home, sqlite, '*', 0);
  assert.equal((await sqlite.list()).databases.length, 11);
  await assert.rejects(sqlite.metadata(sqliteDiscoveryId(source, 'control.sqlite')));
  await configureDocuments(home, sqlite, 'db0', 0);
  const { databases } = await sqlite.list();
  assert.equal(databases.length, 1);
  const id = databases[0].id;
  assert.equal((await sqlite.query(id, 'select value from sample')).returned_rows, 1);
  await unlink(f.dataset);
  await assert.rejects(sqlite.query(id, 'select value from sample'));
  assert.equal((await sqlite.list()).databases.length, 0);
});

test('a newly added SQLite backup cannot silently expand the registered eleven maintenance candidates', async t => {
  const { home } = await hostFixture(t, { dataset: 'bird-dev' });
  const f = await birdFixture(t);
  await installFixture(home, f);
  const sqlite = new SQLiteSources(join(home, 'semantic-sqlite-source.json'), undefined, evaluationSourceScope(home));
  const source = await configureDocuments(home, sqlite, '*', 0);
  assert.equal((await sqlite.list()).databases.length, 11);
  const backup = join(f.dbRoot, 'backup', 'backup.sqlite');
  await mkdir(dirname(backup));
  await writeFile(backup, await readFile(join(f.dbRoot, 'db0', 'db0.sqlite')));
  await assert.rejects(sqlite.query(sqliteDiscoveryId(source, 'backup/backup.sqlite'), 'SELECT value FROM sample'), { status: 422 });
  assert.equal((await sqlite.list()).databases.length, 0);
  assert.throws(() => sqlite.configure({ kind: 'file', path: backup }), { status: 422 });
  await unlink(backup);
  assert.equal((await sqlite.list()).databases.length, 11);
});
