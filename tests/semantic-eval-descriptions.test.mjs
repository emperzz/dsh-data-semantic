import assert from 'node:assert/strict';
import { chmod, link, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createBatch, createExecution, planDigest, readPlan, runBatch } from '../packages/semantic-eval/src/batch.ts';
import { inspectDescriptions } from '../packages/semantic-eval/src/descriptions.ts';
import { birdFixture, fixtureAnswer, installFixture } from './support/evaluation-fixture.mjs';
import { loadDescriptions } from '../packages/semantic-eval/headless/descriptions.ts';
import { documentFilter } from '../packages/semantic-eval/src/document-filter.ts';
import { createEvaluationHome } from '../scripts/evaluation.mjs';
import { SQLiteSources } from 'dsh-semantic-core';
import { sqliteRequest } from '../packages/semantic-plugin/src/sqlite-host.ts';
import { restoreDocuments } from '../packages/semantic-plugin/src/maintenance-documents.ts';

test('release documents exclude question text, hints and gold SQL while retaining business definitions', async t => {
  const { dbRoot } = await birdFixture(t);
  const { clean: filter } = documentFilter(dbRoot, 'bird-dev');
  assert.equal(filter('Total SAT scores\ncommonsense evidence: Excellence Rate = x/y'), 'Total SAT scores');
  for (const value of ['Compare <script>fixture</script> for 37', 'private evidence', 'SELECT value FROM sample',
    'Q: which school? A: first', '参考答案：first']) assert.equal(filter(value), '');
  assert.equal(filter('Total SAT scores'), 'Total SAT scores');
  const resultCodes = 'Full Time Result (H: Home Win, D: Draw, A: Away Win)';
  assert.equal(filter(resultCodes), resultCodes);
});

test('configuring BIRD publishes a complete authorized document directory and preserves owner files', async t => {
  const f = await birdFixture(t);
  const db = new DatabaseSync(join(f.dbRoot, 'db0/db0.sqlite'));
  db.exec('ALTER TABLE sample ADD COLUMN flag INTEGER');
  db.close();
  await csv(f.dbRoot, 'db0', 'sample', header +
    '\nvalue,  ,Business definition,,commonsense evidence: private evidence\nflag,Status,,integer,"0: no\n1: yes"');
  const home = createEvaluationHome(join(f.directory, 'bird-dev'));
  await installFixture(home, f);
  const sources = new SQLiteSources(join(home, 'semantic-sqlite-source.json'));
  const configure = candidate => sqliteRequest(new Request('http://localhost/', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operation: 'configure', candidate, percent: 0 }),
  }), sources, home);
  const work = join(home, 'deepseek-harness/default-workspace');
  const docs = join(work, 'database-documents');
  sources.configure({ kind: 'file', path: join(f.dbRoot, 'db0/db0.sqlite') });
  await restoreDocuments(home, sources);
  assert.equal((await configure('db0')).status, 200);
  const content = await readFile(join(docs, 'db-0/table-0.md'), 'utf8');
  assert.equal(content, [
    '# db0.sample',
    '## value', 'column_description: Business definition', 'Source: db0/database_description/sample.csv · 2',
    '## flag', 'column_name: Status', 'data_format: integer', 'value_description: 0: no\n1: yes',
    'Source: db0/database_description/sample.csv · 3',
  ].join('\n\n'));
  assert.equal((await configure('db0')).status, 200);
  // A host exit between the directory renames leaves the committed source grant intact.
  await rename(docs, join(home, 'tmp', 'interrupted-previous'));
  await restoreDocuments(home, sources);
  assert.equal(await readFile(join(docs, 'db-0/table-0.md'), 'utf8'), content);
  await writeFile(join(work, 'owner.md'), 'local');
  await writeFile(join(docs, 'owner.md'), 'local');
  assert.equal((await configure('db1')).status, 409);
  assert.equal(await readFile(join(docs, 'db-0/table-0.md'), 'utf8'), content);
  assert.equal(await readFile(join(work, 'owner.md'), 'utf8'), 'local');
});

const header = 'original_column_name,column_name,column_description,data_format,value_description';
async function csv(root, db, table, data) {
  const dir = join(root, db, 'database_description');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, table + '.csv'), data);
}

test('preflight counts physical columns, preserves CSV fields and excludes ambiguous bindings', async t => {
  const fixture = await birdFixture(t);
  const { dbRoot, run } = fixture;
  const db = new DatabaseSync(join(dbRoot, 'db0', 'db0.sqlite'));
  db.exec('CREATE TABLE "Sample logs" (id, "group", " group ", annotation, category, missing)');
  db.close();
  await createBatch(fixture);
  const { snapshot } = readPlan(run);
  await csv(dbRoot, 'db0', 'SAMPLE', '\uFEFF' + header + ',\r\nvalue,"code, ""A""","line 1\r\nline 2",text,0 means green,\r\n');
  await csv(dbRoot, 'db0', 'Sample logs', header + '\nid,,first,,\nID,,second,,\n group,,ambiguous,,\nannotation,,,,\ncategory,,valid,,\nother,,unknown,,');
  await csv(dbRoot, 'db1', 'sample', Buffer.from(header + '\nvalue,,1 \x96 red,,', 'latin1'));
  await csv(dbRoot, 'db2', 'sample', header + '\nvalue,,bad,,,extra');
  await csv(dbRoot, 'db3', 'other', header + '\nvalue,,unknown,,');
  const { preview, material } = await inspectDescriptions(dbRoot, snapshot);
  assert.deepEqual(preview.coverage, { databases: [2, 11], tables: [3, 12], columns: [3, 17] });
  for (const code of ['encoding', 'missing_file', 'missing_column', 'unknown_table', 'unknown_column',
    'duplicate_column', 'ambiguous_column', 'invalid_csv', 'empty']) {
    assert.ok(preview.diagnostics.some(d => d.code === code), code);
  }
  const table = (db, name) => material.databases.find(x => x.id.endsWith(':' + db + '/' + db + '.sqlite'))
    .tables.find(t => t.name === name);
  assert.deepEqual(table('db0', 'sample').records, [{
    column: 'value', source: 'db0/database_description/SAMPLE.csv', record: 2,
    original_column_name: 'value', column_name: 'code, "A"', column_description: 'line 1\r\nline 2',
    data_format: 'text', value_description: '0 means green',
  }]);
  assert.deepEqual(table('db0', 'Sample logs').records.map(row => [row.column, row.record]), [['annotation', 5], ['category', 6]]);
  assert.equal(table('db1', 'sample').records[0].column_description, '1 – red');
  assert.doesNotMatch(JSON.stringify(material), /private evidence|unknown|ambiguous|second/);
  await assert.rejects(inspectDescriptions(dbRoot, [{ ...snapshot[0], path: '../db0.sqlite' }, ...snapshot.slice(1)]));
  await link(fixture.dataset, join(dbRoot, 'db0', 'database_description', 'attack.csv'));
  await assert.rejects(inspectDescriptions(dbRoot, snapshot), /路径/);
});

test('changed business documents cannot be used to finish a maintenance grant', async t => {
  const f = await birdFixture(t);
  await csv(f.dbRoot, 'db0', 'sample', header + '\nvalue,,original,,');
  const source = await inspectDescriptions(f.dbRoot);
  await csv(f.dbRoot, 'db0', 'sample', header + '\nvalue,,changed,,');
  assert.throws(source.verifySource, /原生说明已变化/);
});

test('missing hints freeze as empty strings without accepting invalid text', async t => {
  const f = await birdFixture(t);
  const rows = JSON.parse(await readFile(f.dataset, 'utf8'));
  delete rows[0].evidence;
  rows[1].evidence = 42;
  await writeFile(f.dataset, JSON.stringify(rows));
  await assert.rejects(createBatch(f), /评分字段/);
  rows[1].evidence = null;
  await writeFile(f.dataset, JSON.stringify(rows));
  await createBatch(f);
  assert.deepEqual(readPlan(f.run).questions.map(row => row.evidence), ['', '']);
});

test('only B can send the frozen current hint, across runs', async t => {
  const f = await birdFixture(t);
  const { directory, dbRoot, run: original, model, image } = f;
  const rows = JSON.parse(await readFile(f.dataset, 'utf8'));
  rows[0].evidence = "value = 'green'\n条件二";
  rows[1].evidence = ' \t ';
  await writeFile(f.dataset, JSON.stringify(rows));
  await createBatch(f);
  const parent = readPlan(original);
  await csv(dbRoot, 'db0', 'sample', header + '\nvalue,,color,,');
  const prepareMaterial = async () => (await inspectDescriptions(dbRoot, parent.snapshot)).material;
  for (const strategy of ['A', 'B']) {
    const run = join(directory, 'batches', strategy);
    await createExecution({ run, original, model, image, sourceDigest: planDigest(parent), batchId: basename(original),
      strategy });
    const plan = readPlan(run);
    const inputs = [];
    const answer = async input => { inputs.push(input); return fixtureAnswer(input); };
    await runBatch(run, answer, { limit: 1, prepareMaterial });
    await runBatch(run, answer, { prepareMaterial });
    assert.deepEqual(inputs.map(i => i.question), rows.map(r => r.question));
    assert.deepEqual(inputs.map(i => i.questionEvidence), strategy === 'B' ? [rows[0].evidence, ' \t '] : [undefined, undefined]);
    for (const input of inputs) {
      assert.equal(!!input.descriptions, strategy === 'B');
      assert.doesNotMatch(JSON.stringify(input), /SELECT value FROM sample|simple|moderate/);
    }
    if (strategy === 'B') {
      assert.equal(plan.prompt.version, 'bird-sqlite-v6-native-evidence-v1');
      assert.doesNotMatch(JSON.stringify(inputs[1]), /green/);
      await writeFile(join(run, 'batch.json'), JSON.stringify({ ...plan, prompt: { ...plan.prompt, version: 'bird-sqlite-v5-native-v1' } }));
      await assert.rejects(runBatch(run, answer), { code: 'runtime_mismatch' });
    }
  }
  assert.deepEqual(readPlan(original), parent);
});

test('B stages once per run, checks its input on reuse and refreshes on resume without changing saved work', async t => {
  const f = await birdFixture(t);
  const { directory, dbRoot, run: original, model, image } = f;
  const run = join(directory, 'batches', 'b');
  await createBatch(f);
  const plan = readPlan(original);
  await createExecution({ run, original, model, image, sourceDigest: planDigest(plan), batchId: basename(original), strategy: 'B' });
  const update = text => csv(dbRoot, 'db0', 'sample', header + '\nvalue,,' + text + ',,');
  await update('first');
  let scans = 0;
  const prepareMaterial = async () => { scans++; return (await inspectDescriptions(dbRoot, plan.snapshot)).material; };
  const seen = [];
  async function answer(input) {
    const { descriptions } = input;
    seen.push(loadDescriptions(descriptions).databases[0].tables[0].records[0].column_description);
    if (seen.length === 1) {
      await chmod(descriptions.file, 0o600);
      await writeFile(descriptions.file, '{}');
    }
    return fixtureAnswer(input);
  }
  await assert.rejects(runBatch(run, answer, { prepareMaterial }), { code: 'material_mismatch' });
  assert.equal(scans, 1);
  await update('second');
  await runBatch(run, answer, { prepareMaterial });
  assert.deepEqual(seen, ['first', 'second']);
  assert.equal(scans, 2);
  assert.deepEqual(readPlan(original), plan);
});
