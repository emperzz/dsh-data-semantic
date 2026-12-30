import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SQLiteSources } from 'dsh-semantic-core';
import { createEvaluationHome } from '../scripts/evaluation.mjs';
import { readDataset, kaggleDatabases } from '../packages/semantic-eval/src/dataset.ts';
import { inspectRoundSource, verifyBatchSource } from '../packages/semantic-eval/src/batch.ts';
import { kaggleDocumentation } from '../packages/semantic-eval/src/descriptions.ts';
import { documentFilter } from '../packages/semantic-eval/src/document-filter.ts';
import { managedDataset } from '../packages/semantic-plugin/src/evaluation-datasets.ts';
import { evaluationSourceScope } from '../packages/semantic-plugin/src/evaluation-access.ts';
import { documentsAuthorized } from '../packages/semantic-plugin/src/maintenance-documents.ts';
import { sqliteRequest, sqliteTools } from '../packages/semantic-plugin/src/sqlite-host.ts';
import { installKaggle } from './support/kaggle-fixture.mjs';

async function kaggleFixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'semantic-kaggle-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const home = createEvaluationHome(join(root, 'kaggledbqa'));
  return { home, ...await installKaggle(home) };
}

test('KaggleDBQA binds all unsuffixed questions and checks both partition files without rewriting the installation', async t => {
  const f = await kaggleFixture(t);
  const marker = join(f.directory, '.ready.json');
  const before = await readFile(marker);
  assert.equal(JSON.parse(before).questions, 185);
  assert.equal(managedDataset(f.home).questions, 272);
  const { source, questionIds } = await inspectRoundSource(f);
  const { prompts, questions } = readDataset(f.dataset);
  assert.deepEqual(questionIds, Array.from({ length: 272 }, (_, i) => i));
  assert.deepEqual(prompts[0], { question: 'Read sample 0-0' });
  assert.equal(questions[0].SQL, 'SELECT value FROM sample');
  assert.equal(questions.filter(q => q.origin.split === 'fewshot').length, 87);
  assert.deepEqual(questions[0].origin, { file: 'examples/TheHistoryofBaseball.json', record: 1, split: 'test' });
  assert.deepEqual(await readFile(marker), before);
  const split = join(f.dataset, 'TheHistoryofBaseball_fewshot.json');
  const rows = JSON.parse(await readFile(split));
  await writeFile(split, JSON.stringify(rows.reverse()));
  assert.throws(() => verifyBatchSource(f, source), /预检/u);
  assert.deepEqual(readDataset(f.dataset).questions, questions);
  rows[0] = rows[1];
  await writeFile(split, JSON.stringify(rows));
  assert.throws(() => readDataset(f.dataset), /重复/u);
  assert.equal(managedDataset(f.home), undefined);
});

test('KaggleDBQA filters descriptions by physical table and never lends a state dictionary to unrelated fields', async t => {
  const { directory, dbRoot } = await kaggleFixture(t);
  const file = join(directory, 'KaggleDBQA_tables.json');
  const data = JSON.parse(await readFile(file));
  const pesticide = data.find(row => row.db_id === 'Pesticide');
  const states = { CA: 'California' };
  Object.assign(pesticide, {
    table_names_original: ['sampledata15', 'resultsdata15'],
    column_names_original: [[-1, '*'], [0, 'state'], [0, 'commod'], [1, 'commod'], [1, 'testclass']],
    column_descriptions: ['wildcard', 'Origin state', 'Sample commodity', 'Result commodity', 'Test class'],
    value_enums: { state: states, commod: states, testclass: states },
  });
  await writeFile(file, JSON.stringify(data));
  const diagnostics = [];
  const { tables } = kaggleDocumentation(dbRoot).bind('Pesticide', [
    { name: 'resultsdata15', columns: ['commod', 'testclass'], records: [] },
    { name: 'sampledata15', columns: ['state', 'commod'], records: [] },
  ], diagnostics);
  assert.deepEqual(tables.map(t => t.records.map(r => r.column_description)), [
    ['Result commodity', 'Test class'], ['Origin state', 'Sample commodity'],
  ]);
  assert.deepEqual(tables.flatMap(t => t.records.map(r => r.value_description)), ['', '', JSON.stringify(states), '']);
  assert.equal(diagnostics.length, 3);
  assert.doesNotMatch(JSON.stringify(tables), /wildcard|EXCLUDED_ALIAS/u);
});

test('KaggleDBQA still filters question text, hints and gold SQL from descriptions', async t => {
  const { dbRoot } = await kaggleFixture(t);
  const { clean } = documentFilter(dbRoot, 'kaggledbqa');
  assert.equal(clean('Total scores\ncommonsense evidence: Rate = x/y'), 'Total scores');
  for (const value of ['Read sample 0-1', 'SELECT value FROM sample', 'Q: which school? A: first', '参考答案：first'])
    assert.equal(clean(value), '');
  const codes = 'Full Time Result (H: Home Win, D: Draw, A: Away Win)';
  assert.equal(clean(codes), codes);
});

test('KaggleDBQA maintenance obtains only the granted schema and filtered documentation and loses access on replacement', async t => {
  const { home, dbRoot } = await kaggleFixture(t);
  const sqlite = new SQLiteSources(join(home, 'semantic-sqlite-source.json'), undefined, evaluationSourceScope(home));
  const tools = sqliteTools(sqlite, { workbench: true });
  const schema = tools.find(tool => tool.name === 'get_sqlite_schema');
  const exec = { signal: new AbortController().signal, agent: { session: { id: 'maintenance' } } };
  const read = id => schema.execute({ database_id: id, table: 'sample' }, exec);
  const discover = async () => (await tools.find(tool => tool.name === 'list_sqlite_databases').execute({}, exec)).databases;
  assert.deepEqual((await sqlite.list()).databases, []);
  const configure = async candidate => assert.equal((await sqliteRequest(new Request('http://localhost/', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operation: 'configure', candidate, percent: 70 })
  }), sqlite, home)).status, 200);
  const index = () => readFile(join(home, 'deepseek-harness/default-workspace/database-documents/index.md'), 'utf8');
  await configure('*');
  const all = await discover();
  assert.equal(all.length, 8);
  const id = all.find(db => db.path.startsWith('Pesticide/')).id;
  assert.equal((await read(id)).documentation, undefined);
  assert.match(await index(), /Overview Pesticide/u);
  await configure('GeoNuclearData');
  await assert.rejects(read(id));
  const [only] = await discover();
  const data = await read(only.id);
  assert.equal(data.documentation, undefined);
  assert.equal(documentsAuthorized(home), true);
  assert.match(await index(), /Overview GeoNuclearData/u);
  assert.doesNotMatch(await index(), /Pesticide|Read sample|SELECT|EXCLUDED_ALIAS|fewshot|query_toks/u);
  const docs = join(home, 'deepseek-harness/default-workspace/database-documents');
  const [, table] = (await index()).match(/sample — (\S+\.md)/u);
  assert.match(await readFile(join(docs, table), 'utf8'), /## value\n\nSample value\n\nSource: KaggleDBQA_tables\.json#GeoNuclearData/u);
  const held = join(home, 'tmp', 'saved-documents');
  await rename(docs, held);
  await symlink(held, docs, 'junction');
  assert.equal(documentsAuthorized(home), false);
  await unlink(docs);
  await rename(held, docs);
  assert.equal(documentsAuthorized(home), true);
  assert.doesNotMatch(JSON.stringify(data), /Pesticide|Read sample|SELECT|EXCLUDED_ALIAS|fewshot|query_toks/u);
  await rename(join(dbRoot, kaggleDatabases[0]), join(dbRoot, 'foreign'));
  await assert.rejects(read(only.id));
  assert.equal(documentsAuthorized(home), false);
});
