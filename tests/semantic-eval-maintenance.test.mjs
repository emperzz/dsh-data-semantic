import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { SQLiteSources, sqliteDiscoveryId } from 'dsh-semantic-core';
import { readDataset } from '../packages/semantic-eval/src/dataset.ts';
import { maintenanceSplit } from '../packages/semantic-eval/src/maintenance-split.ts';
import { managedDataset } from '../packages/semantic-plugin/src/evaluation-datasets.ts';
import { evaluationSourceScope, restrictEvaluationAgents } from '../packages/semantic-plugin/src/evaluation-access.ts';
import { configureDocuments, documentsAuthorized, maintenanceAssignment, restoreDocuments } from '../packages/semantic-plugin/src/maintenance-documents.ts';
import { sqliteRequest } from '../packages/semantic-plugin/src/sqlite-host.ts';
import { createEvaluationHome } from '../scripts/evaluation.mjs';
import { hostFixture } from './support/dev-host.mjs';
import { birdFixture, installFixture, publishFixture } from './support/evaluation-fixture.mjs';
import { installKaggle } from './support/kaggle-fixture.mjs';

async function fixture(t, dataset = 'bird-dev') {
  const { home } = await hostFixture(t, { dataset });
  if (dataset === 'kaggledbqa') await installKaggle(home);
  else {
    const f = await birdFixture(t);
    const rows = Array.from({ length: 20 }, (_, i) => ({
      question_id: 100 + i, db_id: i < 15 ? 'db0' : 'db1', question: 'Question-' + i,
      SQL: 'SELECT value AS secret_' + i + ' FROM sample', evidence: 'Hint-' + i, difficulty: 'simple',
    }));
    await writeFile(f.dataset, JSON.stringify(rows));
    await installFixture(home, f);
  }
  return { home, ...managedDataset(home) };
}

function access(home) {
  const sources = new SQLiteSources(join(home, 'semantic-sqlite-source.json'), undefined, evaluationSourceScope(home));
  const request = body => sqliteRequest(new Request('http://localhost/', body && {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), sources, home);
  const save = async (candidate, percent, status = 200) => {
    const response = await request({ operation: 'configure', candidate, percent });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };
  const docs = join(home, 'deepseek-harness/default-workspace/database-documents');
  const qa = join(docs, 'maintenance-qa');
  return { sources, request, save, docs, qa, view: async () => (await request()).json() };
}

test('a saved grant only publishes its prefix, retains exposure across revocation and rejects repartitioning', async t => {
  const { home, datasetFile, dbRoot } = await fixture(t);
  const { qa, docs, request, save, view, sources } = access(home);
  const initial = await view();
  assert.equal(initial.maintenance.percent, 70);
  assert.equal(initial.maintenance.locked, false);
  assert.equal(initial.maintenance.totals.db0, 15);
  assert.equal(initial.maintenance.totals.db2, 0);
  assert.doesNotMatch(JSON.stringify(initial), /Question-|secret_|Hint-/u);
  await save('', 90);
  assert.equal((await sources.list()).source, null);
  await save('db0', 0);
  assert.ok(existsSync(join(docs, 'index.md')));
  assert.ok(!existsSync(qa));
  for (const value of [-1, 101, null, 70.5, '20']) await save('db0', value, 422);
  assert.equal((await request({ operation: 'configure', candidate: '*', percent: 60, seed: 1 })).status, 400);
  await save('db0', 70);
  const [{ id }] = (await sources.list()).databases;
  const assigned = maintenanceAssignment(home);
  const [first] = assigned.databases;
  assert.equal((await view()).maintenance.locked, true);
  assert.deepEqual(assigned.exposed, first.maintenance.toSorted((a, b) => a - b));
  assert.equal(documentsAuthorized(home), true);
  const index = await readFile(join(qa, 'index.md'), 'utf8');
  assert.match(index, /db0\/batch-2.jsonl/u);
  assert.doesNotMatch(index, /db1|Question-|secret_|Hint-/u);
  const rows = [];
  for (const n of [1, 2]) {
    const text = await readFile(join(qa, 'db0', 'batch-' + n + '.jsonl'), 'utf8');
    rows.push(...text.trim().split('\n').map(line => JSON.parse(line)));
  }
  const data = JSON.parse(await readFile(datasetFile));
  assert.deepEqual(rows, first.maintenance.map(id => {
    const { difficulty, ...row } = data.find(q => q.question_id === id);
    return row;
  }));
  assert.doesNotMatch(await readFile(join(docs, 'index.md'), 'utf8'), /Question-|secret_|Hint-|maintenance-qa/u);
  await save('db1', 70);
  assert.equal(existsSync(join(qa, 'db0')), false);
  await assert.rejects(sources.metadata(id));
  assert.equal((await view()).maintenance.exposed, 15);
  await save('', 70);
  assert.equal((await sources.list()).source, null);
  assert.equal(existsSync(qa), false);
  const reopened = access(home);
  await restoreDocuments(home, reopened.sources);
  assert.equal((await reopened.view()).maintenance.percent, 70);
  assert.equal((await reopened.view()).maintenance.locked, true);
  const settings = join(home, 'semantic-maintenance.json');
  await rename(settings, settings + '.held');
  createEvaluationHome(home);
  assert.match((await reopened.save('', 100, 409)).message, /记录缺失/u);
  await rename(settings + '.held', settings);
  for (const percent of [0, 60, 100]) assert.match((await reopened.save('db0', percent, 409)).message, /已固定/u);
  await reopened.save('*', 70);
  assert.deepEqual(maintenanceAssignment(home).databases, assigned.databases);
  assert.equal((await view()).maintenance.exposed, 15);
  await writeFile(datasetFile, JSON.stringify(data.toReversed()));
  assert.equal(documentsAuthorized(home), false);
  await publishFixture(dbRoot);
  assert.equal(documentsAuthorized(home), false);
  assert.throws(() => maintenanceAssignment(home), /干净环境/u);
  assert.match((await save('*', 70, 409)).message, /干净环境/u);
  await save('', 70);
  assert.equal((await sources.list()).source, null);
});

test('partial grant changes deny direct SQL and a linked projection cannot prevent revocation', async t => {
  const { home, dbRoot } = await fixture(t);
  const { docs, save, sources } = access(home);
  await save('db0', 70);
  const config = join(home, 'semantic-sqlite-source.json');
  const original = await readFile(config);
  const all = { kind: 'directory', path: dbRoot };
  await writeFile(config, JSON.stringify(all));
  assert.deepEqual((await sources.list()).databases, []);
  const reopened = access(home);
  await restoreDocuments(home, reopened.sources);
  assert.deepEqual((await reopened.sources.list()).databases, []);
  await assert.rejects(sources.query(sqliteDiscoveryId(all, 'db1/db1.sqlite'), 'SELECT * FROM sample'));
  await writeFile(config, original);
  const settings = join(home, 'semantic-maintenance.json');
  const saved = await readFile(settings);
  const changed = JSON.parse(saved);
  changed.basis.algorithm = 'other';
  await writeFile(settings, JSON.stringify(changed));
  assert.equal(documentsAuthorized(home), false);
  await writeFile(settings, saved);
  assert.equal(documentsAuthorized(home), true);
  const held = join(home, 'tmp', 'preserved');
  await rename(docs, held);
  await symlink(held, docs, 'junction');
  await save('', 70);
  assert.equal((await sources.list()).source, null);
  assert.ok(existsSync(join(held, 'index.md')));
  assert.equal(documentsAuthorized(home), false);
  await save('db1', 0, 409);
});

test('revocation supersedes pending preparation, in-flight reads and same-turn search results', async t => {
  const { home } = await fixture(t);
  const { docs, sources, save } = access(home);
  await save('db0', 70);
  const hooks = new Map();
  restrictEvaluationAgents({
    on: (name, handler) => hooks.set(name, handler),
    get: () => ({ composedPreset: () => 'semantic' }),
    tools: { guard: handler => hooks.set('guard', handler) },
  }, home);
  const agent = { session: { header: { cwd: join(home, 'deepseek-harness/default-workspace') } } };
  const exec = { agent, name: 'grep' };
  await hooks.get('agent/pre-step')({ agent, messages: [], turn: 1 }, () => ({ kind: 'enter', messages: [] }));
  assert.equal(hooks.get('guard')(exec), undefined);
  const pending = configureDocuments(home, sources, '*', 70);
  await configureDocuments(home, sources, '', 70);
  const decision = await hooks.get('tools/post-execute')(exec, { isError: false }, () => ({ kind: 'accept' }));
  assert.equal(decision.kind, 'block');
  assert.match(hooks.get('guard')({ agent, name: 'read' }), /失效/u);
  await assert.rejects(pending, { status: 409, message: /来源已变更/u });
  assert.equal(existsSync(docs), false);
  assert.equal((await sources.list()).source, null);
  assert.equal(maintenanceAssignment(home).exposed.length, 11);
});

test('Kaggle maintenance never exports split lists or parsed SQL, and rejects links, partial and replaced files', async t => {
  const { home } = await fixture(t, 'kaggledbqa');
  const { save, docs, qa, sources } = access(home);
  await save('Pesticide', 100);
  const file = join(qa, 'Pesticide/batch-1.jsonl');
  const original = await readFile(file);
  assert.match(original.toString(), /SELECT value FROM sample/u);
  assert.doesNotMatch(original.toString(), /fewshot|test|private|evidence|examples|\.json/u);
  assert.equal(documentsAuthorized(home), true);
  await writeFile(file, 'replaced');
  assert.equal(documentsAuthorized(home), false);
  await unlink(file);
  assert.equal(documentsAuthorized(home), false);
  await writeFile(file, original);
  const other = join(home, 'tmp', 'private');
  await rename(join(qa, 'Pesticide'), other);
  await symlink(other, join(qa, 'Pesticide'), 'junction');
  assert.equal(documentsAuthorized(home), false);
  await unlink(join(qa, 'Pesticide'));
  await rename(other, join(qa, 'Pesticide'));
  await rename(docs, join(home, 'tmp', 'interrupted'));
  await restoreDocuments(home, sources);
  assert.deepEqual(await readFile(file), original);
  assert.equal(documentsAuthorized(home), true);
  await unlink(join(home, 'semantic-sqlite-source.json'));
  assert.equal(documentsAuthorized(home), false);
  await restoreDocuments(home, sources);
  assert.equal((await sources.list()).source, null);
});

for (const dataset of ['bird-dev', 'kaggledbqa']) {
  test(dataset + ' assigns the same nested prefixes per database independently of input order and original splits', async t => {
    const f = await fixture(t, dataset);
    const input = readDataset(f.datasetFile);
    const split = percent => maintenanceSplit(input, f.databases, percent);
    const baseline = split();
    assert.equal(baseline.percent, 70);
    assert.deepEqual(baseline, maintenanceSplit(readDataset(f.datasetFile), f.databases, 70));
    assert.deepEqual(baseline.databases, maintenanceSplit({ ...input,
      questions: input.questions.toReversed().map(q => ({ ...q, origin: undefined })),
    }, f.databases.toReversed(), 70).databases);
    assert.notDeepEqual(baseline.basis, maintenanceSplit({ ...input, text: input.text + ' ' }, f.databases).basis);
    const complete = split(100);
    for (const percent of [0, 1, 50, 70, 95, 100]) {
      const current = split(percent);
      assert.deepEqual(current.basis, baseline.basis);
      assert.equal(current.databases.length, f.databases.length);
      for (const { database, maintenance, holdout } of current.databases) {
        const all = complete.databases.find(row => row.database === database).maintenance;
        const expected = input.questions.filter(q => q.db_id === database).map(q => q.question_id);
        assert.deepEqual([...maintenance, ...holdout], all);
        assert.deepEqual(all.toSorted((a, b) => a - b), expected);
        assert.equal(maintenance.length, Math.round(expected.length * percent / 100));
      }
    }
    if (dataset === 'bird-dev') {
      // Pin v1 across releases as well as across restarts.
      assert.equal(baseline.basis.algorithm, 'maintenance-sha256-v1');
      assert.deepEqual(baseline.databases[0].maintenance, [107, 103, 110, 113, 114, 105, 104, 106, 111, 100, 108]);
      assert.deepEqual(baseline.databases[1].maintenance, [116, 119, 117, 115]);
    } else {
      const splits = new Set(baseline.databases.flatMap(row => row.maintenance).map(id => input.questions[id].origin.split));
      assert.deepEqual(splits, new Set(['test', 'fewshot']));
    }
    for (const invalid of [-1, 101, 5.5, '70', null, NaN]) assert.throws(() => split(invalid));
    assert.throws(() => maintenanceSplit(input, []));
    assert.throws(() => maintenanceSplit({ ...input, questions: [...input.questions, input.questions[0]] }, f.databases));
  });
}
