import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { SQLiteSources } from 'dsh-semantic-core';
import { queryReference } from '../packages/semantic-eval/headless/query-reference.ts';
import { answerContract, prompt, promptVersion } from '../packages/semantic-eval/src/model-gateway.ts';
import { runSingleQuestion } from '../packages/semantic-eval/src/single.ts';
import { discoverDatabases, regradeRun, showResult } from '../packages/semantic-eval/src/run.ts';
import { submittedAnswer } from '../packages/semantic-eval/src/telemetry.ts';

test('the BIRD CLI exposes offline commands only', () => {
  const help = execFileSync(process.execPath, ['packages/semantic-eval/src/cli.ts', '--help'], { encoding: 'utf8' });
  assert.match(help, /\n  batch-dashboard /u);
  assert.match(help, /\n  regrade /u);
  assert.doesNotMatch(help, /\n  (?:answer|batch-create|batch-run) /u);
});

const question = 'What values are in the sample table?';
const tools = ['list_sqlite_databases', 'get_sqlite_schema', 'query_sqlite', 'submit_answer'];
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));

function queryCall(database_id, sql, status = 'completed') {
  return { name: 'query_sqlite', call_id: 'query-1', status, arguments: { database_id, sql } };
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'bird-single-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbRoot = join(directory, 'source');
  for (let index = 0; index < 11; index++) {
    const id = `db${index}`;
    await mkdir(join(dbRoot, id), { recursive: true });
    const db = new DatabaseSync(join(dbRoot, id, `${id}.sqlite`));
    db.exec(`CREATE TABLE sample(value); INSERT INTO sample VALUES (${index})`);
    db.close();
    await writeFile(join(dbRoot, id, 'secret.csv'), 'private column notes');
  }
  const dataset = join(directory, 'dev.json');
  const row = { db_id: 'db0', SQL: 'SELECT value FROM sample', evidence: 'private evidence', difficulty: 'simple' };
  await writeFile(dataset, JSON.stringify([
    { ...row, question_id: 1, question: 'other private question' },
    { ...row, question_id: 37, question },
  ]));
  return { directory, dataset, dbRoot, questionId: '37' };
}

test('single-question scoring persists the final submission and translates discovery IDs', async (t) => {
  const fixtureOptions = await fixture(t);
  const run = join(fixtureOptions.directory, 'first');
  const original = await discoverDatabases(fixtureOptions.dbRoot);
  const result = await runSingleQuestion({ ...fixtureOptions, run }, async (input) => {
    assert.equal(input.question, question);
    assert.equal(input.paths.length, 11);
    await assert.rejects(readFile(join(input.snapshot, 'db0', 'secret.csv')), { code: 'ENOENT' });
    const discovery = await discoverDatabases(input.snapshot);
    assert.notEqual(discovery.databases[0].database_id, original.databases[0].database_id);
    const answer = input.paths.find(({ path }) => path === 'db0/db0.sqlite');
    const sql = 'SELECT value FROM sample';
    return { status: 'completed', text: '', submission: { database_id: answer.id, sql },
      evidence: { tool_calls: [queryCall(answer.id, sql)] } };
  });
  assert.equal(result.status, 'scored');
  const answer = await readJson(join(run, 'answer.json'));
  assert.equal(answer.question_id, 37);
  assert.notEqual(answer.submission.database_id, answer.scoring_submission.database_id);
  assert.deepEqual(answer.evidence.sql_validation, { status: 'verified' });
  assert.deepEqual(await readJson(join(run, 'score', 'predictions.json')), { 37: answer.scoring_submission });
  assert.equal(showResult(join(run, 'score'), '37').ex, 1);
  assert.throws(() => showResult(join(run, 'score'), '1'), /没有 question_id/u);
  await regradeRun(join(run, 'score'), join(fixtureOptions.directory, 'regrade'));
  assert.equal(showResult(join(fixtureOptions.directory, 'regrade'), '37').ex, 1);
});

test('distinguishes invalid final text, answerer failure, abstention and an unknown database', async (t) => {
  const fixtureOptions = await fixture(t);
  for (const [name, outcome, status, grade] of [
    ['invalid', { status: 'completed', text: 'I found no answer' }, 'invalid_submission', 'invalid_submission'],
    ['json-without-tool', { status: 'completed', text: '{"abstain":true}' }, 'invalid_submission', 'invalid_submission'],
    ['model', { status: 'model_error', code: 'http_429' }, 'model_error', undefined],
    ['host', { status: 'host_error', code: 'isolation' }, 'host_error', undefined],
    ['abstain', { status: 'completed', text: '', submission: { abstain: true } }, 'scored', 'abstained'],
    ['unknown', { status: 'completed', text: '', submission: { database_id: 'unknown', sql: 'SELECT 1' } }, 'invalid_submission', 'invalid_submission'],
  ]) {
    const run = join(fixtureOptions.directory, name);
    const result = await runSingleQuestion({ ...fixtureOptions, run }, async () => ({ ...outcome, evidence: {} }));
    assert.equal(result.status, status);
    assert.equal((await readJson(join(run, 'answer.json'))).status, status);
    if (grade) assert.equal(showResult(join(run, 'score'), '37').status, grade);
    else await assert.rejects(readFile(join(run, 'score', 'results.json')), { code: 'ENOENT' });
  }
});

test('the final SQL and database must match one successful query in the session', async (t) => {
  const options = await fixture(t);
  const sql = 'SELECT value FROM sample';
  for (const name of ['untested', 'rewritten', 'different-database', 'failed-trial', 'duplicate-call-id']) {
    await t.test(name, async () => {
      const run = join(options.directory, name);
      const result = await runSingleQuestion({ ...options, run }, async ({ paths: [first, second] }) => {
        const successful = queryCall(first.id, sql);
        const traces = {
          untested: [],
          rewritten: [queryCall(first.id, 'SELECT 1')],
          'different-database': [queryCall(second.id, sql)],
          'failed-trial': [queryCall(first.id, sql, 'error')],
          'duplicate-call-id': [successful, queryCall(first.id, 'SELECT 1')],
        };
        return { status: 'completed', text: JSON.stringify({ database_id: first.id, sql }), submission: { database_id: first.id, sql },
          evidence: { tool_calls: traces[name] } };
      });
      assert.equal(result.status, 'invalid_submission');
      const saved = await readJson(join(run, 'answer.json'));
      assert.equal(saved.evidence.sql_validation.status, 'not_executed');
      assert.equal(saved.submission, null);
      assert.equal(saved.scoring_submission, null);
      assert.deepEqual(await readJson(join(run, 'score', 'predictions.json')), { 37: null });
      assert.equal(JSON.parse(saved.text).sql, sql);
    });
  }
});

test('a successful preview cannot publish SQL that fails later in execution', async (t) => {
  const options = await fixture(t);
  const run = join(options.directory, 'preview');
  const sql = `WITH RECURSIVE numbers(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 105)
    SELECT abs(CASE WHEN n = 105 THEN -9223372036854775808 ELSE n END) FROM numbers`;
  const result = await runSingleQuestion({ ...options, run }, async ({ paths: [first], snapshot }) => {
    const sources = new SQLiteSources(join(options.directory, 'preview-source.json'));
    const source = sources.configure({ kind: 'directory', path: snapshot });
    const { databases } = await sources.list();
    assert.equal(source.path, snapshot);
    const { rows, truncated } = await sources.query(databases.find(({ path }) => path === first.path).id, sql);
    assert.equal(rows.length, 100);
    assert.equal(truncated, true);
    return { status: 'completed', text: '', submission: { database_id: first.id, sql },
      evidence: { tool_calls: [queryCall(first.id, sql)] } };
  });
  assert.equal(result.status, 'invalid_submission');
  const saved = await readJson(join(run, 'answer.json'));
  assert.equal(saved.evidence.sql_validation.status, 'sql_error');
  assert.match(saved.evidence.sql_validation.message, /integer overflow/u);
  assert.equal(saved.scoring_submission, null);
});

test('a successfully executed empty result can still be submitted as SQL', async (t) => {
  const options = await fixture(t);
  const run = join(options.directory, 'empty');
  const sql = 'SELECT value FROM sample WHERE value = -1';
  const result = await runSingleQuestion({ ...options, run }, async ({ paths: [first] }) => ({
    status: 'completed', text: '', submission: { database_id: first.id, sql }, evidence: { tool_calls: [queryCall(first.id, sql)] },
  }));
  assert.equal(result.status, 'scored');
  assert.equal((await readJson(join(run, 'answer.json'))).evidence.sql_validation.status, 'verified');
  assert.equal(result.result.status, 'result_mismatch');
});

test('retains the submitted answer when the scorer cannot create its output directory', async (t) => {
  const fixtureOptions = await fixture(t);
  const run = join(fixtureOptions.directory, 'interrupted-score');
  const result = await runSingleQuestion({ ...fixtureOptions, run }, async () => {
    await mkdir(join(run, 'score'));
    return { status: 'completed', text: '', submission: { abstain: true }, evidence: {} };
  });
  assert.equal(result.status, 'host_error');
  assert.equal((await readJson(join(run, 'scoring-error.json'))).stage, 'score');
  assert.deepEqual((await readJson(join(run, 'answer.json'))).submission, { abstain: true });
});

test('only a completed submit can choose an earlier successful query in the same trace', () => {
  const query = queryCall('discovered-id', 'SELECT 1');
  const key = 'test-session';
  const submit = { name: 'submit_answer', call_id: 'submit-1', status: 'completed', arguments: { query_ref: queryReference(key, 'query-1') } };
  assert.deepEqual(submittedAnswer([query, submit], key), { database_id: 'discovered-id', sql: 'SELECT 1' });
  assert.equal(submittedAnswer([query, submit], 'other-session'), null);
  assert.equal(submittedAnswer([query, { ...submit, arguments: { query_ref: 'query-1' } }], key), null);
  for (const calls of [[query], [submit], [submit, query], [query, query, submit], [query, submit, submit],
    [{ ...query, status: 'error' }, submit], [query, { ...submit, status: 'error' }]]) {
    assert.equal(submittedAnswer(calls, key), null);
  }
});

test('native DSH relay binds the route and accepts only the BIRD prompt, question and tools', async () => {
  const { checkDshModelRequest } = await import('../packages/semantic-eval/src/dsh-model.ts');
  const route = { protocol: 'dsh', provider: 'fixture', name: 'test-model', maxTokens: 12345 };
  const text = (value) => [{ type: 'text', text: value }];
  const valid = {
    provider: route.provider, model: route.name, sessionId: 'session-1',
    messages: [{ role: 'system', content: text(prompt) }, { role: 'user', content: text(question) }],
    tools: tools.map((name) => ({ name, description: name, parameters: { type: 'object' } })),
  };
  assert.equal(promptVersion, 'bird-sqlite-v5');
  assert.match(prompt, /inspect the most likely database first/u);
  assert.match(prompt, /Avoid exploratory full-table scans and aggregates/u);
  assert.match(prompt, /Return only the columns and metrics requested by the question/u);
  assert.match(prompt, /When it succeeds, immediately call submit_answer/u);
  assert.deepEqual(checkDshModelRequest(valid, route, 'session-1', question, true).tools.map(({ name }) => name), tools);
  const v4 = answerContract('bird-sqlite-v4');
  assert.equal(createHash('sha256').update(v4.prompt).digest('hex'),
    'c0c340f9ca5678762eda1f6d57eb330d2f0e982205f5aa3acf2c6afc7006345b', 'Saved v4 batches bind the exact system prompt');
  const v4Request = { ...valid, messages: [{ role: 'system', content: text(v4.prompt) }, valid.messages[1]] };
  assert.doesNotThrow(() => checkDshModelRequest(v4Request, route, 'session-1', question, true, v4));
  for (const request of [
    v4Request, { ...valid, provider: 'other' }, { ...valid, sessionId: 'other' }, { ...valid, system: 'another system prompt' },
    { ...valid, messages: [...valid.messages, { role: 'user', content: text('private context') }] },
    { ...valid, tools: [...valid.tools, { name: 'bash' }] },
  ]) assert.throws(() => checkDshModelRequest(request, route, 'session-1', question, true));
});
