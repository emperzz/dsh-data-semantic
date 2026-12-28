import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { matchesReview, reviewSession } from '../packages/semantic-plugin/src/evaluation-review-session.ts';
import { publishFixture } from './support/evaluation-fixture.mjs';
import { executionApi, fixture, frozen, nativePreview, runStrategy, settled } from './support/evaluation-job-fixture.mjs';

test('reviews correct and incorrect EX with a separate model, resumes after pause and preserves history', async t => {
  const f = await fixture(t, true);
  const batchId = (await frozen(f)).id;
  const executionId = await runStrategy(f.jobs, batchId);
  const calls = [];
  const arrived = Promise.withResolvers(), release = Promise.withResolvers();
  f.dshModels.options = async () => [{ id: 'judge', label: 'Reviewer', descriptor: { ...f.model, name: 'reviewer' } }];
  f.dshModels.review = async (input, model) => {
    assert.equal(model.name, 'reviewer');
    calls.push(input);
    arrived.resolve();
    await release.promise;
    return { verdict: input.ex ? 'incorrect' : 'reference_error', reason: '测试查证', trace: [{ role: 'tool', text: '查证记录' }] };
  };
  const api = executionApi(f);
  const command = { action: 'review', onlyMissing: true, requestId: randomUUID(), modelId: 'judge', targets: [{ batchId, executionId, questionIds: [37, 1] }] };
  const { groupId } = await api.post(command);
  const [{jobId}] = (await api.get({ view: 'reviews' })).jobs;
  await arrived.promise;
  try {
    assert.deepEqual(await api.post(command), { groupId });
    await api.post({ action: 'pause-review', groupId });
  } finally { release.resolve(); }
  assert.equal((await settled(f.jobs, jobId)).state, 'paused');
  const jobs = await f.restart();
  const reader = executionApi(f, jobs);
  assert.equal((await reader.get({ view: 'reviews' })).jobs[0].completed, 1);
  await reader.post({ action: 'resume-review', groupId });
  assert.equal((await settled(jobs, jobId)).state, 'completed');
  assert.equal(calls.length, 2);
  const scope = { batchId, executionId };
  const { rows } = await reader.get({ view: 'report', ...scope });
  for (const row of rows) {
    const questionId = row.questionId;
    const input = calls.find(i => i.question.endsWith(String(questionId)));
    assert.equal(input.ex, row.ex);
    assert.equal(input.birdEx, row.birdEx);
    assert.ok(input.referenceSql && input.sql && input.databaseId);
    assert.equal(row.reviews[0].verdict, row.ex ? 'incorrect' : 'reference_error');
    const detail = await reader.get({ view: 'review', jobId, questionId });
    assert.equal(detail.reason, '测试查证');
    assert.equal(detail.hasReplay, true);
    assert.equal(detail.trace, undefined);
    assert.deepEqual((await reader.get({ view: 'question', ...scope, questionId })).question.reviews, row.reviews);
  }
  // One bad review must not starve later questions. Only the failed question is retried.
  const review = f.dshModels.review;
  let fail = true;
  f.dshModels.review = (...args) => {
    if (fail) {
      fail = false;
      throw new Error('invalid tool result');
    }
    return review(...args);
  };
  assert.equal((await reader.post({ ...command, requestId: randomUUID() }, 409)).code, 'review_stale');
  assert.deepEqual(await reader.post(command), { groupId });
  const retry = await reader.post({ ...command, onlyMissing: undefined, requestId: randomUUID() });
  const latest = (await reader.get({ view: 'reviews' })).jobs[0];
  assert.equal((await settled(jobs, latest.jobId)).state, 'failed');
  assert.equal((await reader.get({ view: 'reviews' })).jobs[0].completed, 1);
  await reader.post({ action: 'resume-review', groupId: retry.groupId });
  assert.equal((await settled(jobs, latest.jobId)).state, 'completed');
  assert.equal(calls.length, 4);
  const {entries} = await reader.get({ view: 'overview', batchId });
  assert.deepEqual(entries[0].report.rows.find(r => r.questionId === 37).reviews.map(r => r.jobId), [latest.jobId, jobId]);
  const path = join(jobs.batchPath(executionId), 'questions', '37', 'review-' + jobId + '.json');
  await writeFile(path, JSON.stringify({ verdict: 'correct', reason: '被替换的记录', trace: [] }));
  const rejected = await reader.post({ action: 'review-session', requestId: undefined, jobId, questionId: 37 }, 422);
  assert.equal(rejected.code, 'batch_unavailable');
});

test('parallel reviews use the saved limit and retry one failed job without starting a paused sibling', { timeout: 90_000 }, async t => {
  const f = await fixture(t, true);
  const data = JSON.parse(await readFile(f.dataset, 'utf8'));
  await writeFile(f.dataset, JSON.stringify([...data, { ...data[1], question_id: 2, question: 'Question 2' }]));
  await publishFixture(f.dbRoot);
  const questionIds = [37, 1, 2];
  const batchId = (await frozen(f, questionIds)).id;
  const a = await runStrategy(f.jobs, batchId);
  const b = await runStrategy(f.jobs, batchId, await nativePreview(f, batchId));
  const calls = [];
  const first = Promise.withResolvers(), release = Promise.withResolvers();
  let active = 0, peak = 0;
  f.config.webSettings = { concurrency: 2 };
  await f.save();
  f.dshModels.options = async () => [{ id: 'judge', label: 'Reviewer', descriptor: f.model }];
  f.dshModels.review = async ({ question }) => {
    const index = calls.push(question);
    peak = Math.max(peak, ++active);
    if (index <= 3) await (index === 1 ? first : release).promise;
    else await new Promise(resolve => setTimeout(resolve, 50));
    active--;
    if (index === 1 || index === 3) throw new Error('failed check');
    return { verdict: 'correct', reason: '查证成功', trace: [] };
  };
  const api = executionApi(f);
  const { groupId } = await api.post({ action: 'review', modelId: 'judge',
    targets: [a, b].map(executionId => ({ batchId, executionId, questionIds })) });
  const status = async () => (await api.get({ view: 'reviews' })).jobs.find(j => j.executionId === a);
  const { jobId } = await status();
  try {
    await t.waitFor(() => assert.equal(calls.length, 2), { timeout: 15_000 });
    assert.deepEqual((await status()).activeQuestionIds, [37, 1]);
    first.resolve();
    await t.waitFor(async () => assert.deepEqual((await status()).activeQuestionIds, [1, 2]), { timeout: 15_000 });
    await api.post({ action: 'pause-review', groupId });
  } finally {
    first.resolve();
    release.resolve();
  }
  assert.equal(peak, 2);
  // If all questions were attempted, any missing verdict is a failure even when draining a pause.
  assert.equal((await settled(f.jobs, jobId)).state, 'failed');
  const restarted = await f.restart();
  const reader = executionApi(f, restarted);
  peak = 0;
  f.config.webSettings.concurrency = 1;
  await f.save();
  const retry = { action: 'resume-review', groupId, jobId, requestId: randomUUID() };
  await reader.post({ ...retry, groupId: randomUUID() }, 409);
  await reader.post(retry);
  await reader.post(retry);
  assert.equal((await settled(restarted, jobId)).state, 'completed');
  const rows = (await reader.get({ view: 'reviews' })).jobs;
  assert.equal(rows.find(j => j.executionId === b).state, 'paused');

  assert.equal(peak, 1);
  assert.deepEqual(calls.slice(3), [calls[0], calls[2]]);
  await reader.post({ ...retry, requestId: randomUUID() }, 409);
});

test('native replay checks stored messages and results despite regenerated event times and message IDs', () => {
  const input = { replay: { id: 'session-' + randomUUID(), model: 'reviewer', provider: 'fixture' }, trace: [
    { role: 'user', text: '问题' }, { role: 'assistant', text: 'query_sqlite {"sql":"SELECT 1"}' },
    { role: 'tool', text: '{"rows":[[1]]}' }, { role: 'assistant', text: '提交结论' },
  ] };
  const stored = JSON.parse(JSON.stringify(reviewSession(input).events));
  const expected = reviewSession(input).events;
  assert.ok(matchesReview(stored, expected));
  assert.ok(!matchesReview(stored.slice(0, -1), expected));
  assert.ok(matchesReview([...stored, { type: 'session/end-seed' }], expected));
  assert.ok(!matchesReview([...stored, stored.find(event => event.type === 'user/message')], expected));
  stored.find(event => event.type === 'tool/result').data.message.content[0].text = '被替换的结果';
  assert.ok(!matchesReview(stored, expected));
});
