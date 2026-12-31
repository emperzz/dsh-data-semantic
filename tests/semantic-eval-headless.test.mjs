import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { queryReference } from '../packages/semantic-eval/headless/query-reference.ts';
import { answerContract, prompt, promptVersion } from '../packages/semantic-eval/src/model-gateway.ts';
import { submittedAnswer } from '../packages/semantic-eval/src/telemetry.ts';
import { requestAnswer } from '../packages/semantic-plugin/src/evaluation-answer-rpc.ts';
import { snapshotPublicationTimeoutMs } from '../packages/semantic-eval/src/docker-snapshot.ts';
import { answerTimeoutMs, readSessionExport } from '../packages/semantic-eval/src/container.ts';
import { reportReason } from '../packages/semantic-eval/src/report.ts';

test('answer RPC keeps the full ten minutes after snapshot preparation and closes a stalled request', async t => {
  assert.equal(answerTimeoutMs, 600_000);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let port;
  const host = { postMessage: request => { port = request.port; } };
  const budget = snapshotPublicationTimeoutMs + 600_000 + 100_000;
  const answer = requestAnswer(host, {}, {}, {});
  t.mock.timers.tick(budget - 1);
  port.postMessage({ status: 'completed' });
  assert.deepEqual(await answer, { status: 'completed' });

  const stalled = requestAnswer(host, {}, {}, {});
  t.mock.timers.tick(budget);
  port.postMessage({ status: 'completed' }); // A late answer cannot reopen the request.
  await assert.rejects(stalled, /request closed/);
});

test('only a complete stream of events for this session is archived', async () => {
  const event = { type: 'step/start', seq: 0, data: { turn: 1, step: 1 } };
  const header = { type: 'native_session', sessionId: 'session-1', createdAt: 42 };
  const part = JSON.stringify({ type: 'session_event', event });
  const end = JSON.stringify({ ...header, count: 1 });
  const read = (...lines) => readSessionExport(lines, 'session-1');
  const expected = { id: 'session-1', createdAt: 42, events: [event] };
  assert.deepEqual(await read(part, end), expected);
  assert.equal(await read(part), undefined);
  assert.equal(await read(part, end.slice(0, -3)), undefined);
  assert.equal(await read(part, JSON.stringify({ ...header, count: 2 })), undefined);
  assert.equal(await read(part, part, end), undefined);
  assert.equal(await read(part, end.replace('session-1', 'other')), undefined);
});

test('answer relay failures expose only known safe reasons', () => {
  const label = code => reportReason({ state: 'infrastructure_failure', attempts: [{ end: { status: 'host_error', code } }] }).label;
  assert.match(label('model_request_too_large'), /请求超过缓冲上限/);
  assert.equal(label('model_private_details'), '宿主故障');
});

test('the evaluation CLI exposes offline commands only', () => {
  const cli = command => execFileSync(process.execPath, ['packages/semantic-eval/src/cli.ts', command], { encoding: 'utf8', stdio: 'pipe' });
  assert.deepEqual([...cli('--help').matchAll(/^  (\S+) /gmu)].map(match => match[1]),
    ['prepare', 'databases', 'score', 'show']);
  assert.throws(() => cli('regrade'), { status: 1, stderr: /未知命令 "regrade"/u });
  assert.throws(() => cli('batch-dashboard'), { status: 1, stderr: /未知命令 "batch-dashboard"/u });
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

test('native DSH relay binds the route and accepts only the evaluation prompt, question and tools', async () => {
  const { checkDshModelRequest } = await import('../packages/semantic-eval/src/dsh-model.ts');
  const route = { protocol: 'dsh', provider: 'fixture', name: 'test-model', maxTokens: 12345 };
  const text = (value) => [{ type: 'text', text: value }];
  const valid = {
    provider: route.provider, model: route.name, sessionId: 'session-1',
    messages: [{ role: 'system', content: text(prompt) }, { role: 'user', content: text(question) }],
    tools: tools.map((name) => ({ name, description: name, parameters: { type: 'object' } })),
  };
  assert.equal(promptVersion, 'bird-sqlite-v6');
  assert.match(prompt, /inspect the most likely database first/u);
  assert.match(prompt, /Avoid exploratory full-table scans and aggregates/u);
  assert.match(prompt, /Return only the columns and metrics requested by the question/u);
  assert.match(prompt, /When it succeeds, immediately call submit_answer/u);
  assert.deepEqual(checkDshModelRequest(valid, route, 'session-1', question, true).tools.map(({ name }) => name), tools);
  const { strategyPrompt, answerMessage } = await import('../packages/semantic-eval/src/model-gateway.ts');
  assert.equal(answerContract('bird-sqlite-v6-native-v1'), undefined);
  const b = answerContract(strategyPrompt('B').version);
  assert.equal(b.prompt.startsWith(prompt + '\n'), true);
  assert.deepEqual(b.toolNames, [...tools, 'read'].sort());
  const withDocs = { ...valid, messages: [{ role: 'system', content: text(b.prompt) }, valid.messages[1]],
    tools: [...valid.tools, { name: 'read', description: 'CSV', parameters: {} }] };
  assert.doesNotThrow(() => checkDshModelRequest(withDocs, route, 'session-1', question, true, b));
  assert.throws(() => checkDshModelRequest(withDocs, route, 'session-1', question, true));
  assert.throws(() => checkDshModelRequest({ ...withDocs, tools: valid.tools }, route, 'session-1', question, true, b));
  const c = answerContract(strategyPrompt('C').version);
  assert.equal(answerContract('bird-sqlite-v6-semantic-v1'), undefined);
  assert.equal(answerContract('bird-sqlite-v6-semantic-v2'), undefined);
  assert.equal(answerContract('bird-sqlite-v6-semantic-v3'), undefined);
  assert.equal(answerContract('bird-sqlite-v6-semantic-v4'), undefined);
  assert.equal(answerContract('bird-sqlite-v6-semantic-v5'), undefined);
  assert.equal(answerContract('bird-sqlite-v6-semantic-v6'), undefined);
  assert.ok(c.prompt.startsWith(prompt + '\n'));
  assert.match(c.prompt, /expand=references.*expand=referenced_by.*recursive=true.*view=full/u);
  assert.match(c.prompt, /use applicable published definitions.*grain.*units/iu);
  assert.match(c.prompt, /domain.*exceptions.*asset.*bindings.*field.*codes.*metric.*dependencies/u);
  assert.match(c.prompt, /fact affecting the answer.*bindings or dependencies.*without checking every kind/u);
  assert.match(c.prompt, /filters, deduplication.*question or applicable rules/u);
  assert.match(c.prompt, /rules disagree.*submit_answer.*"abstain":true/u);
  assert.deepEqual(c.toolNames, [...tools, 'get_knowledge', 'list_knowledge', 'search_knowledge', 'match_metric'].sort());
  const withKnowledge = { ...valid, messages: [{ role: 'system', content: text(c.prompt) }, valid.messages[1]],
    tools: c.toolNames.map(name => ({ name, description: name, parameters: {} })) };
  assert.doesNotThrow(() => checkDshModelRequest(withKnowledge, route, 'session-1', question, true, c));
  const domains = '本题领域卡';
  const snapshot = { role: 'user', source: { kind: 'runtime-context', form: 'snapshot',
    sections: [{ name: 'semantic:domains', text: domains }] },
    content: text('<system-reminder>\nThe following information describes your current session:\n\n' + domains + '\n</system-reminder>') };
  const checkCatalog = (...history) => checkDshModelRequest({ ...withKnowledge,
    messages: [...withKnowledge.messages, ...history] }, route, 'session-1', question, true, c, undefined, domains);
  assert.deepEqual(checkCatalog(snapshot).messages, [...withKnowledge.messages, snapshot]);
  assert.throws(() => checkCatalog(), /model_messages/);
  assert.throws(() => checkCatalog(snapshot, snapshot), /model_messages/);
  assert.throws(() => checkCatalog({ ...snapshot, content: text('other catalog') }), /model_messages/);
  assert.throws(() => checkCatalog({ ...snapshot, source: { ...snapshot.source, sections: [] } }), /model_messages/);
  for (const [request, contract] of [[valid, answerContract()], [withDocs, b], [withKnowledge, c]]) {
    assert.throws(() => checkDshModelRequest({ ...request, messages: [...request.messages, snapshot] },
      route, 'session-1', question, false, contract), /model_messages/);
  }
  assert.throws(() => checkDshModelRequest({ ...withKnowledge, tools: [...withKnowledge.tools,
    { name: 'submit_field_proposal', description: 'write', parameters: {} }] }, route, 'session-1', question, false, c));
  const hint = 'Use the label\nfrom column x.';
  const expected = 'Question:\n' + question + '\n\nEvidence:\n' + hint;
  assert.equal(answerMessage(b, question, hint), expected);
  assert.equal(answerMessage(b, question, ' \t\n'), question);
  assert.equal(answerMessage(b, question, ''), question);
  assert.equal(answerMessage(b, question), undefined);
  for (const restricted of [answerContract(), c]) assert.equal(answerMessage(restricted, question, hint), undefined);
  const withHint = { ...withDocs, messages: [withDocs.messages[0], { role: 'user', content: text(expected) }] };
  assert.doesNotThrow(() => checkDshModelRequest(withHint, route, 'session-1', expected, true, b));
  assert.throws(() => checkDshModelRequest(withHint, route, 'session-1', question, true, b));
  assert.throws(() => checkDshModelRequest(withHint, route, 'session-1', expected + 'other', false, b));
  assert.throws(() => checkDshModelRequest({ ...withHint, tools: valid.tools }, route, 'session-1', expected, true, b));
  const doc = { name: 'read', status: 'completed', call_id: 'docs' };
  assert.equal(submittedAnswer([doc, { name: 'submit_answer', status: 'completed', call_id: 's',
    arguments: { query_ref: queryReference('key', 'docs') } }], 'key'), null);
  assert.equal(answerContract('bird-sqlite-v4'), undefined);
  for (const request of [
    { ...valid, provider: 'other' }, { ...valid, sessionId: 'other' }, { ...valid, system: 'another system prompt' },
    { ...valid, messages: [...valid.messages, { role: 'user', content: text('private context') }] },
    { ...valid, tools: [...valid.tools, { name: 'bash' }] },
  ]) assert.throws(() => checkDshModelRequest(request, route, 'session-1', question, true));
  for (const source of [{ kind: 'user' }, { kind: 'repeat-tool-reminder', form: 'notice', summary: 'query_sqlite × 3' },
    { kind: 'compact-checkpoint', compactionId: 'unrelated' }]) {
    const extra = { role: 'user', source, content: text('private context') };
    assert.throws(() => checkDshModelRequest({ ...valid, messages: [...valid.messages, extra] }, route, 'session-1', question, false));
  }
  assert.throws(() => checkDshModelRequest({ ...valid, purpose: 'compaction',
    messages: [...valid.messages, { role: 'user', content: text('unrelated request') }] }, route, 'session-1', question, false));
});
