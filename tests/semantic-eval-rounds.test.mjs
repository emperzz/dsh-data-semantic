import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { access, appendFile, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { readPlan, runBatch, savedPredictionIds } from '../packages/semantic-eval/src/batch.ts';
import { EvaluationJobs } from '../packages/semantic-plugin/src/evaluation-jobs.ts';
import { EvaluationReader } from '../packages/semantic-plugin/src/evaluation-host.ts';
import { groupAnalysis } from '../packages/semantic-fullpage/src/evaluation-groups.ts';
import { roundStrategies } from '../packages/semantic-fullpage/src/evaluation-strategies.ts';
import { KnowledgeStore } from 'dsh-semantic-core';
import { seedDocument } from './support/seed-document.mjs';
import { completeSampledExecutions, publishFixture } from './support/evaluation-fixture.mjs';
import { fixture, frozen, nativePreview, prepareStrategy, prepared, runStrategy, waitForFile, settled, executionApi, planCommand, inlineReports } from './support/evaluation-job-fixture.mjs';

test('P0 zero-execution rounds expose only assigned questions, even with a previous completed round', async t => {
  const f = await fixture(t, true);
  const { jobs } = f;
  const { get } = executionApi(f);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  jobs.setBatchSize(pair, 1);
  const generate = async () => {
    const receipt = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
    await settled(jobs, receipt.jobId);
    return receipt.batchId;
  };
  const first = await generate();
  const resultId = jobs.roundId(first);
  const ids = id => readPlan(jobs.batchPath(id)).questions.map(q => q.question_id);
  const catalog = await get({ view: 'results' });
  assert.equal(catalog.current?.resultId, resultId);
  assert.equal(catalog.current.assigned, 1);
  assert.equal(catalog.current.total, 2);
  assert.equal(catalog.current.strategy, undefined);
  assert.deepEqual(catalog.current.batchIds, [first]);
  const unstarted = await get({ view: 'result-regrade', resultId });
  assert.deepEqual(unstarted.allocations, [{ batchId: first, questionIds: ids(first) }]);
  assert.equal(unstarted.assigned, 1);
  assert.equal(unstarted.summary, undefined);
  assert.equal(unstarted.strategy, undefined);
  assert.equal(unstarted.total, 2);
  await get({ view: 'result-regrade', resultId, strategy: 'A' }, 404);
  const second = await generate();
  const full = await get({ view: 'round-overview', resultId });
  assert.deepEqual(full.batches.map(batch => batch.questionIds), [ids(first), ids(second)]);
  assert.ok(full.batches.every(batch => !batch.entries.length));
  assert.equal(full.assigned, 2);
  const [assigned, held] = groupAnalysis(roundStrategies(full, 'current'), 'maintenance');
  assert.equal(assigned.comparison.counts.unpaired, 2);
  assert.deepEqual(assigned.segments.flatMap(s => s.unreported.map(q => q.questionId)), [...ids(first), ...ids(second)]);
  assert.equal(assigned.comparison.left.formal.endToEnd.denominator, 0);
  assert.equal(held.comparison.counts.unpaired, 0);
  assert.deepEqual((await get({ view: 'results' })).completed, []);
  assert.deepEqual(jobs.executions(first), []);
  assert.equal((await readdir(f.runRoot)).some(file => file.startsWith('entered-')), false);
  await runStrategy(jobs, first);
  await runStrategy(jobs, second);
  const next = await generate();
  const following = await get({ view: 'results' });
  assert.equal(following.completed[0].resultId, resultId);
  assert.equal(following.current.resultId, jobs.roundId(next));
  assert.equal(following.current.unstarted, true);
});

test('sampled confirmation reserves once, freezes without execution, persists counts and requires a manual next round', async (t) => {
  const { jobs, runRoot, restart } = await fixture(t, true);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  jobs.setBatchSize(pair, 1);
  const [first, conflict] = await Promise.all([jobs.samplePreview(pair), jobs.samplePreview(pair)]);
  assert.deepEqual({ planned: first.planned, available: first.available, startsRound: first.startsRound },
    { planned: 1, available: 2, startsRound: true });
  assert.equal((await readdir(runRoot)).some((name) => name.startsWith('entered-')), false);
  const commands = [first, conflict].map(({ previewId }) => [previewId, randomUUID()]);
  const competitors = await Promise.allSettled(commands.map((command) => jobs.sampleConfirm(...command)));
  const winner = competitors.findIndex(({ status }) => status === 'fulfilled');
  assert.notEqual(winner, -1);
  assert.equal(competitors[1 - winner].status, 'rejected');
  assert.equal(competitors[1 - winner].reason.code, 'sampling_stale');
  const receipt = competitors[winner].value;
  jobs.setBatchSize(pair, 3);
  assert.equal((await jobs.sampleConfirm(...commands[winner])).jobId, receipt.jobId);
  assert.equal((await settled(jobs, receipt.jobId)).state, 'completed');
  const { current } = await jobs.sampling(pair);
  assert.equal(current.assigned, 1);
  assert.deepEqual(current.graded, { A: 0, B: 0, C: 0 });
  assert.equal(current.latestBatch.planned, 1);
  assert.deepEqual(current.latestBatch.graded, { A: 0, B: 0, C: 0 });
  const reopened = await restart();
  assert.equal((await reopened.sampling(pair)).batchSize, 3);
  const next = await reopened.samplePreview(pair);
  assert.equal(next.planned, 1);
  assert.equal(next.available, 1);
  assert.equal(next.startsRound, false);
  const last = await reopened.sampleConfirm(next.previewId, randomUUID());
  assert.equal((await settled(reopened, last.jobId)).state, 'completed');
  const ids = [receipt, last].flatMap(({ batchId }) => readPlan(reopened.batchPath(batchId)).questions.map(({ question_id }) => question_id));
  assert.deepEqual(ids.sort((a, b) => a - b), [1, 37]);
  assert.equal(reopened.round(current.roundId).assigned, 2);
  assert.deepEqual(reopened.round(current.roundId).graded, { A: 0, B: 0, C: 0 });
  assert.equal((await readdir(runRoot)).some(name => name.startsWith('entered-')), false);
  const newRound = await reopened.samplePreview(pair);
  assert.equal(newRound.startsRound, true);
  assert.equal(reopened.batches().length, 2);
  const renewed = await reopened.sampleConfirm(newRound.previewId, randomUUID());
  assert.equal((await settled(reopened, renewed.jobId)).state, 'completed');
  assert.notEqual((await reopened.sampling(pair)).current.roundId, current.roundId);
  assert.equal(reopened.round(current.roundId).assigned, 2);
  assert.deepEqual(reopened.round(current.roundId).graded, { A: 0, B: 0, C: 0 });
  assert.equal((await readdir(runRoot)).some(name => name.startsWith('entered-')), false);
});

test('opposite strategies on consecutive batches never fill gaps in round results or regrades', async t => {
  const f = await fixture(t, true);
  const { jobs } = f;
  const { get, post } = executionApi(f);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  jobs.setBatchSize(pair, 1);
  async function generate() {
    const { previewId } = await jobs.samplePreview(pair);
    const receipt = await jobs.sampleConfirm(previewId, randomUUID());
    assert.equal((await settled(jobs, receipt.jobId)).state, 'completed');
    return receipt.batchId;
  }
  const first = await generate();
  const second = await generate();
  const roundId = jobs.roundId(first);
  assert.equal(jobs.roundId(second), roundId);
  assert.deepEqual(jobs.round(roundId).graded, { A: 0, B: 0, C: 0 });
  assert.deepEqual((await get({ view: 'results' })).completed, []);
  const overview = () => get({ view: 'round-overview', resultId: roundId });
  const empty = await overview();
  assert.deepEqual(empty.batches.map(row => [row.parent.batchId, row.questionIds.length, row.entries.length]),
    [[first, 1, 0], [second, 1, 0]]);
  const a = await runStrategy(jobs, first);
  const b = await runStrategy(jobs, second, await nativePreview(f, second));
  assert.deepEqual(jobs.round(roundId).graded, { A: 1, B: 1, C: 0 });
  const catalog = await get({ view: 'results' });
  assert.equal(catalog.completed.length, 0);
  assert.deepEqual(catalog.inProgress.map(item => item.strategy).sort(), ['A', 'B']);
  assert.deepEqual(catalog.rounds.map(r => r.resultId), [roundId]);
  const split = roundStrategies(await overview(), 'current');
  assert.deepEqual([split.A.summary.graded, split.B.summary.graded, split.comparison.paired, split.comparison.net], [1, 1, 0, null]);
  assert.deepEqual([...split.reasons], [['B 未创建执行', 1], ['A 未创建执行', 1]]);
  assert.deepEqual((await overview()).batches.map(b => b.entries.map(e => e.batch.executionId)), [[a], [b]]);
  for (const [batchId, executionId, strategy] of [[first, a, 'A'], [second, b, 'B']]) {
    const job = await post({ action: 'regrade', batchId, executionId });
    assert.equal((await settled(jobs, job.jobId)).state, 'completed');
    const one = await get({ view: 'regrade', jobId: job.jobId });
    assert.deepEqual(one.rows[0].maintenance, { group: 'maintenance', percent: 70 });
    for (const report of [split[strategy], await get({ view: 'result-regrade', resultId: roundId, strategy })]) {
      assert.deepEqual(report.rows[0].maintenance, one.rows[0].maintenance);
      assert.deepEqual(report.rows.map(row => [row.batchId, row.executionId]), [[batchId, executionId]]);
      assert.equal(report.summary.planned, 2);
      assert.equal(report.summary.graded, 1);
    }
  }
  const otherB = await runStrategy(jobs, first, await nativePreview(f, first));
  const both = await overview();
  assert.deepEqual(both.batches.map(b => b.entries.map(e => e.report.summary.graded)), [[1, 1], [1]]);
  assert.deepEqual(both.batches[0].entries.map(e => e.batch.executionId), [a, otherB]);
  const stats = roundStrategies(both, 'current');
  assert.deepEqual([stats.comparison.paired, stats.comparison.counts.both, stats.reasons.get('A 未创建执行')], [1, 1, 1]);
  assert.deepEqual(stats.B.rows.map(row => row.executionId), [otherB, b]);
  assert.equal(stats.B.summary.graded, 2);
  assert.deepEqual((await get({ view: 'results' })).completed.map(row => row.strategy), ['B']);
  assert.deepEqual(jobs.round(roundId).graded, { A: 1, B: 2, C: 0 });
  assert.equal((await get({ view: 'result-regrade', resultId: roundId, strategy: 'B' })).summary.graded, 1);
});

test('round projections reject a changed allocation, input version or frozen parent without losing the other batch', async t => {
  const f = await fixture(t, true);
  const { jobs } = f;
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  jobs.setBatchSize(pair, 1);
  const create = async () => {
    const receipt = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
    assert.equal((await settled(jobs, receipt.jobId)).state, 'completed');
    return receipt;
  };
  const first = await create(), second = await create();
  const resultId = jobs.roundId(first.batchId);
  const b = await runStrategy(jobs, first.batchId, await nativePreview(f, first.batchId));
  const a = await runStrategy(jobs, first.batchId);
  const tail = await runStrategy(jobs, second.batchId);
  const next = await create();
  const { get, post } = executionApi(f);
  const job = await post({ action: 'regrade', batchId: first.batchId, executionId: a });
  assert.equal((await settled(jobs, job.jobId)).state, 'completed');
  const catalog = async () => (await get({ view: 'results' })).rounds.find(row => row.resultId === resultId);
  const source = { resultId, strategy: 'A' };
  const whole = async () => roundStrategies(await get({ view: 'round-overview', resultId }), 'current');
  const db = new DatabaseSync(join(f.runRoot, 'control.sqlite'));
  const frozen = join(jobs.batchPath(first.batchId), 'batch.json');
  const original = db.prepare('SELECT input FROM jobs WHERE id = ?').get(first.jobId).input;
  const setInput = input => db.prepare('UPDATE jobs SET input = ? WHERE id = ?').run(input, first.jobId);
  const isolated = async () => {
    const data = await whole();
    assert.equal(data.frozen, 1);
    assert.deepEqual(data.A.rows.map(r => r.executionId), [tail]);
    assert.deepEqual(data.B.rows, []);
    assert.equal(data.comparison.paired, 0);
    assert.equal(data.reasons.get('冻结题单不可用'), 1);
    assert.deepEqual(data.batches[0].questionIds, []);
    assert.equal(data.unassigned, 0);
    const option = await catalog();
    assert.equal(option.unavailable, true);
    assert.equal(option.completedAt, undefined);
    await get({ view: 'result-regrade', ...source }, 422);
    await get({ view: 'regrade', jobId: job.jobId }, 422);
    await post({ action: 'regrade', batchId: first.batchId, executionId: a }, 422);
    await assert.rejects(jobs.previewExecution(first.batchId, 'C'),
      { code: 'frozen_batch_unavailable' });
  };
  try {
    assert.equal((await whole()).comparison.paired, 1);
    assert.ok((await catalog()).completedAt);
    await rename(frozen, frozen + '.held');
    try { await isolated(); } finally { await rename(frozen + '.held', frozen); }
    for (const edit of [
      input => { input.source.digest = 'a'.repeat(64); },
      input => { input.source.snapshotId = 'b'.repeat(64); },
      input => { input.model.maxTokens = 4096; },
      input => { input.questionIds = [999]; },
    ]) {
      const preview = JSON.parse(original);
      edit(preview);
      setInput(JSON.stringify(preview));
      try { await isolated(); } finally { setInput(original); }
    }
    const size = db.prepare('UPDATE batches SET planned = ? WHERE id = ?');
    size.run(2, first.batchId);
    try { await isolated(); } finally { size.run(1, first.batchId); }
    const score = join(jobs.batchPath(a), 'questions', String(JSON.parse(original).questionIds[0]), 'score', 'results.json');
    assert.ok((await catalog()).completedAt);
    await rename(score, score + '.held');
    try {
      const partial = await whole();
      assert.equal(partial.A.unavailable, 1);
      assert.equal(partial.B.summary.graded, 1);
      assert.equal((await catalog()).completedAt, undefined);
    } finally { await rename(score + '.held', score); }
    const fresh = await whole();
    assert.ok((await catalog()).completedAt);
    assert.equal(fresh.A.summary.graded, 2);
    assert.equal((await get({ view: 'result-regrade', ...source })).summary.graded, 1);
    assert.deepEqual(fresh.A.rows.map(r => r.executionId), [a, tail]);
    assert.deepEqual(fresh.B.rows.map(r => r.executionId), [b]);
    assert.equal(fresh.comparison.paired, 1);
    const newer = await get({ view: 'round-overview', resultId: jobs.roundId(next.batchId) });
    assert.deepEqual(newer.batches.map(row => row.parent.batchId), [next.batchId]);
    assert.equal(newer.batches[0].entries.length, 0);
    const empty = { view: 'overview', batchId: next.batchId };
    const receipt = db.prepare('SELECT input FROM jobs WHERE id = ?').get(next.jobId).input;
    const update = db.prepare('UPDATE jobs SET input = ? WHERE id = ?');
    update.run(JSON.stringify({ ...JSON.parse(receipt), questionIds: [999] }), next.jobId);
    try {
      const rejected = await get(empty, 422);
      assert.equal(rejected.code, 'frozen_batch_unavailable');
      assert.equal(rejected.questionIds, undefined);
      assert.equal(rejected.availableStrategies, undefined);
      await get({ view: 'executions', batchId: next.batchId }, 422);
      assert.deepEqual((await get({ view: 'round-overview', resultId: jobs.roundId(next.batchId) })).batches[0].questionIds, []);
    } finally { update.run(receipt, next.jobId); }
    assert.deepEqual((await get(empty)).questionIds, newer.batches[0].questionIds);
    assert.deepEqual(jobs.executions(next.batchId), []);
    await get({ view: 'round-overview', resultId: next.batchId }, 404);
    await get({ view: 'round-overview', resultId: randomUUID() }, 404);
  } finally { db.close(); }
});

test('complete evaluation results aggregate unequal batches and keep the previous result during the next round', async (t) => {
  const { jobs, runRoot, dataset, dbRoot, file } = await fixture(t, true);
  const questions = JSON.parse(await readFile(dataset, 'utf8'));
  questions.push({ ...questions[1], question_id: 2, question: 'Fixture question 2' });
  await writeFile(dataset, JSON.stringify(questions));
  await publishFixture(dbRoot);
  await writeFile(join(runRoot, 'wrong-database-37'), '');
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const reader = new EvaluationReader(file, jobs, inlineReports);
  const read = async (query, status = 200) => {
    const response = await reader.fetch(new Request('http://localhost/evaluation?' + query));
    assert.equal(response.status, status);
    const report = await response.json();
    assert.doesNotMatch(JSON.stringify(report), /private evidence|dev\.json|fixture-image|referenceSql/u);
    return report;
  };
  const run = async (size) => {
    jobs.setBatchSize(pair, size);
    const { previewId } = await jobs.samplePreview(pair);
    const receipt = await jobs.sampleConfirm(previewId, randomUUID());
    assert.equal((await settled(jobs, receipt.jobId)).state, 'completed');
    await runStrategy(jobs, receipt.batchId);
    return receipt.batchId;
  };
  const first = await run(1);
  const partial = await read('view=results');
  assert.deepEqual(partial.completed, []);
  assert.equal(partial.current.graded, 1);
  assert.equal(partial.current.total, 3);
  assert.deepEqual(partial.current.batchIds, [first]);
  const roundId = partial.current.resultId;
  const round = async id => roundStrategies(await read('view=round-overview&resultId=' + id), 'current');
  const partialRound = await round(roundId);
  const provisional = partialRound.A;
  assert.equal(partialRound.unassigned, 2);
  assert.equal(partialRound.reasons.get('未分配'), 2);
  assert.equal(partialRound.comparison.counts.unpaired, 3);
  assert.equal(provisional.summary.planned, 3);
  assert.equal(provisional.summary.graded, 1);
  assert.deepEqual(provisional.rows.map(({ batchId }) => batchId), [first]);
  const tail = await run(2);
  const split = (await read('view=results')).completed[0];
  assert.equal(split.resultId, roundId);
  assert.deepEqual(split.batchIds, [first, tail]);
  assert.ok(Number.isFinite(Date.parse(split.completedAt)));
  const result = (await round(roundId)).A;
  assert.deepEqual(result.rows.map(({ batchId }) => batchId), [first, tail, tail]);
  assert.deepEqual(result.summary.endToEnd, { numerator: 2, denominator: 3 });
  assert.deepEqual(result.summary.selection, { numerator: 2, denominator: 3 });
  assert.deepEqual(result.summary.sql, { numerator: 2, denominator: 2 });
  assert.equal(result.mixedVersions, false);

  const regradeQuery = 'view=result-regrade&resultId=' + roundId + '&strategy=A';
  const regrade = async (batchId, limit) => {
    const [{ id }] = jobs.executions(batchId);
    const source = jobs.batchPath(id);
    const receipt = jobs.regrade(id, randomUUID(), () => ({ source, ids: savedPredictionIds(source).slice(0, limit) }));
    assert.equal((await settled(jobs, receipt.jobId)).state, 'completed');
    return receipt.jobId;
  };
  assert.equal((await read(regradeQuery)).summary.published, 0);
  await regrade(first, 1);
  const oneRegrade = await read(regradeQuery);
  assert.equal(oneRegrade.summary.planned, 3);
  assert.equal(oneRegrade.summary.published, 1);
  assert.deepEqual(oneRegrade.rows.map(({ batchId }) => batchId), [first]);
  await regrade(tail, 1);
  const latestTail = await regrade(tail, 2);
  const fullRegrade = await read(regradeQuery);
  assert.deepEqual(fullRegrade.summary, result.summary);
  assert.equal(fullRegrade.rows.filter(({ jobId }) => jobId === latestTail).length, 2);

  const whole = await run(3);
  const completed = (await read('view=results')).completed;
  assert.deepEqual(completed.map(({ batchIds }) => batchIds), [[whole], [first, tail]]);
  assert.deepEqual((await round(completed[0].resultId)).A.summary, result.summary);

  await run(1);
  const next = await read('view=results');
  assert.equal(next.completed[0].resultId, completed[0].resultId);
  assert.equal(next.current.graded, 1);

  questions[0].question = 'Changed question 37';
  await writeFile(dataset, JSON.stringify(questions));
  await publishFixture(dbRoot);
  const newerScope = await run(3);
  const separateScopes = await read('view=results');
  assert.deepEqual(separateScopes.completed[0].batchIds, [newerScope]);
  assert.equal(separateScopes.current?.resultId, next.current.resultId);

  const manifest = join(jobs.batchPath(jobs.executions(tail)[0].id), 'batch.json');
  const plan = JSON.parse(await readFile(manifest, 'utf8'));
  plan.prompt.version = 'test-previous';
  await writeFile(manifest, JSON.stringify(plan));
  const report = batchId => read('view=report&batchId=' + batchId + '&executionId=' + jobs.executions(batchId)[0].id, 422);
  await report(tail);
  assert.deepEqual((await round(roundId)).A.rows.map(row => row.batchId), [first]);
  plan.prompt.version = readPlan(jobs.batchPath(jobs.executions(first)[0].id)).prompt.version;
  await writeFile(manifest, JSON.stringify(plan));
  const firstQuestion = readPlan(jobs.batchPath(first)).questions[0].question_id;
  await rm(join(jobs.batchPath(jobs.executions(first)[0].id), 'questions', String(firstQuestion), 'score', 'results.json'));
  await report(first);
  await rm(manifest);
  await report(tail);
  assert.deepEqual((await round(roundId)).A.rows, []);
  assert.deepEqual((await read('view=results')).completed[0].batchIds, [newerScope]);
  await read('view=round-overview&resultId=../control.sqlite', 400);
});

async function planFixture(t, prepareModel, batchSize = 1) {
  const f = await fixture(t, true, prepareModel);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  f.jobs.setBatchSize(pair, batchSize);
  const allocate = async () => {
    const receipt = await f.jobs.sampleConfirm((await f.jobs.samplePreview(pair)).previewId, randomUUID());
    assert.equal((await settled(f.jobs, receipt.jobId)).state, 'completed');
    return receipt.batchId;
  };
  const batchId = await allocate();
  const roundId = f.jobs.roundId(batchId);
  await nativePreview(f, batchId);
  return { ...f, allocate, batchId, roundId,
    plan: (...strategies) => f.jobs.previewPlan({ roundId, strategies }),
    calls: async () => (await readdir(f.runRoot)).filter(name => name.startsWith('entered-')) };
}

test('round plan binds only previously frozen work, admits B alone once, and skips complete work', async t => {
  const f = await planFixture(t);
  const { jobs, batchId, roundId } = f;
  const api = executionApi(f);
  const preview = await api.post({ action: 'preview-plan', roundId, strategies: ['B'], requestId: undefined }, 200);
  assert.deepEqual([preview.assigned, preview.total], [1, 2]);
  assert.deepEqual(preview.rows.map(r => [r.action, r.answers]), [['create', 1]]);
  assert.deepEqual(preview.materials[0].coverage.columns, [1, 11]);
  assert.deepEqual(jobs.executions(batchId), []);
  assert.deepEqual(await f.calls(), []);
  const tail = await f.allocate();
  const command = { ...planCommand(preview), action: 'confirm-plan' };
  const [one, two] = await Promise.all([api.post(command), api.post(command)]);
  assert.deepEqual(one, two);
  assert.equal(one.planId, preview.previewId);
  const [plan] = jobs.plans(roundId);
  assert.equal(plan.items.length, 1);
  assert.equal((await settled(jobs, plan.items[0].jobId)).state, 'completed');
  assert.deepEqual(jobs.executions(batchId).map(e => e.strategy), ['B']);
  assert.deepEqual(jobs.executions(tail), []);
  assert.deepEqual(await api.post(command), one);
  await api.post({ ...command, continueIds: [plan.items[0].executionId] }, 409);
  const second = await f.plan('B');
  assert.deepEqual(second.rows.map(r => r.action), ['skip', 'create']);
  const firstId = jobs.executions(batchId)[0].id;
  const firstFile = join(jobs.batchPath(firstId), 'batch.json');
  const before = await readFile(firstFile);
  await jobs.confirmPlan(planCommand(second));
  const report = await api.get({ view: 'round-overview', resultId: roundId });
  assert.equal(report.plans.length, 2);
  const last = report.plans[0].items[0];
  assert.equal(last.batchId, tail);
  assert.equal((await settled(jobs, last.jobId)).state, 'completed');
  assert.deepEqual(jobs.round(roundId).graded, { A: 0, B: 2, C: 0 });
  assert.deepEqual(await readFile(firstFile), before);
  const complete = await f.plan('B');
  assert.ok(complete.rows.every(r => r.action === 'skip' && r.graded === 1));
  await assert.rejects(jobs.confirmPlan(planCommand(complete)), { code: 'invalid_request' });
  for (const file of await f.calls()) assert.equal(await readFile(join(f.runRoot, file), 'utf8'), '1');
});

test('a C-only round plan supplements two sampled batches without rerunning A or B', async t => {
  const f = await planFixture(t);
  const { jobs, batchId, roundId } = f;
  const tail = await f.allocate();
  const catalog = join(f.directory, 'knowledge');
  new KnowledgeStore(catalog);
  seedDocument(catalog, 'field', { id: '01K00000000000000000000001', name: 'value', semantic_type: 'identifier' });
  const a = await runStrategy(jobs, batchId);
  const b = await runStrategy(jobs, tail, await nativePreview(f, tail));
  const saved = id => readFile(join(jobs.batchPath(id), 'batch.json'));
  const before = await Promise.all([a, b].map(saved));
  const plan = await f.plan('C');
  assert.deepEqual(plan.rows.map(row => [row.batchId, row.strategy, row.answers]), [[batchId, 'C', 1], [tail, 'C', 1]]);
  await jobs.confirmPlan(planCommand(plan));
  const [{ items }] = jobs.plans(roundId);
  assert.equal(items.length, 2);
  for (const item of items) {
    assert.equal((await settled(jobs, item.jobId)).state, 'completed');
    const run = readPlan(jobs.batchPath(item.executionId));
    assert.equal(run.execution.strategy, 'C');
    assert.deepEqual(run.questions, readPlan(jobs.batchPath(item.batchId)).questions);
  }
  assert.deepEqual(jobs.round(roundId).graded, { A: 1, B: 1, C: 2 });
  assert.deepEqual(await Promise.all([a, b].map(saved)), before);
  assert.deepEqual((await f.plan('C')).rows.map(row => row.action), ['skip', 'skip']);
  for (const id of f.ids) assert.equal(await readFile(join(f.runRoot, 'entered-' + id), 'utf8'), '11');
});

test('round plan validates scope, explicit strategy, expiry, concurrent state, materials, snapshot and model before admission', async t => {
  let maxTokens = 512;
  const f = await planFixture(t, model => ({ ...model, maxTokens }));
  const { jobs, batchId, roundId, runRoot } = f;
  const api = executionApi(f);
  for (const strategies of [[], ['A', 'A'], ['D'], ['X'], ['A', 0]]) {
    await api.post({ action: 'preview-plan', roundId, strategies, requestId: undefined }, 400);
  }
  const expired = await f.plan('A');
  const db = new DatabaseSync(join(runRoot, 'control.sqlite'));
  db.prepare('UPDATE previews SET expires=0 WHERE id=?').run(expired.previewId);
  db.close();
  await assert.rejects(jobs.confirmPlan(planCommand(expired)), { code: 'preview_expired' });
  const material = await f.plan('A', 'B');
  await writeFile(join(f.dbRoot, 'db0', 'database_description', 'sample.csv'), 'invalid');
  await publishFixture(f.dbRoot);
  await assert.rejects(jobs.confirmPlan(planCommand(material)), { code: 'plan_stale' });
  assert.deepEqual(jobs.executions(batchId), []);
  const pending = await f.plan('A');
  maxTokens = 4096;
  await assert.rejects(jobs.confirmPlan(planCommand(pending)), { code: 'plan_stale' });
  assert.equal((await f.plan('A')).rows[0].action, 'blocked');
  maxTokens = 512;
  const original = readPlan(jobs.batchPath(batchId));
  const file = join(runRoot, 'snapshots', original.snapshot_id, 'databases', original.snapshot[0].path);
  await rename(file, file + '.hold');
  await assert.rejects(jobs.confirmPlan(planCommand(pending)), { code: 'plan_stale' });
  await rename(file + '.hold', file);
  const prepared = await prepareStrategy(jobs, batchId);
  await assert.rejects(jobs.confirmPlan(planCommand(pending)), { code: 'plan_stale' });
  const start = await f.plan('A');
  assert.equal(start.rows[0].action, 'start');
  assert.equal(start.rows[0].executionId, prepared.id);
  assert.deepEqual(await f.calls(), []);
  const rivals = await Promise.allSettled([jobs.confirmPlan(planCommand(start)), jobs.confirmPlan(planCommand(start))]);
  assert.equal(rivals.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal((await settled(jobs, jobs.plans(roundId)[0].items[0].jobId)).state, 'completed');
  assert.equal(jobs.executions(batchId).length, 1);
});

test('round plan runs B questions concurrently and counts each published grade once', async t => {
  const f = await planFixture(t, undefined, 2);
  const { jobs, roundId, runRoot, batchId } = f;
  f.config.webSettings = { concurrency: 2 };
  await f.save();
  const [first, second] = readPlan(jobs.batchPath(batchId)).questions.map(q => q.question_id);
  await writeFile(join(runRoot, 'hold-' + first), '');
  await jobs.confirmPlan(planCommand(await f.plan('B')));
  const [item] = jobs.plans(roundId)[0].items;
  await waitForFile(join(runRoot, 'entered-' + second));
  await t.waitFor(() => assert.equal(jobs.round(roundId).graded.B, 1));
  assert.equal(jobs.job(item.jobId).state, 'running');
  await writeFile(join(runRoot, 'release-' + first), '');
  assert.equal((await settled(jobs, item.jobId)).state, 'completed');
  assert.equal(jobs.round(roundId).graded.B, 2);
  assert.deepEqual(savedPredictionIds(jobs.batchPath(item.executionId)), [first, second]);
});

test('round plan queues both strategies in order and requires consent to continue paused and failed items', async t => {
  const f = await planFixture(t, undefined, 2);
  const { jobs, runRoot, batchId, roundId } = f;
  const [first, second] = readPlan(jobs.batchPath(batchId)).questions.map(q => q.question_id);
  await writeFile(join(runRoot, 'hold-' + first), '');
  const preview = await f.plan('B', 'A');
  assert.deepEqual(preview.rows.map(r => r.strategy), ['A', 'B']);
  await jobs.confirmPlan(planCommand(preview));
  const [plan] = jobs.plans(roundId);
  await waitForFile(join(runRoot, 'entered-' + first));
  assert.equal((await f.plan('A', 'B')).rows.every(r => r.action === 'skip'), true);
  const id = randomUUID();
  jobs.pausePlan(roundId, plan.planId, id);
  jobs.pausePlan(roundId, plan.planId, id);
  await writeFile(join(runRoot, 'release-' + first), '');
  assert.equal((await settled(jobs, plan.items[0].jobId)).state, 'paused');
  await settled(jobs, jobs.executions(batchId)[1].latest_job);
  assert.deepEqual(jobs.executions(batchId).map(e => e.state), ['paused', 'paused']);
  assert.deepEqual(await f.calls(), ['entered-' + first]);
  const paused = await f.plan('A', 'B');
  assert.deepEqual(paused.rows.map(r => [r.action, r.answers]), [['resume', 1], ['resume', 2]]);
  await assert.rejects(jobs.confirmPlan(planCommand(paused)), { code: 'invalid_request' });
  await writeFile(join(runRoot, 'failure-' + second), '');
  const a = plan.items[0].executionId;
  await jobs.confirmPlan(planCommand(paused, a));
  assert.equal((await settled(jobs, jobs.plans(roundId)[0].items[0].jobId)).state, 'failed');
  assert.equal(jobs.executions(batchId)[1].state, 'paused');
  const failed = await f.plan('A');
  assert.equal(failed.rows[0].state, 'completed_with_failures');
  assert.equal(failed.rows[0].answers, 1);
  await rm(join(runRoot, 'failure-' + second));
  await jobs.confirmPlan(planCommand(failed, a));
  assert.equal((await settled(jobs, jobs.plans(roundId)[0].items[0].jobId)).state, 'completed');
  assert.equal(await readFile(join(runRoot, 'entered-' + first), 'utf8'), '1');
  assert.equal(await readFile(join(runRoot, 'entered-' + second), 'utf8'), '11');
});

test('round plan on 13 questions schedules only 8 B answers and preserves 18 completed grades', async t => {
  await checkRoundSupplement(t, [5, 5, 3], 1);
});

test('round plan on 1534 questions schedules only 934 B answers and preserves 2134 completed grades', {
  skip: process.env.EVAL_TEST_SCALE !== '1', timeout: 180_000,
}, async t => {
  await checkRoundSupplement(t, [200, 200, 200, 200, 200, 200, 200, 134], 3);
});

async function checkRoundSupplement(t, sizes, completedBatches) {
  const f = await fixture(t, true);
  const { jobs, runRoot } = f;
  const [row] = JSON.parse(await readFile(f.dataset, 'utf8'));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const completedB = sizes.slice(0, completedBatches).reduce((sum, size) => sum + size, 0);
  await writeFile(f.dataset, JSON.stringify(Array.from({ length: total }, (_, question_id) =>
    ({ ...row, question_id, question: 'Synthetic question ' + question_id }))));
  await publishFixture(f.dbRoot);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const batches = [], completed = [];
  jobs.setBatchSize(pair, sizes[0]);
  for (let n = 0; n < sizes.length; n++) {
    const receipt = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
    assert.equal((await settled(jobs, receipt.jobId)).state, 'completed');
    const batchId = receipt.batchId;
    batches.push(batchId);
    for (const strategy of n < completedBatches ? ['A', 'B'] : ['A']) {
      const { id } = await prepareStrategy(jobs, batchId, strategy === 'B' ? await nativePreview(f, batchId) : undefined);
      completed.push(id);
      const run = jobs.batchPath(id);
      for (const q of readPlan(run).questions) {
        const dir = join(run, 'questions', String(q.question_id));
        mkdirSync(join(dir, 'score'));
        writeFileSync(join(dir, 'answer.json'), JSON.stringify({
          question_id: q.question_id, format_version: 1, attempt: 1, scoring_submission: null,
        }));
        writeFileSync(join(dir, 'score', 'results.json'), JSON.stringify([{
          question_id: q.question_id, target_db_id: q.db_id, ex: 0, status: 'abstained',
        }]));
      }
    }
  }
  completeSampledExecutions(runRoot);
  const roundId = jobs.roundId(batches[0]);
  const original = { A: total, B: completedB, C: 0 };
  assert.deepEqual(jobs.round(roundId).graded, original);
  const catalog = new KnowledgeStore(join(f.directory, 'knowledge'));
  seedDocument(catalog.catalogRoot, 'field', { id: '01K00000000000000000000001', name: 'value', semantic_type: 'identifier' });
  const semantic = await jobs.previewPlan({ roundId, strategies: ['C'] });
  assert.equal(semantic.materials.length, 1);
  assert.equal(semantic.materials[0].counts.field, 1);
  assert.deepEqual(semantic.rows.map(row => row.answers), sizes);
  assert.ok(semantic.rows.every(row => !('version' in row)));
  const preview = await jobs.previewPlan({ roundId, strategies: ['B'] });
  assert.deepEqual(preview.rows.map(r => r.answers), sizes.map((size, i) => i < completedBatches ? 0 : size));
  assert.deepEqual(preview.rows.map(r => r.action), sizes.map((_, i) => i < completedBatches ? 'skip' : 'create'));
  assert.deepEqual((await readdir(runRoot)).filter(n => n.startsWith('entered-')), []);
  assert.equal(batches.flatMap(id => jobs.executions(id)).length, sizes.length + completedBatches);
  const receipt = await jobs.confirmPlan(planCommand(preview));
  jobs.pausePlan(roundId, receipt.planId, randomUUID());
  const [{ items }] = jobs.plans(roundId);
  assert.deepEqual(items.map(i => i.batchId), batches.slice(completedBatches));
  assert.ok(items.every(i => i.strategy === 'B'));
  assert.equal(items.reduce((n, i) => n + i.answers, 0), total - completedB);
  assert.deepEqual(jobs.round(roundId).graded, original);
  assert.equal(jobs.batches().length, sizes.length);
  assert.deepEqual(batches.flatMap(id => jobs.executions(id).filter(e => e.state === 'completed').map(e => e.id)), completed);
  assert.deepEqual((await readdir(runRoot)).filter(n => n.startsWith('entered-')), []);
}

test('round plan restart interrupts queued starts, preserves the saved answer and retries unpublished preparation explicitly', async t => {
  const f = await planFixture(t);
  const { jobs, batchId, roundId, runRoot } = f;
  const last = await f.allocate();
  const first = readPlan(jobs.batchPath(batchId)).questions[0].question_id;
  const command = planCommand(await f.plan('B'));
  await writeFile(join(runRoot, 'exit-before-score'), '');
  await jobs.confirmPlan(command);
  await waitForFile(join(runRoot, 'score-exited'));
  const [head, tail] = jobs.plans(roundId)[0].items;
  const answer = join(jobs.batchPath(head.executionId), 'questions', String(first), 'answer.json');
  const prediction = await readFile(answer);
  await rm(join(runRoot, 'exit-before-score'));
  const reopened = await f.restart();
  assert.deepEqual(await reopened.confirmPlan(command), { roundId, planId: command.previewId });
  assert.deepEqual(reopened.plans(roundId)[0].items.map(i => i.state), ['interrupted', 'failed']);
  assert.equal(reopened.executions(last)[0].state, 'prepare_failed');
  // Only the saved prediction can advance while the released documents and model are unavailable.
  await appendFile(join(f.dbRoot, 'db0', 'database_description', 'sample.csv'), 'later');
  await writeFile(join(runRoot, 'model-unavailable'), '');
  const preview = await reopened.previewPlan({ roundId, strategies: ['B'] });
  assert.deepEqual(preview.rows.map(r => r.action), ['resume', 'blocked']);
  assert.deepEqual([preview.rows[0].answers, preview.rows[0].awaiting], [0, 1]);
  assert.deepEqual(preview.materials, []);
  await reopened.confirmPlan(planCommand(preview, head.executionId));
  assert.equal((await settled(reopened, reopened.plans(roundId)[0].items[0].jobId)).state, 'completed');
  assert.deepEqual(await readFile(answer), prediction);
  assert.deepEqual(await f.calls(), ['entered-' + first]);
  assert.equal(await readFile(join(runRoot, 'entered-' + first), 'utf8'), '1');
  await rm(join(runRoot, 'model-unavailable'));
  // Retrying an unpublished B reads the current source and requires a verified release.
  await publishFixture(f.dbRoot);
  const retry = await reopened.previewPlan({ roundId, strategies: ['B'] });
  assert.equal(retry.rows[1].action, 'retry');
  await reopened.confirmPlan(planCommand(retry, tail.executionId));
  const [retried] = reopened.plans(roundId)[0].items;
  assert.notEqual(retried.executionId, tail.executionId);
  assert.equal((await settled(reopened, retried.jobId)).state, 'completed');
  assert.deepEqual(reopened.round(roundId).graded, { A: 0, B: 2, C: 0 });
});

test('round plan rejects changed and missing saved predictions before regrading, including after an async check', async t => {
  let duringResolve;
  const f = await planFixture(t, model => { duringResolve?.(); return model; });
  const { jobs, batchId, runRoot } = f;
  const execution = await prepareStrategy(jobs, batchId);
  const file = join(jobs.batchPath(execution.id), 'batch.json');
  const bytes = await readFile(file);
  const ready = await f.plan('A', 'B');
  duringResolve = () => writeFileSync(file, '{}');
  await assert.rejects(jobs.confirmPlan(planCommand(ready)), { code: 'plan_stale' });
  duringResolve = undefined;
  await writeFile(file, bytes);
  assert.equal(jobs.executions(batchId).length, 1);
  assert.deepEqual(await f.calls(), []);
  await writeFile(join(runRoot, 'null-score'), '');
  assert.equal((await settled(jobs, jobs.change('start', execution.id, execution.revision, randomUUID()).jobId)).state, 'failed');
  await rm(join(runRoot, 'null-score'));
  const id = readPlan(jobs.batchPath(execution.id)).questions[0].question_id;
  const answer = join(jobs.batchPath(execution.id), 'questions', String(id), 'answer.json');
  const original = await readFile(answer);
  const preview = await f.plan('A');
  assert.equal(preview.rows[0].awaiting, 1);
  const changed = JSON.parse(original);
  changed.scoring_submission.sql = 'SELECT value + 1 FROM sample';
  await writeFile(answer, JSON.stringify(changed));
  await assert.rejects(jobs.confirmPlan(planCommand(preview, execution.id)), { code: 'plan_stale' });
  await rename(answer, answer + '.keep');
  assert.equal((await f.plan('A')).rows[0].action, 'blocked');
  await assert.rejects(runBatch(jobs.batchPath(execution.id), () => assert.fail('Unexpected new answer')), /缺少原预测/);
  assert.equal(await readFile(join(runRoot, 'entered-' + id), 'utf8'), '1');
  await rename(answer + '.keep', answer);
  await writeFile(answer, original);
  await jobs.confirmPlan(planCommand(preview, execution.id));
  assert.equal((await settled(jobs, jobs.plans(f.roundId)[0].items[0].jobId)).state, 'completed');
  assert.equal(await readFile(join(runRoot, 'entered-' + id), 'utf8'), '1');
});

test('round plan checks current B documents for new and prepared executions and rejects a second consumer pause', async t => {
  const f = await planFixture(t);
  const tail = await f.allocate();
  await prepareStrategy(f.jobs, tail, await nativePreview(f, tail));
  const file = join(f.dbRoot, 'db0', 'database_description', 'sample.csv');
  await rename(file, file + '.hold');
  const damaged = await f.plan('B');
  assert.deepEqual(damaged.rows.map(r => r.action), ['blocked', 'blocked']);
  await rename(file + '.hold', file);
  const plan = await f.plan('B');
  assert.deepEqual(plan.rows.map(r => r.action), ['create', 'start']);
  const id = readPlan(f.jobs.batchPath(f.batchId)).questions[0].question_id;
  await writeFile(join(f.runRoot, 'hold-' + id), '');
  const receipt = await f.jobs.confirmPlan(planCommand(plan));
  await waitForFile(join(f.runRoot, 'entered-' + id));
  const other = new EvaluationJobs(f.file, f.directory);
  try {
    await assert.rejects(other.ready);
    assert.throws(() => other.pausePlan(f.roundId, receipt.planId, randomUUID()), { code: 'evaluation_unavailable' });
  } finally { await other.close(); }
  assert.equal(f.jobs.executions(f.batchId)[0].state, 'running');
  assert.equal(f.jobs.executions(tail)[0].state, 'queued');
  await writeFile(join(f.runRoot, 'release-' + id), '');
  assert.equal((await settled(f.jobs, f.jobs.plans(f.roundId)[0].items[1].jobId)).state, 'completed');
});

test('round plan queued continuation cannot republish a withdrawn grade or make new attempts for it', async t => {
  const f = await planFixture(t, undefined, 2);
  const { jobs, batchId, runRoot } = f;
  const [first, second] = readPlan(jobs.batchPath(batchId)).questions.map(q => q.question_id);
  const b = await prepareStrategy(jobs, batchId, await nativePreview(f, batchId));
  await writeFile(join(runRoot, 'failure-' + second), '');
  assert.equal((await settled(jobs, jobs.change('start', b.id, b.revision, randomUUID()).jobId)).state, 'failed');
  await rm(join(runRoot, 'failure-' + second));
  await writeFile(join(runRoot, 'hold-' + first), '');
  await rename(join(runRoot, 'entered-' + first), join(runRoot, 'first-b'));
  await jobs.confirmPlan(planCommand(await f.plan('A', 'B'), b.id));
  await waitForFile(join(runRoot, 'entered-' + first));
  const dir = join(jobs.batchPath(b.id), 'questions', String(first));
  await rename(join(dir, 'score'), join(dir, 'score.held'));
  await writeFile(join(runRoot, 'release-' + first), '');
  const [aJob, bJob] = jobs.plans(f.roundId)[0].items;
  assert.equal((await settled(jobs, aJob.jobId)).state, 'completed');
  assert.equal((await settled(jobs, bJob.jobId)).state, 'failed');
  assert.deepEqual(await readdir(join(dir, 'attempts')), ['1']);
  await assert.rejects(access(join(dir, 'score')));
});

test('round plan checks an unpublished staged score before allowing its recovery', async t => {
  const f = await planFixture(t);
  const { batchId, roundId, runRoot } = f;
  const execution = await prepareStrategy(f.jobs, batchId);
  const run = f.jobs.batchPath(execution.id);
  const id = readPlan(run).questions[0].question_id;
  const staged = join(run, 'questions', String(id), 'attempts', '1', 'score', 'results.json');
  await writeFile(join(runRoot, 'exit-after-score'), '');
  f.jobs.change('start', execution.id, execution.revision, randomUUID());
  await waitForFile(staged);
  const jobs = await f.restart();
  const preview = await jobs.previewPlan({ roundId, strategies: ['A'] });
  const original = await readFile(staged);
  const [score] = JSON.parse(original);
  await writeFile(staged, JSON.stringify([{ ...score, ex: score.ex ? 0 : 1 }]));
  await assert.rejects(jobs.confirmPlan(planCommand(preview, execution.id)), { code: 'plan_stale' });
  assert.equal((await jobs.previewPlan({ roundId, strategies: ['A'] })).rows[0].action, 'blocked');
  await writeFile(staged, original);
  await jobs.confirmPlan(planCommand(preview, execution.id));
  const [item] = jobs.plans(roundId)[0].items;
  assert.equal((await settled(jobs, item.jobId)).state, 'completed');
  assert.deepEqual(await readFile(join(run, 'questions', String(id), 'score', 'results.json')), original);
  assert.equal(await readFile(join(runRoot, 'entered-' + id), 'utf8'), '1');
});

test('round plan on a full fixed batch counts only new grades when a previous EX is null', async t => {
  const f = await fixture(t, true);
  const { jobs, runRoot } = f;
  const partial = await frozen(f, [37]);
  await assert.rejects(jobs.previewPlan({ roundId: partial.id, strategies: ['A'] }), { code: 'frozen_batch_unavailable' });
  const execution = await prepared(f);
  const roundId = execution.batch_id;
  await writeFile(join(runRoot, 'null-score'), '');
  await writeFile(join(runRoot, 'failure-1'), '');
  assert.equal((await settled(jobs, jobs.change('start', execution.id, execution.revision, randomUUID()).jobId)).state, 'failed');
  await rm(join(runRoot, 'failure-1'));
  await rm(join(runRoot, 'null-score'));
  const preview = await jobs.previewPlan({ roundId, strategies: ['A'] });
  assert.deepEqual(preview.rows.map(r => [r.action, r.answers, r.graded]), [['resume', 1, 0]]);
  await jobs.confirmPlan(planCommand(preview, execution.id));
  const [item] = jobs.plans(roundId)[0].items;
  assert.equal(item.answers, 1);
  assert.equal((await settled(jobs, item.jobId)).state, 'failed'); // original infrastructure failure remains
  const report = await executionApi(f).get({ view: 'round-overview', resultId: roundId });
  assert.equal(report.batches[0].entries[0].report.summary.graded, 1);
  assert.equal(await readFile(join(runRoot, 'entered-37'), 'utf8'), '1');
});

test('first score interruption protects an unavailable saved prediction through plan and manual resume', async t => {
  const f = await planFixture(t);
  const { roundId, batchId, runRoot } = f;
  await writeFile(join(runRoot, 'exit-before-score'), '');
  const command = planCommand(await f.plan('B'));
  await f.jobs.confirmPlan(command);
  await waitForFile(join(runRoot, 'score-exited'));
  const execution = f.jobs.executions(batchId)[0].id;
  const id = readPlan(f.jobs.batchPath(execution)).questions[0].question_id;
  const question = join(f.jobs.batchPath(execution), 'questions', String(id));
  const file = join(question, 'answer.json');
  const prediction = await readFile(file);
  const calls = () => readFile(join(runRoot, 'entered-' + id), 'utf8');
  await assert.rejects(access(join(question, 'attempts', '1', 'end.json')));
  await assert.rejects(access(join(question, 'attempts', '1', 'score', 'results.json')));
  await rename(file, file + '.held');
  await rm(join(runRoot, 'exit-before-score'));
  const jobs = await f.restart();
  const api = executionApi(f, jobs);
  const preview = () => api.post({ action: 'preview-plan', strategies: ['B'], roundId, requestId: undefined }, 200);
  const missing = await preview();
  assert.deepEqual(missing.rows.map(r => [r.action, r.answers]), [['blocked', 0]]);
  await api.post({ action: 'confirm-plan', ...planCommand(missing, execution) }, 400);
  await api.get({ view: 'report', batchId, executionId: execution }, 422);
  const manual = await api.post({ action: 'resume', batchId, executionId: execution,
    expectedRevision: jobs.executions(batchId)[0].revision });
  assert.equal((await settled(jobs, manual.jobId)).state, 'failed');
  assert.equal(await calls(), '1');
  assert.deepEqual(await readdir(join(question, 'attempts')), ['1']);
  await rename(file + '.held', file);
  const restored = await preview();
  assert.deepEqual(restored.rows.map(r => [r.action, r.answers, r.awaiting]), [['resume', 0, 1]]);
  await jobs.confirmPlan(planCommand(restored, execution));
  assert.equal((await settled(jobs, jobs.plans(roundId)[0].items[0].jobId)).state, 'completed');
  assert.equal(await calls(), '1');
  assert.deepEqual(await readFile(file), prediction);
});

test('confirm-plan HTTP receipt survives worker exit without accepting other commands', async t => {
  const f = await planFixture(t);
  const api = executionApi(f);
  const command = { action: 'confirm-plan', ...planCommand(await f.plan('B')) };
  const unused = { action: 'confirm-plan', ...planCommand(await f.plan('A')) };
  await writeFile(join(f.runRoot, 'exit-before-score'), '');
  const accepted = await api.post(command);
  await waitForFile(join(f.runRoot, 'score-exited'));
  if (f.jobs.available) await once(f.jobs.worker, 'exit');
  assert.equal(f.jobs.available, false);
  const existing = f.jobs.plans(f.roundId);
  assert.deepEqual(await api.post(command), accepted);
  assert.equal((await api.post({ ...unused, requestId: command.requestId }, 409)).code, 'conflict');
  assert.equal((await api.post(unused, 503)).code, 'evaluation_unavailable');
  assert.deepEqual(f.jobs.plans(f.roundId), existing);
  assert.deepEqual(f.jobs.executions(f.batchId).map(e => e.strategy), ['B']);
  assert.deepEqual(await executionApi(f, await f.restart()).post(command), accepted);
});

test('a multi-batch plan keeps one receipt per command and replays it offline', async t => {
  const f = await planFixture(t);
  const tail = await f.allocate();
  const { jobs, batchId, roundId, runRoot } = f;
  const api = executionApi(f);
  const preview = await f.plan('A');
  assert.deepEqual(preview.rows.map(row => [row.batchId, row.action]), [[batchId, 'create'], [tail, 'create']]);
  const first = readPlan(jobs.batchPath(batchId)).questions[0].question_id;
  // Keep the worker alive through both pause receipts. The crash fixture can
  // otherwise exit before the first pause whenever the shuffle starts with #37.
  await writeFile(join(runRoot, 'hold-' + first), '');
  const confirm = { action: 'confirm-plan', ...planCommand(preview) };
  const pause = { action: 'pause-plan', requestId: randomUUID(), roundId, planId: preview.previewId };
  const db = new DatabaseSync(join(runRoot, 'control.sqlite'), { readOnly: true });
  try {
    const receipts = () => db.prepare(`SELECT r.id, r.input, r.job_id AS jobId, j.action
      FROM receipts r JOIN jobs j ON j.id = r.job_id ORDER BY r.rowid`).all();
    const before = receipts();
    const accepted = await api.post(confirm);
    const [plan] = jobs.plans(roundId);
    assert.deepEqual(plan.items.map(item => item.batchId), [batchId, tail]);
    assert.deepEqual(await api.post(confirm), accepted);
    const afterConfirm = receipts();
    assert.deepEqual(afterConfirm.slice(0, before.length), before);
    assert.deepEqual(afterConfirm.slice(before.length).map(row => [row.id, row.jobId, row.action]),
      [[confirm.requestId, plan.items[0].jobId, 'start']]);

    await waitForFile(join(runRoot, 'entered-' + first));
    const paused = await api.post(pause);
    assert.deepEqual(await api.post(pause), paused);
    assert.equal(jobs.job(plan.items[1].jobId).state, 'paused');
    const afterPause = receipts();
    assert.deepEqual(afterPause.slice(0, afterConfirm.length), afterConfirm);
    assert.deepEqual(afterPause.slice(afterConfirm.length).map(row => [row.id, row.jobId, row.action]),
      [[pause.requestId, jobs.executions(batchId)[0].latest_job, 'pause']]);

    await jobs.worker.terminate();
    await writeFile(join(runRoot, 'release-' + first), '');
    assert.deepEqual(await api.post(confirm), accepted);
    assert.deepEqual(await api.post(pause), paused);
    assert.equal((await api.post({ ...confirm, continueIds: [plan.items[0].executionId] }, 409)).code, 'conflict');
    assert.equal((await api.post({ ...pause, planId: randomUUID() }, 409)).code, 'conflict');
    assert.deepEqual(receipts(), afterPause);
    assert.deepEqual(await f.calls(), ['entered-' + first]);
  } finally { db.close(); }
});

test('queued execution refuses a redirected question directory even when checkpoint contents match', async t => {
  const f = await planFixture(t);
  const { jobs, batchId, runRoot, roundId } = f;
  const b = await prepareStrategy(jobs, batchId, await nativePreview(f, batchId));
  const id = readPlan(jobs.batchPath(b.id)).questions[0].question_id;
  await writeFile(join(runRoot, 'hold-' + id), '');
  await jobs.confirmPlan(planCommand(await f.plan('A', 'B')));
  await waitForFile(join(runRoot, 'entered-' + id));
  const [first, queued] = jobs.plans(roundId)[0].items;
  const question = join(jobs.batchPath(b.id), 'questions', String(id));
  const held = join(f.directory, 'original-question');
  await rename(question, held);
  await symlink(held, question, 'junction');
  await writeFile(join(runRoot, 'release-' + id), '');
  assert.equal((await settled(jobs, first.jobId)).state, 'completed');
  assert.equal((await settled(jobs, queued.jobId)).state, 'failed');
  assert.deepEqual(await readdir(join(held, 'attempts')), []);
  assert.equal(await readFile(join(runRoot, 'entered-' + id), 'utf8'), '1');
  await rm(question);
  await rename(held, question);
  await jobs.confirmPlan(planCommand(await f.plan('B'), b.id));
  assert.equal((await settled(jobs, jobs.plans(roundId)[0].items[0].jobId)).state, 'completed');
  assert.equal(await readFile(join(runRoot, 'entered-' + id), 'utf8'), '11');
});

test('shared round reports project counts without sending historical plan checkpoints through the host', async t => {
  const f = await planFixture(t);
  const { jobs, roundId, batchId } = f;
  await prepareStrategy(jobs, batchId);
  const preview = await f.plan('A');
  await jobs.confirmPlan(planCommand(preview));
  const [item] = jobs.plans(roundId)[0].items;
  assert.equal((await settled(jobs, item.jobId)).state, 'completed');
  const db = new DatabaseSync(join(f.runRoot, 'control.sqlite'));
  const stored = JSON.parse(db.prepare('SELECT input FROM jobs WHERE id=?').get(item.jobId).input);
  // A large private map must stay out of the host projection and sharing key.
  stored.schedule.checkpoints.synthetic = 'SENTINEL'.repeat(65536);
  db.prepare('UPDATE jobs SET input=? WHERE id=?').run(JSON.stringify(stored), item.jobId);
  db.close();
  const { BatchReportReader } = await import('../packages/semantic-plugin/src/evaluation-host.ts');
  const reports = new BatchReportReader();
  const read = reports.read.bind(reports);
  const work = new Set();
  let hostScans = 0;
  const plans = jobs.plans.bind(jobs);
  jobs.plans = (...args) => { hostScans++; return plans(...args); };
  reports.read = (input, ...args) => {
    assert.equal(Object.hasOwn(input, 'plans'), false);
    assert.doesNotMatch(JSON.stringify(input), /checkpoints|SENTINEL/);
    const promise = read(input, ...args);
    work.add(promise);
    return promise;
  };
  const reader = new EvaluationReader(f.file, jobs, reports);
  const fetch = async () => {
    const response = await reader.fetch(new Request('http://localhost/evaluation?view=round-overview&resultId=' + roundId));
    assert.equal(response.status, 200);
    const value = await response.json();
    assert.doesNotMatch(JSON.stringify(value), /checkpoints|SENTINEL|\.sqlite/);
    return value;
  };
  const [a, b] = await Promise.all([fetch(), fetch()]);
  assert.equal(work.size, 1);
  assert.equal(hostScans, 0);
  assert.deepEqual(a, b);
  assert.deepEqual(a.plans[0].items.map(i => [i.state, i.answers, i.awaiting]), [['completed', 1, 0]]);
  await fetch();
  assert.equal(work.size, 2);
});

test('execution refuses to publish to an attempt directory changed during answering', async t => {
  const f = await planFixture(t);
  const { jobs, runRoot, batchId, roundId } = f;
  const a = await prepareStrategy(jobs, batchId);
  const id = readPlan(jobs.batchPath(a.id)).questions[0].question_id;
  const directory = join(jobs.batchPath(a.id), 'questions', String(id));
  const path = join(directory, 'attempts', '1');
  const held = join(f.directory, 'held-attempt');
  await writeFile(join(runRoot, 'hold-' + id), '');
  await jobs.confirmPlan(planCommand(await f.plan('A')));
  await waitForFile(join(runRoot, 'entered-' + id));
  await rename(path, held);
  await symlink(held, path, 'junction');
  await writeFile(join(runRoot, 'release-' + id), '');
  const [item] = jobs.plans(roundId)[0].items;
  assert.equal((await settled(jobs, item.jobId)).state, 'failed');
  assert.deepEqual(await readdir(held), ['start.json']);
  await assert.rejects(access(join(directory, 'answer.json')));
  await rm(path);
  await rename(held, path);
  assert.equal((await f.plan('A')).rows[0].action, 'resume');
});

test('unrelated round inputs never enter the selected progress or pause query', async t => {
  const f = await planFixture(t, undefined, 2);
  const other = await f.allocate();
  const previous = await prepareStrategy(f.jobs, other);
  const db = new DatabaseSync(join(f.runRoot, 'control.sqlite'));
  db.prepare("INSERT INTO jobs(id,batch_id,action,state,input) VALUES (?,?,'resume','failed','{')").run(randomUUID(), previous.id);
  db.close();
  assert.deepEqual(f.jobs.plans(f.roundId), []);
  const id = readPlan(f.jobs.batchPath(f.batchId)).questions[0].question_id;
  await writeFile(join(f.runRoot, 'hold-' + id), '');
  const receipt = await f.jobs.confirmPlan(planCommand(await f.plan('A')));
  await waitForFile(join(f.runRoot, 'entered-' + id));
  const api = executionApi(f);
  const result = await api.get({ view: 'round-overview', resultId: f.roundId });
  assert.equal(result.plans.length, 1);
  await api.post({ action: 'pause-plan', ...receipt });
  await writeFile(join(f.runRoot, 'release-' + id), '');
  assert.equal((await settled(f.jobs, result.plans[0].items[0].jobId)).state, 'paused');
});

test('manual and planned resumes refuse a partial restore for saved or already counted questions', async t => {
  const f = await planFixture(t, undefined, 2);
  const { jobs, runRoot, batchId } = f;
  const a = await prepareStrategy(jobs, batchId);
  const [first, second] = readPlan(jobs.batchPath(a.id)).questions.map(q => q.question_id);
  await writeFile(join(runRoot, 'failure-' + second), '');
  await settled(jobs, jobs.change('start', a.id, a.revision, randomUUID()).jobId);
  await rm(join(runRoot, 'failure-' + second));
  const run = jobs.batchPath(a.id);
  const dir = join(run, 'questions', String(first));
  const api = executionApi(f);
  const resume = async () => {
    const receipt = await api.post({ action: 'resume', batchId, executionId: a.id,
      expectedRevision: jobs.executions(batchId)[0].revision });
    return settled(jobs, receipt.jobId);
  };
  const refuse = async () => {
    assert.equal((await f.plan('A')).rows[0].action, 'blocked');
    assert.equal((await resume()).state, 'failed');
    assert.equal(await readFile(join(runRoot, 'entered-' + first), 'utf8'), '1');
    assert.equal(await readFile(join(runRoot, 'entered-' + second), 'utf8'), '1');
  };
  await rename(join(dir, 'score'), join(dir, 'held'));
  await refuse();
  await assert.rejects(access(join(dir, 'score')));
  await rename(join(dir, 'held'), join(dir, 'score'));
  const receipt = join(run, 'predictions', first + '.json');
  await rename(dir, dir + '.original');
  await mkdir(join(dir, 'attempts'), { recursive: true });
  await refuse();
  // Existing new-format stores may predate the extra receipt. The sampled
  // grade ledger must still prevent re-answering a previously scored question.
  await rename(receipt, receipt + '.held');
  await refuse();
  await rename(receipt + '.held', receipt);
  await rename(dir, dir + '.empty');
  await rename(dir + '.original', dir);
  assert.equal((await resume()).state, 'completed');
  assert.deepEqual(await readdir(join(dir, 'attempts')), ['1']);
  assert.equal(await readFile(join(runRoot, 'entered-' + first), 'utf8'), '1');
});
