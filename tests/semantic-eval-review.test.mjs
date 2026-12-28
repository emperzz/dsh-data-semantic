import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { executionApi, fixture, frozen, runStrategy, settled } from './support/evaluation-job-fixture.mjs';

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
  const command = { action: 'review', requestId: randomUUID(), modelId: 'judge', targets: [{ batchId, executionId, questionIds: [37, 1] }] };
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
    assert.equal(detail.trace[0].text, '查证记录');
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
  const retry = await reader.post({ ...command, requestId: randomUUID() });
  const latest = (await reader.get({ view: 'reviews' })).jobs[0];
  assert.equal((await settled(jobs, latest.jobId)).state, 'failed');
  assert.equal((await reader.get({ view: 'reviews' })).jobs[0].completed, 1);
  await reader.post({ action: 'resume-review', groupId: retry.groupId });
  assert.equal((await settled(jobs, latest.jobId)).state, 'completed');
  assert.equal(calls.length, 4);
  const {entries} = await reader.get({ view: 'overview', batchId });
  assert.deepEqual(entries[0].report.rows.find(r => r.questionId === 37).reviews.map(r => r.jobId), [latest.jobId, jobId]);
});
