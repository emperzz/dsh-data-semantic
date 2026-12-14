import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { readPlan } from '../../packages/semantic-eval/src/batch.ts';
import { EvaluationJobs } from '../../packages/semantic-plugin/src/evaluation-jobs.ts';
import { EvaluationReader } from '../../packages/semantic-plugin/src/evaluation-host.ts';
import { roundStrategies, batchStrategies } from '../../packages/semantic-fullpage/src/evaluation-strategies.ts';
import { groupAnalysis } from '../../packages/semantic-fullpage/src/evaluation-groups.ts';
import { fixtureAnswer } from './bird-evaluation-fixture.mjs';

const [file, batchId, resultId, left] = process.argv.slice(2);
const calls = [];
const options = { worker: new URL('./bird-evaluation-worker.mjs', import.meta.url),
  dshModels: { async prepare(model) { return { model }; }, async answer(input) {
    calls.push(input);
    return fixtureAnswer(input, { database: input.question.endsWith('37') ? 'db0/db0.sqlite' : 'db1/db1.sqlite' });
  } } };
let jobs = new EvaluationJobs(file, dirname(file), options);
let reader = new EvaluationReader(file, jobs);
async function result(reply, status = 200) {
  const res = await reply;
  const body = await res.json();
  assert.equal(res.status, status, JSON.stringify(body));
  return body;
}
const url = 'http://localhost/evaluation';
const get = (params, status) => result(reader.fetch(new Request(url + '?' + new URLSearchParams(params))), status);
const post = (body, status = 202) => result(reader.operate(new Request(url, { method: 'POST',
  headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId: randomUUID(), batchId, ...body }) })), status);
async function settle({ jobId }) {
  for (let n = 0; n < 200; n++) {
    const job = jobs.job(jobId);
    if (job.state === 'completed') return job;
    assert.ok(['queued', 'running'].includes(job.state), JSON.stringify(job));
    await setTimeout(50);
  }
  assert.fail('Timed out waiting for ' + jobId);
}

try {
  await jobs.ready;
  assert.deepEqual((await get({ view: 'overview', batchId })).availableStrategies, ['B', 'C']);
  const preview = await post({ action: 'preview-descriptions', strategy: 'C', requestId: undefined }, 200);
  const command = { action: 'add-execution', strategy: 'C', previewId: preview.previewId, requestId: randomUUID() };
  const ready = await settle(await post(command));
  const right = ready.executionId;
  assert.equal((await post(command)).executionId, right);
  await post({ ...command, strategy: 'B' }, 409);
  await post({ ...command, requestId: randomUUID() }, 409);
  assert.equal(calls.length, 0);
  const parent = readPlan(jobs.batchPath(batchId)), plan = readPlan(jobs.batchPath(right));
  assert.equal(plan.execution.strategy, 'C');
  assert.equal(plan.execution.material_version, preview.version);
  assert.deepEqual(plan.questions, parent.questions);
  assert.deepEqual(plan.snapshot, parent.snapshot);
  assert.equal(plan.snapshot_id, parent.snapshot_id);
  assert.notEqual(plan.prompt.version, readPlan(jobs.batchPath(left)).prompt.version);
  await settle(await post({ action: 'start', executionId: right, expectedRevision: ready.revision }));
  assert.deepEqual(calls.map(input => input.question), parent.questions.map(q => q.question));
  assert.ok(calls.every(input => input.descriptions.version === preview.version && input.promptVersion === plan.prompt.version));
  assert.deepEqual(calls.map(input => input.questionEvidence), parent.questions.map(q => q.evidence));
  await settle(await post({ action: 'regrade', executionId: right }));
  await jobs.close();
  jobs = new EvaluationJobs(file, dirname(file), options);
  await jobs.ready;
  reader = new EvaluationReader(file, jobs);
  assert.deepEqual(jobs.round(resultId).graded, { A: 2, B: 0, C: 2 });
  const scope = await get({ view: 'overview', batchId });
  assert.deepEqual(scope.availableStrategies, ['B']);
  const pair = { left: 'A', right: 'C' };
  const batch = batchStrategies(scope, 'current', pair);
  assert.equal(batch.C.batch.executionId, right);
  assert.equal(batch.comparison.net, 1);
  const compare = { view: 'compare', batchId, left, right, basis: 'current' };
  assert.equal((await get(compare)).counts.rightOnly, 1);
  await get({ ...compare, left: right, right: left }, 422);
  const whole = roundStrategies(await get({ view: 'round-overview', resultId }), 'current', pair);
  assert.equal(whole.C.summary.endToEnd.numerator, 2);
  assert.equal(whole.A.summary.endToEnd.numerator, 1);
  assert.equal(whole.comparison.paired, 2);
  assert.equal(whole.comparison.net, 1);
  assert.equal(groupAnalysis(whole, 'target').find(g => g.label === 'db0').comparison.net, 1);
  for (const view of ['result', 'result-regrade']) {
    const report = await get({ view, resultId, strategy: 'C' });
    assert.equal(report.rows.length, 2);
    assert.ok(report.rows.every(row => row.executionId === right));
  }
  assert.equal(calls.length, 2);
} finally { await jobs.close(); }
