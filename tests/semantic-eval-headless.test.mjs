import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { SQLiteSources } from 'dsh-semantic-core';
import { queryReference } from '../packages/semantic-eval/headless/query-reference.ts';
import { answerInContainer } from '../packages/semantic-eval/src/container.ts';
import { checkModelRequest, prompt } from '../packages/semantic-eval/src/model-gateway.ts';
import { runSingleQuestion } from '../packages/semantic-eval/src/single.ts';
import { discoverDatabases, regradeRun, showResult } from '../packages/semantic-eval/src/run.ts';
import { streamUsage, submittedAnswer } from '../packages/semantic-eval/src/telemetry.ts';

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

test('checks the wire payload for both provider protocols before forwarding', () => {
  for (const protocol of ['openai', 'anthropic']) {
    const model = 'synthetic';
    const system = protocol === 'anthropic' ? { system: [{ type: 'text', text: prompt }] } : {};
    const messages = protocol === 'anthropic' ? [] : [{ role: 'system', content: prompt }];
    const payload = {
      model, stream: true, ...system, messages: [...messages, { role: 'user', content: question }],
      tools: tools.map((name) => protocol === 'anthropic' ? { name } : { type: 'function', function: { name } }),
    };
    assert.deepEqual(checkModelRequest(payload, protocol, model, question, true), [...tools].sort());
    assert.throws(() => checkModelRequest({ ...payload, tools: [] }, protocol, model, question, true), /tools/u);
    assert.throws(() => checkModelRequest({ ...payload, messages: [...messages, { role: 'user', content: 'private' }] },
      protocol, model, question, true), /messages/u);
  }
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

function streamResponse(delta, reason) {
  const chunk = (delta, finish_reason) => ({ id: 'synthetic-turn', model: 'synthetic', object: 'chat.completion.chunk', created: 1,
    choices: [{ index: 0, delta, finish_reason }] });
  return new Response(`data: ${JSON.stringify(chunk(delta, null))}\n\ndata: ${JSON.stringify(chunk({}, reason))}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } });
}

test('observes cumulative Anthropic token fields across relay chunk boundaries', () => {
  const stream = streamUsage('anthropic');
  const text = 'data: {"type":"message_start","message":{"usage":{"input_tokens":3,"cache_creation_input_tokens":10,"cache_read_input_tokens":20,"output_tokens":1}}}\r\n\r\n' +
    'data: {"type":"message_delta","usage":{"output_tokens":7}}\n\n';
  const bytes = Buffer.from(text);
  for (let offset = 0; offset < bytes.length; offset += 11) stream.push(bytes.subarray(offset, offset + 11));
  assert.deepEqual(stream.finish(), { input: 3, output: 7, cacheCreation: 10, cacheRead: 20 });
});

test('real restricted DSH routes only SQLite tools to a deterministic model and scores the final answer', {
  skip: process.env.BIRD_TEST_CONTAINER !== '1', timeout: 120_000,
}, async (t) => {
  const fixtureOptions = await fixture(t);
  const run = join(fixtureOptions.directory, 'docker');
  const model = { protocol: 'openai', name: 'synthetic', url: new URL('https://model.invalid/chat/completions'), key: 'fixture-key' };
  let observation;
  let queryRef;
  let count = 0;
  const result = await runSingleQuestion({ ...fixtureOptions, run }, (input) => answerInContainer(input, model, async (url, init) => {
    assert.equal(url.href, model.url.href);
    assert.equal(init.headers.authorization, 'Bearer fixture-key');
    const { messages } = JSON.parse(init.body);
    assert.equal(messages[1].content, question);
    assert.doesNotMatch(init.body, /private evidence|other private question|SELECT value FROM sample/u);
    count++;
    const call = (name, args) => streamResponse({ tool_calls: [{ index: 0, id: `call_${count}`, type: 'function',
      function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls');
    if (count === 1) return call('list_sqlite_databases', {});
    const latest = JSON.parse(messages.at(-1).content);
    if (count === 2) {
      assert.equal(latest.databases.length, 11);
      observation = latest.databases.find(({ path }) => path === 'db0/db0.sqlite');
      return call('get_sqlite_schema', { database_id: observation.id });
    }
    if (count === 3) {
      assert.match(JSON.stringify(latest), /sample/u);
      return call('query_sqlite', { database_id: observation.id, sql: 'SELECT DISTINCT value FROM sample' });
    }
    assert.deepEqual(latest.rows, [[0]]);
    assert.match(latest.query_ref, /^[a-f0-9]{64}$/u);
    queryRef = latest.query_ref;
    return call('submit_answer', { query_ref: queryRef });
  }));
  const saved = await readJson(join(run, 'answer.json'));
  assert.equal(result.status, 'scored', JSON.stringify({ status: saved.status, code: saved.code, evidence: saved.evidence }));
  assert.equal(result.result.ex, 1);
  assert.equal(count, 4);
  assert.equal(saved.evidence.access.snapshot_read_only, true);
  assert.equal(saved.evidence.access.loopback_only, true);
  assert.equal(saved.evidence.question_only_verified, true);
  assert.deepEqual(saved.evidence.tool_calls.map(({ name, status }) => [name, status]), tools.map((tool) => [tool, 'completed']));
  assert.deepEqual(saved.evidence.tool_calls.at(-2).arguments, { database_id: observation.id, sql: 'SELECT DISTINCT value FROM sample' });
  assert.deepEqual(saved.evidence.tool_calls.at(-1).arguments, { query_ref: queryRef });
  assert.deepEqual(saved.evidence.sql_validation, { status: 'verified' });
  assert.deepEqual(saved.evidence.usage, { input_tokens: null, output_tokens: null, requests_with_usage: 0 });
  assert.ok(!JSON.stringify(saved).includes(model.key));

  const untestedRun = join(fixtureOptions.directory, 'untested-sql');
  const untested = await runSingleQuestion({ ...fixtureOptions, run: untestedRun }, (input) => answerInContainer(input, model,
    async () => streamResponse({ content: JSON.stringify({ database_id: input.paths[0].id, sql: 'SELECT 1' }) }, 'stop')));
  assert.equal(untested.status, 'invalid_submission');
  assert.equal((await readJson(join(untestedRun, 'answer.json'))).submission, null);

  const invalidRefRun = join(fixtureOptions.directory, 'unknown-ref');
  const invalidRef = await runSingleQuestion({ ...fixtureOptions, run: invalidRefRun }, (input) => answerInContainer(input, model,
    async (_url, init) => {
      const { messages } = JSON.parse(init.body);
      if (messages.length > 2) return streamResponse({ content: '{"abstain":true}' }, 'stop');
      return streamResponse({ tool_calls: [{ index: 0, id: 'bad_ref', type: 'function',
        function: { name: 'submit_answer', arguments: '{"query_ref":"unseen"}' } }] }, 'tool_calls');
    }));
  assert.equal(invalidRef.status, 'invalid_submission');
  assert.equal((await readJson(join(invalidRefRun, 'answer.json'))).evidence.tool_calls[0].status, 'error');

  const duplicateRun = join(fixtureOptions.directory, 'duplicate-submit');
  const duplicate = await runSingleQuestion({ ...fixtureOptions, run: duplicateRun }, (input) => answerInContainer(input, model,
    async () => streamResponse({ tool_calls: [0, 1].map((index) => ({ index, id: `submit_${index}`, type: 'function',
      function: { name: 'submit_answer', arguments: '{"abstain":true}' } })) }, 'tool_calls')));
  assert.equal(duplicate.result?.status, 'abstained');
  const duplicateSaved = await readJson(join(duplicateRun, 'answer.json'));
  assert.equal(duplicateSaved.evidence.tool_calls.filter(({ status }) => status === 'completed').length, 1);

  const noResultRun = join(fixtureOptions.directory, 'no-result');
  const noResult = await runSingleQuestion({ ...fixtureOptions, run: noResultRun }, (input) => answerInContainer(input, model,
    async (_url, init) => {
      const { messages } = JSON.parse(init.body);
      if (messages.length === 2) {
        const query = { database_id: input.paths[0].id, sql: 'SELECT value FROM sample WHERE value = -1' };
        return streamResponse({ tool_calls: [{ index: 0, id: 'check_empty', type: 'function',
          function: { name: 'query_sqlite', arguments: JSON.stringify(query) } }] }, 'tool_calls');
      }
      assert.deepEqual(JSON.parse(messages.at(-1).content).rows, []);
      const latest = JSON.parse(messages.at(-1).content);
      return streamResponse({ tool_calls: [{ index: 0, id: 'submit_empty', type: 'function',
        function: { name: 'submit_answer', arguments: JSON.stringify({ query_ref: latest.query_ref }) } }] }, 'tool_calls');
    }));
  assert.equal(noResult.result.status, 'result_mismatch');
  assert.equal((await readJson(join(noResultRun, 'answer.json'))).evidence.sql_validation.status, 'verified');

  const failedRun = join(fixtureOptions.directory, 'provider-failure');
  const failed = await runSingleQuestion({ ...fixtureOptions, run: failedRun }, (input) => answerInContainer(input, model,
    async () => new Response('private provider diagnostic', { status: 429 })));
  assert.equal(failed.status, 'model_error');
  const failure = await readJson(join(failedRun, 'answer.json'));
  assert.equal(failure.code, 'model_http_429');
  assert.ok(!JSON.stringify(failure).includes('private provider diagnostic'));
  await assert.rejects(readFile(join(failedRun, 'score', 'results.json')), { code: 'ENOENT' });

  const anthropicRun = join(fixtureOptions.directory, 'anthropic');
  const anthropic = await runSingleQuestion({ ...fixtureOptions, run: anthropicRun }, (input) => answerInContainer(input,
    { ...model, protocol: 'anthropic', url: new URL('https://model.invalid/v1/messages') }, async (_url, init) => {
      assert.equal(init.headers['x-api-key'], model.key);
      const events = [
        { type: 'message_start', message: { id: 'synthetic', type: 'message', role: 'assistant', model: 'synthetic', content: [],
          stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_abstain', name: 'submit_answer', input: {} } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"abstain":true}' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ];
      return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
        { headers: { 'content-type': 'text/event-stream' } });
    }));
  assert.equal(anthropic.status, 'scored', JSON.stringify(await readJson(join(anthropicRun, 'answer.json'))));
  assert.equal(anthropic.result.status, 'abstained');
  assert.deepEqual((await readJson(join(anthropicRun, 'answer.json'))).evidence.usage,
    { input_tokens: 1, output_tokens: 1, requests_with_usage: 1 });
});
