import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sqliteDiscoveryId } from 'dsh-semantic-core';
import { DshEvaluationModels } from '../packages/semantic-plugin/src/evaluation-dsh-models.ts';
import { birdFixture } from './support/evaluation-fixture.mjs';

async function fixture(t, dispatch) {
  const { model, dbRoot } = await birdFixture(t);
  const databaseId = sqliteDiscoveryId({ kind: 'directory', path: dbRoot }, 'db0/db0.sqlite');
  const input = { question: 'What is the label?', evidence: 'Use title', dbRoot, database: 'db0', databaseId,
    sql: "SELECT 'title' AS label, value FROM sample", referenceSql: 'SELECT "title" AS label FROM sample',
    ex: 1, birdEx: 0, status: 'correct', largeResults: false };
  const runtime = {
    listConfigurableProviders: () => [],
    async prepareCall(config) {
      return { config, async *stream(request) {
        const [name, args] = dispatch(request);
        yield { type: 'reasoning-delta', index: 0, text: 'PRIVATE-REASONING' };
        yield { type: 'tool-call-delta', index: 1, id: 'call-' + request.messages.length, name, argumentsDelta: JSON.stringify(args) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } };
    },
  };
  const models = new DshEvaluationModels(() => runtime, () => undefined);
  return (changes = {}) => models.review({ ...input, ...changes }, model, new AbortController().signal);
}

test('fresh DSH reviews see both SQL previews, full EX comparison and only this database', async t => {
  const sessions = new Set();
  const review = await fixture(t, ({ messages, sessionId, tools }) => {
    assert.deepEqual(tools.map(tool => tool.name), ['query_sqlite', 'submit_review']);
    assert.doesNotMatch(JSON.stringify(messages.map(message => message.content)), /db1|eval-web-/u);
    if (!sessions.has(sessionId)) {
      sessions.add(sessionId);
      assert.deepEqual(messages.map(message => message.role), ['system', 'user']);
      const task = JSON.parse(messages[1].content[0].text);
      assert.deepEqual([task.evidence, task.EX0, task.EX1], ['Use title', 0, 1]);
      assert.deepEqual(task.reference.preview.rows, [['title']]);
      assert.deepEqual(task.prediction.preview.rows, [['title', 0]]);
      assert.deepEqual(task.fullComparison, { EX0: false, EX1: true });
      return ['query_sqlite', { sql: 'SELECT count(*) FROM sample WHERE value=0' }];
    }
    assert.deepEqual(JSON.parse(messages.at(-1).content[0].text).rows, [[1]]);
    return ['submit_review', { verdict: 'correct', reason: '唯一的记录包含所求标签，额外列不影响识别。' }];
  });
  for (let i = 0; i < 2; i++) {
    const { verdict, reason, trace } = await review();
    assert.equal(verdict, 'correct');
    assert.match(reason, /唯一/u);
    assert.deepEqual(trace.map(line => line.role), ['system', 'user', 'assistant', 'tool', 'assistant']);
    assert.match(trace[2].text, /count\(\*\)/u);
    assert.doesNotMatch(JSON.stringify(trace), /PRIVATE-REASONING/u);
  }
  assert.equal(sessions.size, 2);
});

test('a bounded preview cannot hide differences from the full comparison or replace independent checks', async t => {
  const sql = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<';
  const review = await fixture(t, ({ messages }) => {
    const { reference, prediction, fullComparison } = JSON.parse(messages[1].content[0].text);
    assert.equal(reference.preview.truncated, true);
    assert.deepEqual(prediction.preview, reference.preview);
    assert.deepEqual(fullComparison, { EX0: false, EX1: false });
    if (messages.length === 2) return ['query_sqlite', { sql: prediction.sql }];
    return ['submit_review', { verdict: 'reference_error', reason: '未经查证。' }];
  });
  await assert.rejects(review({ referenceSql: sql + '21) SELECT i FROM n', sql: sql + '22) SELECT i FROM n' }), /独立查询/u);
});

test('a broken reference SQL is visible and the judge can verify the submitted answer independently', async t => {
  const review = await fixture(t, ({ messages }) => {
    const { reference, prediction } = JSON.parse(messages[1].content[0].text);
    assert.match(reference.error, /missing_column/u);
    assert.deepEqual(prediction.preview.rows, [[0]]);
    if (messages.length === 2) return ['query_sqlite', { sql: 'SELECT wrong_name FROM sample' }];
    if (messages.at(-1).isError) {
      assert.match(messages.at(-1).content[0].text, /wrong_name/u);
      return ['query_sqlite', { sql: 'SELECT value, count(*) FROM sample WHERE "2015" = \'2015\' GROUP BY value' }];
    }
    assert.deepEqual(JSON.parse(messages.at(-1).content[0].text).rows, [[0, 1]]);
    return ['submit_review', { verdict: 'reference_error', reason: '参考列不存在，查得唯一取值为 0，与提交一致。' }];
  });
  const result = await review({ question: 'List sample values.', evidence: '', referenceSql: 'SELECT missing_column FROM sample',
    sql: 'SELECT value FROM sample', status: 'reference_sql_error', birdEx: null, ex: null });
  assert.equal(result.verdict, 'reference_error');
});

test('once the query budget is spent the judge can still submit from verified data', async t => {
  const review = await fixture(t, ({ tools }) => {
    if (tools.some(tool => tool.name === 'query_sqlite')) return ['query_sqlite', { sql: 'SELECT count(*) FROM sample' }];
    return ['submit_review', { verdict: 'correct', reason: '已核对样本。' }];
  });
  assert.equal((await review()).verdict, 'correct');
});

test('database swaps, writes and malformed verdicts cannot produce a review', async t => {
  let call;
  const review = await fixture(t, ({ messages }) => {
    if (messages.length === 2) return call;
    assert.equal(messages.at(-1).isError, true);
    assert.match(messages.at(-1).content[0].text, /只读/u);
    return ['submit_review', { verdict: 'incorrect', reason: '查询失败。' }];
  });
  await assert.rejects(review({ database: 'db1' }), /目标库/u);
  call = ['query_sqlite', { sql: 'SELECT 1', database_id: 'db1' }];
  await assert.rejects(review(), /查询无效/u);
  call = ['query_sqlite', { sql: 'DROP TABLE sample' }];
  await assert.rejects(review(), /均失败/u);
  call = ['submit_review', { verdict: 'correct', reason: 'yes' }];
  await assert.rejects(review(), /中文理由/u);
});
