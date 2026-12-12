import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { queryReference } from '../packages/semantic-eval/headless/query-reference.ts';
import { answerContract, prompt, promptVersion } from '../packages/semantic-eval/src/model-gateway.ts';
import { submittedAnswer } from '../packages/semantic-eval/src/telemetry.ts';

test('the BIRD CLI exposes offline commands only', () => {
  const help = execFileSync(process.execPath, ['packages/semantic-eval/src/cli.ts', '--help'], { encoding: 'utf8' });
  assert.match(help, /\n  batch-dashboard /u);
  assert.match(help, /\n  regrade /u);
  assert.doesNotMatch(help, /\n  (?:answer|batch-create|batch-run) /u);
});

const question = 'What values are in the sample table?';
const tools = ['list_sqlite_databases', 'get_sqlite_schema', 'query_sqlite', 'submit_answer'];

function queryCall(database_id, sql) {
  return { name: 'query_sqlite', call_id: 'query-1', status: 'completed', arguments: { database_id, sql } };
}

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
  const b = answerContract('bird-sqlite-v5-native-v1');
  assert.equal(b.prompt.startsWith(prompt + '\n'), true);
  assert.deepEqual(b.toolNames, [...tools, 'read_database_description'].sort());
  const withDocs = { ...valid, messages: [{ role: 'system', content: text(b.prompt) }, valid.messages[1]],
    tools: [...valid.tools, { name: 'read_database_description', description: 'CSV', parameters: {} }] };
  assert.doesNotThrow(() => checkDshModelRequest(withDocs, route, 'session-1', question, true, b));
  assert.throws(() => checkDshModelRequest(withDocs, route, 'session-1', question, true));
  assert.throws(() => checkDshModelRequest({ ...withDocs, tools: valid.tools }, route, 'session-1', question, true, b));
  const doc = { name: 'read_database_description', status: 'completed', call_id: 'docs' };
  assert.equal(submittedAnswer([doc, { name: 'submit_answer', status: 'completed', call_id: 's',
    arguments: { query_ref: queryReference('key', 'docs') } }], 'key'), null);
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
