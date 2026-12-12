import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { access, appendFile, chmod, cp, mkdir, readFile, readdir, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createBatch, createExecution, planDigest, readBatch, readPlan, runBatch, savedPredictionIds } from '../packages/semantic-eval/src/batch.ts';
import { identifyAnswerContainer, localAnswerImage, retireAnswerContainer } from '../packages/semantic-eval/src/container.ts';
import { isMainThread } from 'node:worker_threads';
import { managedEvaluationConfig } from '../packages/semantic-plugin/src/evaluation-config.ts';
import { EvaluationJobs } from '../packages/semantic-plugin/src/evaluation-jobs.ts';
import { EvaluationReader } from '../packages/semantic-plugin/src/evaluation-host.ts';
import { EvaluationControl } from '../packages/semantic-plugin/src/evaluation-control.ts';
import { EvaluationRounds, roundScope } from '../packages/semantic-plugin/src/evaluation-rounds.ts';
import { birdFixture, fixtureAnswer } from './support/bird-evaluation-fixture.mjs';

async function fixture(t, synthetic = false, prepareModel = model => model) {
  let jobs;
  t.after(() => jobs?.close());
  const source = await birdFixture(t);
  const dataset = JSON.parse(await readFile(source.dataset, 'utf8'));
  dataset[1].db_id = 'db1';
  await writeFile(source.dataset, JSON.stringify(dataset));
  const file = join(source.directory, 'config.json');
  const runRoot = join(source.directory, 'managed');
  const config = { version: 1, runRoot, legacyBatches: [],
    datasets: [{ id: 'dev', label: 'BIRD Dev', datasetFile: source.dataset, dbRoot: source.dbRoot }],
    models: [{ ...source.model, id: 'fixture', label: 'Fixture' }] };
  const save = () => writeFile(file, JSON.stringify(config));
  await save();
  const exists = (name) => access(join(runRoot, name)).then(() => true, () => false);
  const dshModels = {
    async prepare(model) {
      if (await exists('model-unavailable')) throw new Error('Synthetic model unavailable');
      return { model: prepareModel(model) };
    },
    async answer({ paths, question }, _model, _identity, signal) {
      assert.equal(isMainThread, true);
      if (await exists('model-unavailable')) assert.fail('An offline operation requested the model');
      const id = Number(question.match(/\d+$/u)[0]);
      await appendFile(join(runRoot, 'entered-' + id), '1');
      if (await exists('exit-during-answer')) {
        if (!signal.aborted) await once(signal, 'abort');
        await writeFile(join(runRoot, 'answer-cancelled'), '');
        return { status: 'host_error', code: 'process_interrupted', evidence: {} };
      }
      if (await exists('hold-' + id)) {
        for (let i = 0; i < 250 && !await exists('release-' + id); i++) await setTimeout(25);
      }
      if (await exists('failure-' + id)) return { status: 'model_error', code: 'RATE_LIMIT', evidence: {} };
      if (await exists('version-timeout')) return { status: 'host_error', code: 'snapshot_version_timeout',
        evidence: { snapshot_check: { command: 'version', attempts: 2, timed_out: true, elapsed_ms: 16251 } } };
      if (await exists('invalid-submission-' + id)) return { status: 'completed', text: 'Invalid final submission', evidence: {} };
      const wrong = await exists('wrong-database-' + id);
      const database = paths.find(({ path }) => path.startsWith(id === 37 && !wrong ? 'db0/' : 'db1/'));
      const args = { database_id: database.id, sql: 'SELECT value FROM sample' };
      return { status: 'completed', text: JSON.stringify(args), submission: args, evidence: {
        tool_calls: [{ name: 'query_sqlite', call_id: 'synthetic', status: 'completed', arguments: args }],
      } };
    },
  };
  const restart = async () => {
    await jobs?.close();
    jobs = new EvaluationJobs(file, source.directory, {
      dshModels,
      ...(synthetic && { worker: new URL('./support/bird-evaluation-worker.mjs', import.meta.url) }),
    });
    await jobs.ready;
    return jobs;
  };
  await restart();
  const preview = (questionIds = [37, 1]) => jobs.preview({ datasetId: 'dev', modelId: 'fixture', questionIds });
  return { ...source, runRoot, jobs, preview, config, file, save, restart };
}

async function frozen(fixture, questionIds) {
  const { jobs, preview } = fixture;
  const { previewId } = await preview(questionIds);
  const create = jobs.create(previewId, randomUUID());
  assert.equal((await settled(jobs, create.jobId)).state, 'completed');
  return jobs.batches()[0];
}

async function nativeTicket(f, batchId, jobs = f.jobs) {
  const dir = join(f.dbRoot, 'db0', 'database_description');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'sample.csv'), 'original_column_name,column_name,column_description,data_format,value_description\nvalue,,synthetic,,');
  const { previewId } = await jobs.previewDescriptions(batchId, jobs.batchPath(batchId));
  return { strategy: 'B', previewId };
}

async function prepareStrategy(jobs, batchId, selection = { strategy: 'A' }) {
  const original = jobs.batchPath(batchId);
  const receipt = await jobs.addExecution(batchId, randomUUID(), () => ({ original, plan: readPlan(original) }), selection);
  const job = await settled(jobs, receipt.jobId);
  assert.equal(job.state, 'completed', JSON.stringify(job));
  return jobs.executions(batchId).find(row => row.id === receipt.executionId);
}

async function prepared(f, ids) {
  return prepareStrategy(f.jobs, (await frozen(f, ids)).id);
}

async function runStrategy(jobs, batchId, selection) {
  const execution = await prepareStrategy(jobs, batchId, selection);
  const start = jobs.change('start', execution.id, execution.revision, randomUUID());
  assert.equal((await settled(jobs, start.jobId)).state, 'completed');
  return execution.id;
}

async function waitForFile(path) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await access(path).then(() => true, () => false)) return;
    await setTimeout(25);
  }
  assert.fail('Missing fixture checkpoint: ' + path);
}

async function settled(jobs, jobId) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const job = jobs.job(jobId);
    if (job && !['queued', 'running'].includes(job.state)) return job;
    await setTimeout(50);
  }
  assert.fail('Background evaluation did not settle');
}

function executionApi(f, jobs = f.jobs) {
  const reader = new EvaluationReader(f.file, jobs);
  const url = 'http://localhost/evaluation';
  async function result(response, status) {
    const data = await (await response).json();
    assert.equal((await response).status, status, JSON.stringify(data));
    assert.doesNotMatch(JSON.stringify(data), /private evidence|dev\.json|fixture-image|SENTINEL/u);
    return data;
  }
  return {
    get: (params, status = 200) => result(reader.fetch(new Request(url + '?' + new URLSearchParams(params))), status),
    post: (body, status = 202) => result(reader.operate(new Request(url, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId: randomUUID(), ...body }),
    })), status),
  };
}

test('P0 sampled strategies reject changed DSH settings before publication and answering, but fixed batches use the current route', async t => {
  let maxTokens = 512;
  let afterResolve;
  const f = await fixture(t, true, model => {
    const resolved = { ...model, maxTokens };
    afterResolve?.();
    return resolved;
  });
  const { jobs, runRoot } = f;
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const { get, post } = executionApi(f);
  const fixed = await frozen(f);
  const sample = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
  await settled(jobs, sample.jobId);
  const { batchId } = sample;
  const roundId = jobs.roundId(batchId);
  const basic = { action: 'add-execution', batchId, strategy: 'A' };
  const ticket = await nativeTicket(f, batchId);
  const native = { action: 'add-execution', batchId, ...ticket };
  maxTokens = 4096;
  assert.equal((await jobs.sampling(pair)).current, undefined);
  assert.equal((await post(basic, 409)).code, 'round_model_mismatch');
  assert.equal((await post(native, 409)).code, 'round_model_mismatch');
  await assert.rejects(jobs.previewDescriptions(batchId, jobs.batchPath(batchId)), { code: 'round_model_mismatch' });
  assert.deepEqual(jobs.executions(batchId), []);
  const fixedExecution = await prepareStrategy(jobs, fixed.id);
  assert.equal(readPlan(jobs.batchPath(fixedExecution.id)).model.maxTokens, 4096);
  // Change only after accepting B's preview, then again during the publication of an A run.
  for (const command of [native, basic]) {
    maxTokens = 512;
    let resolves = 0;
    afterResolve = () => { if (++resolves === 2) maxTokens = 4096; };
    const accepted = await post(command);
    const failed = await settled(jobs, accepted.jobId);
    afterResolve = undefined;
    assert.equal(failed.code, 'round_model_mismatch', JSON.stringify(failed));
    await assert.rejects(access(jobs.batchPath(accepted.executionId)), { code: 'ENOENT' });
  }
  assert.deepEqual(jobs.round(roundId).graded, { A: 0, B: 0 });
  assert.deepEqual((await get({ view: 'executions', batchId })).availableStrategies, ['A', 'B']);
  maxTokens = 512;
  const a = await prepareStrategy(jobs, batchId);
  const b = await prepareStrategy(jobs, batchId, ticket);
  for (const run of [a, b]) {
    maxTokens = 4096;
    const start = jobs.change('start', run.id, run.revision, randomUUID());
    const blocked = await settled(jobs, start.jobId);
    assert.equal(blocked.code, 'round_model_mismatch');
    assert.match(blocked.message, /轮次/);
    assert.deepEqual(savedPredictionIds(jobs.batchPath(run.id)), []);
  }
  assert.equal((await readdir(runRoot)).some(name => name.startsWith('entered-')), false);
  assert.deepEqual(jobs.round(roundId).graded, { A: 0, B: 0 });
  maxTokens = 512;
  for (const run of jobs.executions(batchId).filter(row => row.state === 'blocked')) {
    const resumed = jobs.change('resume', run.id, run.revision, randomUUID());
    assert.equal((await settled(jobs, resumed.jobId)).state, 'completed');
  }
  assert.deepEqual(jobs.round(roundId).graded, { A: 2, B: 2 });
});

test('P0 an inaccessible parent cannot release a published strategy during recovery', async t => {
  const f = await fixture(t, true);
  const { id: batchId } = await frozen(f);
  const execution = await prepareStrategy(f.jobs, batchId);
  const original = f.jobs.batchPath(batchId);
  const run = f.jobs.batchPath(execution.id);
  const before = await readFile(join(run, 'batch.json'));
  const db = new DatabaseSync(join(f.runRoot, 'control.sqlite'));
  db.prepare("UPDATE jobs SET state = 'running' WHERE id = ?").run(execution.latest_job);
  db.prepare("UPDATE batches SET state = 'preparing' WHERE id = ?").run(execution.id);
  db.close();
  await rename(original, original + '.held');
  const jobs = await f.restart();
  await rename(original + '.held', original);
  const { get, post } = executionApi(f, jobs);
  const list = await get({ view: 'executions', batchId });
  assert.deepEqual(list.availableStrategies, ['B']);
  assert.deepEqual(list.executions.map(e => [e.executionId, e.controlState]), [[execution.id, 'blocked']]);
  assert.equal((await post({ action: 'add-execution', batchId, strategy: 'A' }, 409)).code, 'strategy_exists');
  assert.equal((await readdir(f.runRoot)).some(name => name.startsWith('entered-')), false);
  const resumed = await post({ action: 'resume', batchId, executionId: execution.id, expectedRevision: list.executions[0].revision });
  assert.equal((await settled(jobs, resumed.jobId)).state, 'completed');
  assert.deepEqual(await readFile(join(run, 'batch.json')), before);
  assert.equal(jobs.executions(batchId).length, 1);
});

for (const firstRead of ['sampling', 'results', 'result']) {
  test('P0 ' + firstRead + ' reconciles a missing grade after the parent returns without a restart or model', async t => {
    const f = await fixture(t, true);
    const pair = { datasetId: 'dev', modelId: 'fixture' };
    const sample = await f.jobs.sampleConfirm((await f.jobs.samplePreview(pair)).previewId, randomUUID());
    await settled(f.jobs, sample.jobId);
    const { batchId } = sample;
    const executionId = await runStrategy(f.jobs, batchId);
    const original = f.jobs.batchPath(batchId);
    const run = f.jobs.batchPath(executionId);
    const roundId = f.jobs.roundId(batchId);
    const last = readPlan(run).questions.at(-1).question_id;
    const saved = () => Promise.all(['answer.json', 'score/results.json'].map(file => readFile(join(run, 'questions', String(last), file))));
    const before = await saved();
    const db = new DatabaseSync(join(f.runRoot, 'control.sqlite'));
    db.prepare('DELETE FROM sample_grades WHERE execution_id = ? AND question_id = ?').run(executionId, last);
    db.prepare("UPDATE jobs SET state = 'running' WHERE id = ?").run(f.jobs.executions(batchId)[0].latest_job);
    db.prepare("UPDATE batches SET state = 'running' WHERE id = ?").run(executionId);
    db.close();
    await rename(original, original + '.held');
    const jobs = await f.restart();
    const { get } = executionApi(f, jobs);
    assert.equal((await jobs.sampling(pair)).current.graded.A, 1);
    await rename(original + '.held', original);
    const query = { view: 'result', resultId: roundId };
    if (firstRead === 'sampling') assert.equal((await jobs.sampling(pair)).current.graded.A, 2);
    if (firstRead === 'result') assert.equal((await get(query)).summary.graded, 2);
    if (firstRead === 'results') assert.equal((await get({ view: 'results' })).completed.length, 1);
    assert.deepEqual(jobs.round(roundId).graded, { A: 2, B: 0 });
    assert.equal((await get({ view: 'results' })).completed[0].resultId, roundId);
    assert.equal((await get(query)).summary.graded, 2);
    assert.equal((await jobs.sampling(pair)).current.graded.A, 2);
    assert.deepEqual(await saved(), before);
    for (const id of f.ids) assert.equal(await readFile(join(f.runRoot, 'entered-' + id), 'utf8'), '1');
  });
}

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
  for (const view of ['result', 'result-regrade']) {
    const result = await get({ view, resultId });
    assert.deepEqual(result.allocations, [{ batchId: first, questionIds: ids(first) }]);
    assert.equal(result.assigned, 1);
    assert.equal(result.summary, undefined);
    assert.equal(result.strategy, undefined);
    assert.equal(result.total, 2);
  }
  await get({ view: 'result', resultId, strategy: 'A' }, 404);
  const second = await generate();
  const full = await get({ view: 'result', resultId });
  assert.deepEqual(full.allocations.map(batch => batch.questionIds), [ids(first), ids(second)]);
  assert.equal(full.assigned, 2);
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

test('P0 a warm catalog rechecks plan availability without losing an earlier completed result', async t => {
  const f = await fixture(t, true);
  const { jobs } = f;
  const { get } = executionApi(f);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const rounds = [];
  for (let i = 0; i < 2; i++) {
    const sample = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
    await settled(jobs, sample.jobId);
    const id = await runStrategy(jobs, sample.batchId);
    rounds.push({ id: jobs.roundId(sample.batchId), path: join(jobs.batchPath(id), 'batch.json') });
  }
  const [earlier, latest] = rounds;
  const catalog = async () => (await get({ view: 'results' })).completed;
  assert.equal((await catalog())[0].resultId, latest.id);
  await rename(latest.path, latest.path + '.held');
  const degraded = await catalog();
  assert.equal(degraded.find(row => !row.unavailable).resultId, earlier.id);
  assert.equal(degraded.find(row => row.resultId === latest.id).unavailable, true);
  await get({ view: 'result', resultId: latest.id }, 422);
  await rename(latest.path + '.held', latest.path);
  assert.equal((await catalog()).find(row => !row.unavailable).resultId, latest.id);
  assert.equal((await get({ view: 'result', resultId: latest.id })).summary.graded, 2);
});

test('P0 legacy links still resolve to A after adding new A and B batches to an old round', async t => {
  const f = await fixture(t, true);
  const { jobs } = f;
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  jobs.setBatchSize(pair, 1);
  const generate = async () => {
    const receipt = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
    await settled(jobs, receipt.jobId);
    return receipt.batchId;
  };
  const batchId = await generate();
  const path = jobs.batchPath(batchId);
  const inputs = readPlan(path);
  const db = new DatabaseSync(join(f.runRoot, 'control.sqlite'));
  db.prepare("UPDATE batches SET frozen_digest = NULL, state = 'ready' WHERE id = ?").run(batchId);
  db.close();
  const { prompt, promptVersion } = await import('../packages/semantic-eval/src/model-gateway.ts');
  const { scorer } = await import('../packages/semantic-eval/src/run.ts');
  await writeFile(join(path, 'batch.json'), JSON.stringify({ ...inputs, kind: undefined, image: f.image,
    prompt: { version: promptVersion, text: prompt }, scorer }));
  await mkdir(join(path, 'questions', String(inputs.questions[0].question_id), 'attempts'), { recursive: true });
  const first = jobs.change('start', batchId, jobs.batches()[0].revision, randomUUID());
  assert.equal((await settled(jobs, first.jobId)).state, 'completed');
  const { get, post } = executionApi(f);
  const resultId = jobs.roundId(batchId);
  assert.equal((await get({ view: 'result', resultId })).summary.graded, 1);
  const next = await generate();
  const a = await runStrategy(jobs, next);
  const b = await runStrategy(jobs, next, await nativeTicket(f, next));
  for (const [parent, id] of [[batchId, batchId], [next, a], [next, b]]) {
    const receipt = await post({ action: 'regrade', batchId: parent, executionId: id });
    assert.equal((await settled(jobs, receipt.jobId)).state, 'completed');
  }
  for (const view of ['result', 'result-regrade']) {
    const report = await get({ view, resultId });
    assert.equal(report.strategy, 'A');
    assert.deepEqual(report.rows.map(row => row.executionId), [batchId, a]);
    assert.deepEqual((await get({ view, resultId, strategy: 'A' })).rows, report.rows);
    assert.deepEqual((await get({ view, resultId, strategy: 'B' })).rows.map(row => row.executionId), [b]);
  }
});

test('B preflight and confirmation bind a registered source, reject stale versions and preserve the original round', async t => {
  const f = await fixture(t, true);
  const { jobs, dbRoot, runRoot } = f;
  const { get, post } = executionApi(f);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const sample = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
  const { batchId } = sample;
  assert.equal((await settled(jobs, sample.jobId)).state, 'completed');
  const before = (await jobs.sampling(pair)).current;
  const inspect = { action: 'preview-descriptions', batchId, requestId: undefined };
  const add = previewId => ({ action: 'add-execution', batchId, strategy: 'B', previewId });
  await post({ ...inspect, dbRoot }, 400);
  await post({ ...add('bad'), path: dbRoot }, 400);
  const empty = await post(inspect, 200);
  assert.deepEqual(empty.coverage.columns, [0, 11]);
  assert.equal((await post(add(empty.previewId), 422)).code, 'material_empty');
  await post({ action: 'create', previewId: empty.previewId }, 400);
  const source = join(dbRoot, 'db0', 'database_description');
  await mkdir(source);
  const csv = text => writeFile(join(source, 'sample.csv'),
    'original_column_name,column_name,column_description,data_format,value_description\nvalue,,' + text + ',,');
  await csv('first');
  const old = await post(inspect, 200);
  await csv('second');
  assert.equal((await post(add(old.previewId), 409)).code, 'material_stale');
  assert.equal(jobs.executions(batchId).length, 0);
  const current = await post(inspect, 200);
  assert.notEqual(current.version, old.version);
  assert.deepEqual(current.coverage.columns, [1, 11]);
  assert.equal(current.conditions.strategy, 'B');
  const command = { ...add(current.previewId), requestId: randomUUID() };
  const created = await post(command);
  assert.equal((await settled(jobs, created.jobId)).state, 'completed');
  await csv('third');
  const restarted = await f.restart();
  const api = executionApi(f, restarted);
  assert.equal((await api.post(command)).jobId, created.jobId);
  const list = (await api.get({ view: 'executions', batchId })).executions;
  assert.deepEqual(list.map(e => e.conditions.materialVersion), [current.version]);
  assert.equal(list[0].controlState, 'ready');
  await assert.rejects(access(join(runRoot, 'entered-37')), { code: 'ENOENT' });
  const material = join(runRoot, 'descriptions', current.version, 'material.json');
  await chmod(material, 0o600);
  await writeFile(material, '{}');
  const started = await api.post({ action: 'start', batchId, executionId: created.executionId, expectedRevision: list[0].revision });
  assert.equal((await settled(restarted, started.jobId)).code, 'material_mismatch');
  await assert.rejects(access(join(runRoot, 'entered-37')), { code: 'ENOENT' });
  assert.deepEqual((await restarted.sampling(pair)).current, before);
});

test('sampled B runs alone, then A uses the same inputs without sharing grades, controls or evidence', async t => {
  const f = await fixture(t, true);
  const { jobs, runRoot } = f;
  const { get, post } = executionApi(f);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const sample = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
  const { batchId } = sample;
  assert.equal((await settled(jobs, sample.jobId)).state, 'completed');
  const { current } = await jobs.sampling(pair);
  assert.deepEqual((await get({ view: 'executions', batchId })).executions, []);
  assert.equal(sample.executionId, undefined);
  await post({ action: 'add-execution', batchId }, 400);
  await post({ action: 'start', batchId, expectedRevision: jobs.batches()[0].revision }, 409);
  await get({ view: 'report', batchId }, 409);
  const create = { action: 'add-execution', batchId, requestId: randomUUID(), ...await nativeTicket(f, batchId) };
  const [first, replay] = await Promise.all([post(create), post(create)]);
  assert.equal(first.jobId, replay.jobId);
  assert.equal((await settled(jobs, first.jobId)).state, 'completed');
  await post({ ...create, requestId: randomUUID() }, 409);
  const list = (await get({ view: 'executions', batchId })).executions;
  assert.deepEqual(list.map(e => e.conditions.strategy), ['B']);
  assert.equal(jobs.batches().length, 1);
  assert.equal((await get({ view: 'batches' })).batches.length, 1);
  const target = { batchId, executionId: first.executionId };
  const ids = readPlan(jobs.batchPath(batchId)).questions.map(q => q.question_id);
  await writeFile(join(runRoot, 'hold-' + ids[0]), '');
  await writeFile(join(runRoot, 'wrong-database-37'), '');
  const start = { action: 'start', ...target, expectedRevision: list[0].revision };
  const started = await post(start);
  await post(start, 409);
  await waitForFile(join(runRoot, 'entered-' + ids[0]));
  const running = jobs.executions(batchId)[0];
  assert.equal(running.active_question, ids[0]);
  await post({ action: 'pause', ...target, expectedRevision: running.revision });
  await writeFile(join(runRoot, 'release-' + ids[0]), '');
  assert.equal((await settled(jobs, started.jobId)).state, 'paused');
  assert.equal((await get({ view: 'report', ...target })).summary.graded, 1);
  const resumed = await post({ action: 'resume', ...target, expectedRevision: jobs.executions(batchId)[0].revision });
  assert.equal((await settled(jobs, resumed.jobId)).state, 'completed');
  const scope = { view: 'result', resultId: current.roundId, strategy: 'B' };
  const original = await get(scope);
  assert.deepEqual(original.summary.endToEnd, { numerator: 1, denominator: 2 });
  assert.ok(original.rows.every(row => row.executionId === first.executionId && row.batchId === batchId));
  assert.deepEqual(jobs.round(current.roundId).graded, { A: 0, B: 2 });
  assert.deepEqual(jobs.executions(batchId).map(row => row.strategy), ['B']);
  await rm(join(runRoot, 'wrong-database-37'));
  const second = await runStrategy(jobs, batchId);
  const a = readPlan(jobs.batchPath(second)), b = readPlan(jobs.batchPath(first.executionId));
  assert.deepEqual(a.questions, b.questions);
  assert.deepEqual(a.snapshot, b.snapshot);
  assert.equal(a.snapshot_id, b.snapshot_id);
  assert.notEqual(a.prompt.version, b.prompt.version);
  const compare = { view: 'compare', batchId, left: second, right: first.executionId, basis: 'current' };
  const compared = await get(compare);
  assert.equal(compared.paired, 2);
  assert.equal(compared.net, -1);
  assert.equal((await get({ view: 'question', ...target, questionId: 37 })).question.predictedDb, 'db1');
  assert.equal((await get({ view: 'question', batchId, executionId: second, questionId: 37 })).question.predictedDb, 'db0');
  const regrade = await post({ action: 'regrade', ...target });
  assert.equal((await settled(jobs, regrade.jobId)).state, 'completed');
  assert.equal((await get({ view: 'regrade', jobId: regrade.jobId })).executionId, first.executionId);
  assert.equal((await get({ ...scope, view: 'result-regrade', strategy: 'A' })).rows.length, 0);
  assert.equal((await get({ ...scope, view: 'result-regrade' })).rows.length, 2);
  assert.deepEqual((await get({ ...scope, strategy: 'A' })).summary.endToEnd, { numerator: 2, denominator: 2 });
  await get({ view: 'result', resultId: current.roundId }, 400);
  assert.deepEqual((await get(scope)).rows, original.rows);
  assert.deepEqual((await jobs.sampling(pair)).current.graded, { A: 2, B: 2 });
  assert.equal((await jobs.samplePreview(pair)).startsRound, true);
  const extra = await frozen(f);
  await get({ ...compare, batchId: extra.id, left: extra.id }, 404);
  await post({ ...start, batchId: extra.id }, 404);
  await get({ view: 'report', batchId, executionId: '../other' }, 400);
  await get({ view: 'report', batchId: first.executionId }, 400);
  const reopened = await f.restart();
  assert.equal((await executionApi(f, reopened).post(create)).jobId, first.jobId);
  assert.deepEqual(reopened.executions(batchId).map(e => e.state), ['completed', 'completed']);
});

test('historical external registration with B survives source removal and resumes only the saved child prediction', async t => {
  const f = await fixture(t, true);
  const batchId = 'legacy-fixture';
  await createBatch({ ...f, model: { ...f.model, maxTokens: 1024 }, image: { ...f.image, id: 'sha256:' + 'b'.repeat(64) } });
  await runBatch(f.run, fixtureAnswer, { limit: 1 });
  f.config.legacyBatches.push({ id: batchId, path: f.run, label: 'CLI' });
  await f.save();
  await rm(f.dataset);
  const { get, post } = executionApi(f);
  const source = join(f.dbRoot, 'db0', 'database_description');
  await mkdir(source);
  await writeFile(join(source, 'sample.csv'), 'original_column_name,column_name,column_description,data_format,value_description\nvalue,,synthetic,,');
  const { previewId } = await f.jobs.previewDescriptions(batchId, f.run);
  const originalPath = join(f.run, 'batch.json');
  const original = await readFile(originalPath);
  const plan = JSON.parse(original);
  delete plan.prompt;
  await writeFile(originalPath, JSON.stringify(plan));
  assert.match((await get({ view: 'executions', batchId })).issue, /指令/u);
  assert.equal((await get({ view: 'report', batchId })).summary.graded, 1);
  await post({ action: 'add-execution', batchId, strategy: 'B', previewId }, 422);
  const missing = JSON.parse(original);
  delete missing.source;
  await writeFile(originalPath, JSON.stringify(missing));
  assert.match((await get({ view: 'executions', batchId })).issue, /来源/u);
  assert.equal((await get({ view: 'question', batchId, questionId: 37 })).result.ex, 1);
  await post({ action: 'add-execution', batchId, strategy: 'B', previewId }, 422);
  await writeFile(originalPath, original);
  const created = await post({ action: 'add-execution', batchId, strategy: 'B', previewId });
  const { executionId } = created;
  const ready = await settled(f.jobs, created.jobId);
  assert.equal(ready.state, 'completed');
  await writeFile(join(f.runRoot, 'exit-before-score'), '');
  const start = await post({ action: 'start', batchId, executionId, expectedRevision: ready.revision });
  await waitForFile(join(f.runRoot, 'score-exited'));
  await rm(join(f.runRoot, 'exit-before-score'));
  const jobs = await f.restart();
  const api = executionApi(f, jobs);
  assert.equal(jobs.job(start.jobId).state, 'interrupted');
  const resume = await api.post({ action: 'resume', batchId, executionId, expectedRevision: jobs.job(start.jobId).revision });
  assert.equal((await settled(jobs, resume.jobId)).state, 'completed');
  const { leftBatch, rightBatch } = await api.get({ view: 'compare', batchId, left: batchId, right: executionId, basis: 'current' });
  assert.equal(leftBatch.conditions.maxTokens, 1024);
  assert.equal(rightBatch.conditions.maxTokens, undefined);
  assert.notEqual(leftBatch.conditions.image, rightBatch.conditions.image);
  assert.ok(rightBatch.conditions.materialVersion);
  const child = readBatch(jobs.batchPath(executionId));
  assert.deepEqual(child.items[0].attempts.map(a => a.start.kind), ['answer', 'score']);
  assert.equal(await readFile(join(f.runRoot, 'entered-37'), 'utf8'), '1');
  assert.equal(readBatch(f.run).items[1].state, 'pending');
  assert.deepEqual(await readFile(originalPath), original);
});

test('strategy restart distinguishes interrupted creation from a published child and rejects changed bindings before answering', async t => {
  const f = await fixture(t, true);
  const { id: batchId } = await frozen(f);
  const { post } = executionApi(f);
  const create = { action: 'add-execution', batchId, strategy: 'A' };
  const published = await post({ ...create, ...await nativeTicket(f, batchId) });
  await settled(f.jobs, published.jobId);
  const interrupted = { ...create, requestId: randomUUID() };
  await writeFile(join(f.runRoot, 'exit-before-prepare'), '');
  const pending = await post(interrupted);
  await waitForFile(join(f.runRoot, 'prep-exited'));
  const db = new DatabaseSync(join(f.runRoot, 'control.sqlite'));
  db.prepare("UPDATE jobs SET state = 'running' WHERE id = ?").run(published.jobId);
  db.prepare("UPDATE batches SET state = 'preparing' WHERE id = ?").run(published.executionId);
  db.close();
  await rm(join(f.runRoot, 'exit-before-prepare'));
  const jobs = await f.restart();
  const api = executionApi(f, jobs);
  assert.equal((await api.post(interrupted)).jobId, pending.jobId);
  assert.deepEqual(jobs.executions(batchId).map(e => e.state), ['ready', 'prepare_failed']);
  const start = async job => {
    const receipt = await api.post({ action: 'start', batchId, executionId: job.executionId,
      expectedRevision: jobs.job(job.jobId).revision });
    return (await settled(jobs, receipt.jobId)).code;
  };
  const run = jobs.batchPath(published.executionId);
  const plan = readPlan(run);
  plan.questions.reverse();
  await writeFile(join(run, 'batch.json'), JSON.stringify(plan));
  assert.equal(await start(published), 'unverified_execution');
  await api.get({ view: 'report', batchId, executionId: published.executionId }, 422);
  const next = await api.post({ ...interrupted, requestId: randomUUID() });
  await settled(jobs, next.jobId);
  const database = join(f.runRoot, 'snapshots', plan.snapshot_id, 'databases', plan.snapshot[0].path);
  await chmod(database, 0o644);
  await appendFile(database, 'damage');
  assert.equal(await start(next), 'snapshot_mismatch');
  assert.equal((await readdir(f.runRoot)).some(name => name.startsWith('entered-')), false);
});

test('A/B corrections and identical attempt numbers stay bound to the selected execution', async t => {
  const f = await fixture(t, true);
  const { id: basic, batch_id: batchId } = await prepared(f, [37]);
  const { scoreAnswer } = await import('../packages/semantic-eval/src/single.ts');
  const { get, post } = executionApi(f);
  const child = await post({ action: 'add-execution', batchId, ...await nativeTicket(f, batchId) });
  await settled(f.jobs, child.jobId);
  const sessionIds = [];
  for (const id of [basic, child.executionId]) {
    const session = 'session-' + randomUUID();
    sessionIds.push(session);
    await runBatch(f.jobs.batchPath(id), async input => {
      const answer = fixtureAnswer(input, { sql: 'SELECT 99, value FROM sample' });
      Object.assign(answer.evidence, { session_id: session, dsh_session_archived: true });
      return answer;
    }, { score: (...args) => scoreAnswer(...args, 'bird-dev-set-ex-v1') });
  }
  const target = { batchId, executionId: child.executionId };
  const regrade = await post({ action: 'regrade', ...target, incorrectOnly: true });
  assert.equal((await settled(f.jobs, regrade.jobId)).state, 'completed');
  const left = await get({ view: 'question', batchId, executionId: basic, questionId: 37 });
  const right = await get({ view: 'question', ...target, questionId: 37 });
  assert.deepEqual([left.answer.sessionId, right.answer.sessionId], sessionIds);
  assert.deepEqual([left.result.ex, right.result.ex, right.question.birdEx], [0, 1, 0]);
  const compare = { view: 'compare', batchId, left: basic, right: child.executionId };
  assert.equal((await get({ ...compare, basis: 'current' })).paired, 0);
  assert.equal((await get({ ...compare, basis: 'bird' })).counts.neither, 1);
});

test('a snapshot preflight timeout blocks the batch with a specific message and allows resume', async t => {
  const f = await fixture(t, true);
  const batch = await prepared(f, [37, 1]);
  await writeFile(join(f.runRoot, 'version-timeout'), '');
  const started = f.jobs.change('start', batch.id, batch.revision, randomUUID());
  const failed = await settled(f.jobs, started.jobId);
  assert.equal(failed.code, 'snapshot_version_timeout');
  assert.match(failed.message, /docker version.*连续两次超时/u);
  assert.equal(f.jobs.executions(batch.batch_id)[0].state, 'blocked');
  const { items } = readBatch(f.jobs.batchPath(batch.id));
  assert.equal(items[0].attempts[0].end.evidence.snapshot_check.elapsed_ms, 16251);
  assert.equal(items[1].attempts.length, 0);
  await rm(join(f.runRoot, 'version-timeout'));
  const resumed = f.jobs.change('resume', batch.id, f.jobs.executions(batch.batch_id)[0].revision, randomUUID());
  assert.equal((await settled(f.jobs, resumed.jobId)).state, 'completed');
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
  assert.deepEqual(current.graded, { A: 0, B: 0 });
  assert.equal(current.latestBatch.planned, 1);
  assert.deepEqual(current.latestBatch.graded, { A: 0, B: 0 });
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
  assert.deepEqual(reopened.round(current.roundId).graded, { A: 0, B: 0 });
  assert.equal((await readdir(runRoot)).some(name => name.startsWith('entered-')), false);
  const newRound = await reopened.samplePreview(pair);
  assert.equal(newRound.startsRound, true);
  assert.equal(reopened.batches().length, 2);
  const renewed = await reopened.sampleConfirm(newRound.previewId, randomUUID());
  assert.equal((await settled(reopened, renewed.jobId)).state, 'completed');
  assert.notEqual((await reopened.sampling(pair)).current.roundId, current.roundId);
  assert.equal(reopened.round(current.roundId).assigned, 2);
  assert.deepEqual(reopened.round(current.roundId).graded, { A: 0, B: 0 });
  assert.equal((await readdir(runRoot)).some(name => name.startsWith('entered-')), false);
});

test('pausing a queued strategy does not pause the active one or consume its checkpoints', async t => {
  const f = await fixture(t, true);
  const { jobs, runRoot } = f;
  const { id: batchId } = await frozen(f, [37, 1]);
  const a = await prepareStrategy(jobs, batchId);
  const b = await prepareStrategy(jobs, batchId, await nativeTicket(f, batchId));
  const { post } = executionApi(f);
  const command = (action, execution) => post({ action, batchId, executionId: execution.id, expectedRevision: execution.revision });
  await writeFile(join(runRoot, 'hold-37'), '');
  const active = await command('start', b);
  await waitForFile(join(runRoot, 'entered-37'));
  const queued = await command('start', a);
  await command('pause', { id: a.id, revision: queued.revision });
  assert.equal(jobs.job(queued.jobId).state, 'paused');
  assert.deepEqual(jobs.executions(batchId).map(row => row.state), ['paused', 'running']);
  await writeFile(join(runRoot, 'release-37'), '');
  assert.equal((await settled(jobs, active.jobId)).state, 'completed');
  assert.deepEqual(savedPredictionIds(jobs.batchPath(a.id)), []);
  assert.deepEqual(savedPredictionIds(jobs.batchPath(b.id)), [37, 1]);
  const before = await readFile(join(jobs.batchPath(b.id), 'questions', '37', 'answer.json'));
  const resumed = await command('resume', jobs.executions(batchId)[0]);
  assert.equal((await settled(jobs, resumed.jobId)).state, 'completed');
  assert.deepEqual(await readFile(join(jobs.batchPath(b.id), 'questions', '37', 'answer.json')), before);
  assert.equal(await readFile(join(runRoot, 'entered-37'), 'utf8'), '11');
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
  assert.deepEqual(jobs.round(roundId).graded, { A: 0, B: 0 });
  assert.deepEqual((await get({ view: 'results' })).completed, []);
  const a = await runStrategy(jobs, first);
  const b = await runStrategy(jobs, second, await nativeTicket(f, second));
  assert.deepEqual(jobs.round(roundId).graded, { A: 1, B: 1 });
  const catalog = await get({ view: 'results' });
  assert.equal(catalog.completed.length, 0);
  assert.deepEqual(catalog.inProgress.map(item => item.strategy).sort(), ['A', 'B']);
  for (const [batchId, executionId, strategy] of [[first, a, 'A'], [second, b, 'B']]) {
    const job = await post({ action: 'regrade', batchId, executionId });
    assert.equal((await settled(jobs, job.jobId)).state, 'completed');
    for (const view of ['result', 'result-regrade']) {
      const report = await get({ view, resultId: roundId, strategy });
      assert.deepEqual(report.rows.map(row => [row.batchId, row.executionId]), [[batchId, executionId]]);
      assert.equal(report.summary.planned, 2);
      assert.equal(report.summary.graded, 1);
    }
  }
  const otherB = await runStrategy(jobs, first, await nativeTicket(f, first));
  const full = await get({ view: 'result', resultId: roundId, strategy: 'B' });
  assert.deepEqual(full.rows.map(row => row.executionId), [otherB, b]);
  assert.equal(full.summary.graded, 2);
  assert.deepEqual((await get({ view: 'results' })).completed.map(row => row.strategy), ['B']);
  assert.deepEqual(jobs.round(roundId).graded, { A: 1, B: 2 });
  assert.equal((await get({ view: 'result-regrade', resultId: roundId, strategy: 'B' })).summary.graded, 1);
});

test('fixed B first has no implicit run and concurrent A creation accepts only one writer', async t => {
  const f = await fixture(t, true);
  const { jobs } = f;
  const { post, get } = executionApi(f);
  const { id: batchId } = await frozen(f, [1, 37]);
  const parent = (await get({ view: 'batches' })).batches[0];
  assert.equal(parent.executionId, undefined);
  assert.deepEqual(parent.actions, []);
  assert.deepEqual((await get({ view: 'executions', batchId })).availableStrategies, ['A', 'B']);
  const b = await runStrategy(jobs, batchId, await nativeTicket(f, batchId));
  assert.deepEqual(jobs.executions(batchId).map(e => e.strategy), ['B']);
  assert.deepEqual(readPlan(jobs.batchPath(b)).questions.map(q => q.question_id), [1, 37]);
  const standalone = (await get({ view: 'results' })).completed[0];
  assert.equal(standalone.strategy, 'B');
  assert.equal(standalone.resultId, b);
  const result = await get({ view: 'result', resultId: b, strategy: 'B' });
  assert.ok(result.rows.every(row => row.batchId === batchId && row.executionId === b));
  const cmd = { action: 'add-execution', batchId, strategy: 'A' };
  const [one, two] = await Promise.all([post(cmd), post(cmd, 409)]);
  assert.equal(two.code, 'strategy_exists');
  assert.equal((await settled(jobs, one.jobId)).state, 'completed');
  assert.deepEqual((await get({ view: 'executions', batchId })).availableStrategies, []);
  assert.equal(jobs.executions(batchId).length, 2);
  assert.equal((await get({ view: 'report', batchId, executionId: one.executionId })).summary.published, 0);
});

test('complete evaluation results aggregate unequal batches and keep the previous result during the next round', async (t) => {
  const { jobs, runRoot, dataset, file } = await fixture(t, true);
  const questions = JSON.parse(await readFile(dataset, 'utf8'));
  questions.push({ ...questions[1], question_id: 2, question: 'Fixture question 2' });
  await writeFile(dataset, JSON.stringify(questions));
  await writeFile(join(runRoot, 'wrong-database-37'), '');
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const reader = new EvaluationReader(file, jobs);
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
  const query = 'view=result&resultId=' + roundId;
  const provisional = await read(query);
  assert.equal(provisional.summary.planned, 3);
  assert.equal(provisional.summary.graded, 1);
  assert.deepEqual(provisional.rows.map(({ batchId }) => batchId), [first]);
  const tail = await run(2);
  const split = (await read('view=results')).completed[0];
  assert.equal(split.resultId, roundId);
  assert.deepEqual(split.batchIds, [first, tail]);
  assert.ok(Number.isFinite(Date.parse(split.completedAt)));
  const result = await read(query);
  assert.deepEqual(result.rows.map(({ batchId }) => batchId), [first, tail, tail]);
  assert.deepEqual(result.summary.endToEnd, { numerator: 2, denominator: 3 });
  assert.deepEqual(result.summary.selection, { numerator: 2, denominator: 3 });
  assert.deepEqual(result.summary.sql, { numerator: 2, denominator: 2 });
  assert.equal(result.mixedVersions, false);

  const regradeQuery = 'view=result-regrade&resultId=' + roundId;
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
  assert.deepEqual((await read('view=result&resultId=' + completed[0].resultId)).summary, result.summary);

  await run(1);
  const next = await read('view=results');
  assert.equal(next.completed[0].resultId, completed[0].resultId);
  assert.equal(next.current.graded, 1);

  questions[0].question = 'Changed question 37';
  await writeFile(dataset, JSON.stringify(questions));
  const newerScope = await run(3);
  const separateScopes = await read('view=results');
  assert.deepEqual(separateScopes.completed[0].batchIds, [newerScope]);
  assert.equal(separateScopes.current?.resultId, next.current.resultId);

  const manifest = join(jobs.batchPath(jobs.executions(tail)[0].id), 'batch.json');
  const plan = JSON.parse(await readFile(manifest, 'utf8'));
  plan.prompt.version = 'test-previous';
  await writeFile(manifest, JSON.stringify(plan));
  await read(query, 422); // A changed execution plan cannot bypass the binding.
  plan.prompt.version = readPlan(jobs.batchPath(jobs.executions(first)[0].id)).prompt.version;
  await writeFile(manifest, JSON.stringify(plan));
  const firstQuestion = readPlan(jobs.batchPath(first)).questions[0].question_id;
  await rm(join(jobs.batchPath(jobs.executions(first)[0].id), 'questions', String(firstQuestion), 'score', 'results.json'));
  await read(query, 422);
  await rm(manifest);
  await read(query, 422);
  assert.deepEqual((await read('view=results')).completed[0].batchIds, [newerScope]);
  await read('view=result&resultId=../control.sqlite', 400);
});

test('a historical managed fixed batch can verify full coverage against its creation digest', async (t) => {
  const setup = await fixture(t, true);
  const { jobs, file, dataset } = setup;
  const batch = await frozen(setup);
  const path = jobs.batchPath(batch.id);
  const frozenPlan = readPlan(path);
  const db = new DatabaseSync(join(setup.runRoot, 'control.sqlite'));
  db.prepare("UPDATE batches SET frozen_digest = NULL, state = 'ready' WHERE id = ?").run(batch.id);
  db.close();
  const { prompt, promptVersion } = await import('../packages/semantic-eval/src/model-gateway.ts');
  const { scorer } = await import('../packages/semantic-eval/src/run.ts');
  await writeFile(join(path, 'batch.json'), JSON.stringify({ ...frozenPlan, kind: undefined, image: setup.image,
    prompt: { text: prompt, version: promptVersion }, scorer }));
  for (const id of setup.ids) await mkdir(join(path, 'questions', String(id), 'attempts'), { recursive: true });
  const started = jobs.change('start', batch.id, batch.revision, randomUUID());
  assert.equal((await settled(jobs, started.jobId)).state, 'completed');
  const manifest = join(jobs.batchPath(batch.id), 'batch.json');
  const plan = readPlan(jobs.batchPath(batch.id));
  delete plan.dataset_total;
  await writeFile(manifest, JSON.stringify(plan));
  const reader = new EvaluationReader(file, jobs);
  const address = 'http://localhost/evaluation?view=result&resultId=' + batch.id;
  const response = await reader.fetch(new Request(address));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).summary.endToEnd, { numerator: 2, denominator: 2 });
  const questions = JSON.parse(await readFile(dataset, 'utf8'));
  await writeFile(dataset, JSON.stringify(questions.slice(0, 1)));
  assert.equal((await reader.fetch(new Request(address))).status, 404);
});


test('an upgraded sampled A/A retains its original scores and both execution paths without rewriting history', async t => {
  const f = await fixture(t, true);
  const { jobs, runRoot } = f;
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const sample = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
  await settled(jobs, sample.jobId);
  const { batchId } = sample;
  const roundId = jobs.roundId(batchId);
  const original = jobs.batchPath(batchId);
  const executionId = 'exec-' + randomUUID();
  const run = jobs.batchPath(executionId);
  const inputs = readPlan(original);
  await jobs.close();
  // Reconstruct the previous shared-snapshot layout in this disposable fixture.
  const { prompt, promptVersion } = await import('../packages/semantic-eval/src/model-gateway.ts');
  const { scorer } = await import('../packages/semantic-eval/src/run.ts');
  await writeFile(join(original, 'batch.json'), JSON.stringify({ ...inputs, kind: undefined, image: f.image,
    prompt: { version: promptVersion, text: prompt }, scorer }));
  for (const id of f.ids) await mkdir(join(original, 'questions', String(id), 'attempts'), { recursive: true });
  const sourceDigest = planDigest(readPlan(original));
  await createExecution({ run, original, batchId, sourceDigest, model: f.model, image: f.image });
  await runBatch(original, input => fixtureAnswer(input, { database: input.question.endsWith('37') ? 'db0/db0.sqlite' : 'db1/db1.sqlite' }));
  await runBatch(run, async () => ({ status: 'completed', text: '', submission: { abstain: true }, evidence: {} }));
  const prev = new DatabaseSync(join(runRoot, 'control.sqlite'));
  prev.exec("ALTER TABLE batches DROP COLUMN frozen_digest; ALTER TABLE execution_links DROP COLUMN strategy; DROP TABLE sample_grades");
  prev.prepare("UPDATE batches SET state = 'completed' WHERE id = ?").run(batchId);
  prev.prepare('UPDATE sample_questions SET graded = 1 WHERE batch_id = ?').run(batchId);
  prev.prepare(`INSERT INTO batches(id, label, planned, model_id, model_label, model, state, revision, latest_job)
    SELECT ?, 'Historical A', planned, model_id, model_label, model, state, revision, ? FROM batches WHERE id = ?`)
    .run(executionId, randomUUID(), batchId);
  prev.prepare('INSERT INTO execution_links VALUES (?, ?, ?, ?, ?)')
    .run(executionId, batchId, original, sourceDigest, planDigest(readPlan(run)));
  prev.close();
  const preserved = async () => Promise.all([original, run].flatMap(path =>
    ['batch.json', 'questions/37/answer.json', 'questions/37/score/results.json'].map(file => readFile(join(path, file)))));
  const before = await preserved();
  const reopened = await f.restart();
  const { get, post } = executionApi(f, reopened);
  const list = await get({ view: 'executions', batchId });
  assert.deepEqual(list.executions.map(row => row.executionId), [batchId, executionId]);
  assert.deepEqual(list.availableStrategies, ['B']);
  assert.deepEqual((await get({ view: 'result', resultId: roundId })).summary.endToEnd, { numerator: 2, denominator: 2 });
  assert.equal((await get({ view: 'compare', batchId, left: batchId, right: executionId, basis: 'current' })).paired, 2);
  assert.equal((await get({ view: 'report', batchId, executionId })).summary.endToEnd.numerator, 0);
  await post({ action: 'add-execution', batchId, strategy: 'A' }, 409);
  const regrade = await post({ action: 'regrade', batchId, executionId });
  assert.equal((await settled(reopened, regrade.jobId)).state, 'completed');
  assert.equal((await get({ view: 'result-regrade', resultId: roundId })).rows.length, 0);
  assert.deepEqual(await preserved(), before);
});

test('sampling opens an existing control database and allocates 1534 question IDs without overlap', async (t) => {
  let control;
  t.after(() => control?.close());
  const { directory, model } = await birdFixture(t);
  const previous = new EvaluationControl(directory);
  previous.db.prepare(`INSERT INTO batches(id, label, planned, model_id, model_label, model, state, revision, latest_job)
    VALUES ('existing', 'Fixed batch', 1, 'fixture', 'Fixture', '{}', 'completed', 1, 'old-job')`).run();
  previous.db.exec('DROP TABLE execution_links');
  previous.close();
  control = new EvaluationControl(directory);
  assert.deepEqual(control.executions('existing'), []);
  const rounds = new EvaluationRounds(control);
  const questionIds = Array.from({ length: 1534 }, (_, index) => index * 2 + 5);
  const source = { datasetId: 'dev', modelId: 'fixture', questionIds, model,
    source: { digest: 'synthetic-dataset', snapshotId: 'synthetic-snapshot', files: Array(11).fill({}) } };
  rounds.setBatchSize(source, 200);
  const seen = new Set();
  const sizes = [200, 200, 200, 200, 200, 200, 200, 134];
  const scope = roundScope(source);
  for (const [index, size] of sizes.entries()) {
    const preview = rounds.preview(source);
    assert.equal(preview.planned, size);
    assert.equal(preview.available, questionIds.length - seen.size);
    assert.equal(preview.startsRound, index === 0);
    const data = control.preview(preview.previewId);
    const batchId = randomUUID();
    control.transaction(() => {
      control.db.prepare(`INSERT INTO batches(id, label, planned, model_id, model_label, model, state, revision, latest_job)
        VALUES (?, 'Synthetic batch', ?, 'fixture', 'Fixture', '{}', 'completed', 1, 'synthetic')`).run(batchId, size);
      rounds.allocate(data, batchId);
      for (const id of data.questionIds) {
        assert.equal(seen.has(id), false);
        seen.add(id);
        rounds.grade(batchId, id);
        rounds.grade(batchId, id);
      }
    });
  }
  assert.deepEqual([...seen].sort((a, b) => a - b), questionIds);
  const { current, rounds: history } = rounds.sampling(source, scope);
  assert.equal(history.length, 1);
  assert.equal(current.graded.A, 1534);
  assert.equal(current.remaining, 0);
  assert.equal(rounds.preview(source).startsRound, true);
  assert.equal(control.batches().length, 9);
  assert.equal(control.batch('existing').label, 'Fixed batch');
});

test('sampled scope tracks data contents and model descriptor across registration changes', async (t) => {
  const f = await fixture(t, true);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const { jobs, config } = f;
  jobs.setBatchSize(pair, 1);
  const countPreview = await jobs.samplePreview(pair);
  jobs.setBatchSize(pair, 2);
  await assert.rejects(jobs.sampleConfirm(countPreview.previewId, randomUUID()), { code: 'sampling_stale' });
  jobs.setBatchSize(pair, 1);
  const dataPreview = await jobs.samplePreview(pair);
  const original = await readFile(f.dataset, 'utf8');
  await writeFile(f.dataset, original + '\n');
  await assert.rejects(jobs.sampleConfirm(dataPreview.previewId, randomUUID()), { code: 'preview_stale' });
  await writeFile(f.dataset, original);
  const beforeInventoryChange = await jobs.samplePreview(pair);
  const extra = join(f.dbRoot, 'extra');
  await mkdir(extra);
  await cp(join(f.dbRoot, 'db5', 'db5.sqlite'), join(extra, 'extra.sqlite'));
  await assert.rejects(jobs.sampleConfirm(beforeInventoryChange.previewId, randomUUID()), { code: 'preview_stale' });
  await assert.rejects(jobs.samplePreview(pair), { code: 'invalid_source' });
  assert.equal(jobs.batches().length, 0);
  await rm(extra, { recursive: true });
  const first = await jobs.samplePreview(pair);
  const firstJob = await jobs.sampleConfirm(first.previewId, randomUUID());
  assert.equal((await settled(jobs, firstJob.jobId)).state, 'completed');
  const originalRound = (await jobs.sampling(pair)).current;
  const { snapshot_id: originalSnapshot } = readPlan(jobs.batchPath(firstJob.batchId));
  const originalModel = config.models[0].name;
  config.models[0].label = 'Renamed model';
  config.datasets[0].label = 'Renamed data';
  await f.save();
  assert.equal((await jobs.sampling(pair)).current.roundId, originalRound.roundId);
  config.models[0].name = originalModel + '-revision';
  await f.save();
  assert.equal((await jobs.sampling(pair)).current, undefined);
  const alternate = await jobs.samplePreview(pair);
  const otherJob = await jobs.sampleConfirm(alternate.previewId, randomUUID());
  assert.equal((await settled(jobs, otherJob.jobId)).state, 'completed');
  assert.equal(readPlan(jobs.batchPath(otherJob.batchId)).snapshot_id, originalSnapshot);
  config.models[0].name = originalModel;
  await f.save();
  assert.equal((await jobs.sampling(pair)).current.roundId, originalRound.roundId);
  await writeFile(f.dataset, original + '\n');
  assert.equal((await jobs.sampling(pair)).current, undefined);
  assert.equal((await jobs.samplePreview(pair)).startsRound, true);
  await writeFile(f.dataset, original);
  const beforeSnapshot = await jobs.samplePreview(pair);
  const db = new DatabaseSync(join(f.dbRoot, 'db5', 'db5.sqlite'));
  db.exec('UPDATE sample SET value = 123');
  db.close();
  await assert.rejects(jobs.sampleConfirm(beforeSnapshot.previewId, randomUUID()), { code: 'preview_stale' });
  assert.equal((await jobs.sampling(pair)).current, undefined);
  const changedSnapshot = await jobs.samplePreview(pair);
  const newJob = await jobs.sampleConfirm(changedSnapshot.previewId, randomUUID());
  assert.equal((await settled(jobs, newJob.jobId)).state, 'completed');
  assert.notEqual(readPlan(jobs.batchPath(newJob.batchId)).snapshot_id, originalSnapshot);
  assert.equal(jobs.round(originalRound.roundId).assigned, 1);
});

test('a published sample recovers its original reservation after a temporary snapshot outage', async t => {
  const f = await fixture(t, true);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  f.jobs.setBatchSize(pair, 1);
  const { previewId } = await f.jobs.samplePreview(pair);
  const receipt = await f.jobs.sampleConfirm(previewId, randomUUID());
  await settled(f.jobs, receipt.jobId);
  const path = f.jobs.batchPath(receipt.batchId);
  const plan = readPlan(path);
  const version = join(f.runRoot, 'snapshots', plan.snapshot_id);
  const roundId = f.jobs.roundId(receipt.batchId);
  const db = new DatabaseSync(join(f.runRoot, 'control.sqlite'));
  db.prepare("UPDATE jobs SET state = 'running' WHERE id = ?").run(receipt.jobId);
  db.prepare("UPDATE batches SET state = 'preparing' WHERE id = ?").run(receipt.batchId);
  db.close();
  await rename(version, version + '.held');
  const jobs = await f.restart();
  assert.equal(jobs.job(receipt.jobId).code, 'sampling_prepare_failed');
  await assert.rejects(jobs.samplePreview(pair), { code: 'sampling_pending' });
  await rename(version + '.held', version);
  const retry = jobs.change('resume', receipt.batchId, jobs.batches()[0].revision, randomUUID());
  assert.equal((await settled(jobs, retry.jobId)).state, 'completed');
  assert.equal(jobs.batches()[0].state, 'frozen');
  assert.deepEqual(readPlan(path), plan);
  assert.equal(jobs.round(roundId).assigned, 1);
  assert.equal((await jobs.samplePreview(pair)).available, 1);
  assert.deepEqual(jobs.executions(receipt.batchId), []);
  assert.equal((await readdir(f.runRoot)).some(file => file.startsWith('entered-')), false);
});

test('sampled preparation and scoring failures keep the same reservation and published grades reconcile on restart', async (t) => {
  const f = await fixture(t, true);
  let { jobs } = f;
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const preview = await jobs.samplePreview(pair);
  await writeFile(join(f.runRoot, 'exit-before-prepare'), '');
  const receipt = await jobs.sampleConfirm(preview.previewId, randomUUID());
  await waitForFile(join(f.runRoot, 'prep-exited'));
  await rm(join(f.runRoot, 'exit-before-prepare'));
  jobs = await f.restart();
  assert.equal(jobs.job(receipt.jobId).code, 'sampling_prepare_failed');
  const roundId = jobs.roundId(receipt.batchId);
  await assert.rejects(jobs.samplePreview(pair), { code: 'sampling_pending' });
  assert.equal(jobs.round(roundId).remaining, 0);
  assert.equal(jobs.round(roundId).graded.A, 0);
  await utimes(join(f.dbRoot, 'db5', 'db5.sqlite'), new Date(), new Date());
  const retry = jobs.change('resume', receipt.batchId, jobs.batches()[0].revision, randomUUID());
  assert.equal((await settled(jobs, retry.jobId)).state, 'completed');
  assert.equal(jobs.batches()[0].state, 'frozen');
  assert.equal(jobs.executions(receipt.batchId).length, 0);
  const execution = await prepareStrategy(jobs, receipt.batchId);
  const resume = () => jobs.change('resume', execution.id, jobs.executions(receipt.batchId)[0].revision, randomUUID());
  await writeFile(join(f.runRoot, 'null-score'), '');
  await writeFile(join(f.runRoot, 'invalid-submission-1'), '');
  await writeFile(join(f.runRoot, 'wrong-database-37'), '');
  const attempted = jobs.change('start', execution.id, execution.revision, randomUUID());
  assert.equal((await settled(jobs, attempted.jobId)).code, 'run_failed');
  assert.equal(jobs.round(roundId).graded.A, 0);
  assert.deepEqual(savedPredictionIds(jobs.batchPath(execution.id)).sort((a, b) => a - b), [1, 37]);
  const regraded = jobs.regrade(execution.id, randomUUID(), () => ({ source: jobs.batchPath(execution.id), ids: [37] }));
  assert.equal((await settled(jobs, regraded.jobId)).state, 'completed');
  assert.equal(jobs.round(roundId).graded.A, 0);
  await rm(join(f.runRoot, 'null-score'));
  await writeFile(join(f.runRoot, 'exit-after-score'), '');
  resume();
  const run = jobs.batchPath(execution.id);
  const [first] = readPlan(run).questions;
  await waitForFile(join(run, 'questions', String(first.question_id), 'attempts', '2', 'score', 'results.json'));
  jobs = await f.restart();
  assert.equal(jobs.round(roundId).graded.A, 0);
  await rm(join(f.runRoot, 'exit-after-score'));
  const completed = resume();
  assert.equal((await settled(jobs, completed.jobId)).state, 'completed');
  assert.equal(jobs.round(roundId).graded.A, 2);
  for (const [id, status] of [[1, 'invalid_submission'], [37, 'wrong_database']]) {
    const [score] = JSON.parse(await readFile(join(run, 'questions', String(id), 'score', 'results.json'), 'utf8'));
    assert.equal(score.status, status);
    assert.equal(score.ex, 0);
  }
  const db = new DatabaseSync(join(f.runRoot, 'control.sqlite'));
  db.prepare('DELETE FROM sample_grades WHERE execution_id = ? AND question_id = 1').run(execution.id);
  db.prepare("UPDATE jobs SET state = 'running' WHERE id = ?").run(completed.jobId);
  db.prepare("UPDATE batches SET state = 'running' WHERE id = ?").run(execution.id);
  db.close();
  jobs = await f.restart();
  assert.equal(jobs.round(roundId).graded.A, 2);
  assert.equal(jobs.job(completed.jobId).state, 'completed');
  assert.equal(await readFile(join(f.runRoot, 'entered-1'), 'utf8'), '1');
  assert.equal(await readFile(join(f.runRoot, 'entered-37'), 'utf8'), '1');
  assert.equal(jobs.batches().length, 1);
});

test('sampled batches pause between questions and retry a model failure in the original batch', async (t) => {
  const { jobs, runRoot } = await fixture(t, true);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const preview = await jobs.samplePreview(pair);
  await writeFile(join(runRoot, 'hold-1'), '');
  await writeFile(join(runRoot, 'hold-37'), '');
  const receipt = await jobs.sampleConfirm(preview.previewId, randomUUID());
  await settled(jobs, receipt.jobId);
  const execution = await prepareStrategy(jobs, receipt.batchId);
  const run = jobs.batchPath(execution.id);
  const started = jobs.change('start', execution.id, execution.revision, randomUUID());
  const [first, second] = readPlan(run).questions.map(({ question_id }) => question_id);
  await waitForFile(join(runRoot, 'entered-' + first));
  const change = (action) => jobs.change(action, execution.id, jobs.executions(receipt.batchId)[0].revision, randomUUID());
  const pause = change('pause');
  await writeFile(join(runRoot, 'release-' + first), '');
  assert.equal((await settled(jobs, pause.jobId)).state, 'completed');
  assert.equal(jobs.job(started.jobId).state, 'paused');
  await assert.rejects(access(join(runRoot, 'entered-' + second)), { code: 'ENOENT' });
  const roundId = jobs.roundId(receipt.batchId);
  assert.equal(jobs.round(roundId).graded.A, 1);
  await writeFile(join(runRoot, 'release-' + second), '');
  await writeFile(join(runRoot, 'failure-' + second), '');
  const failed = change('resume');
  assert.equal((await settled(jobs, failed.jobId)).code, 'run_failed');
  assert.equal(jobs.round(roundId).graded.A, 1);
  assert.ok((await jobs.samplePreview(pair)).startsRound);
  await rm(join(runRoot, 'failure-' + second));
  const resumed = change('resume');
  assert.equal((await settled(jobs, resumed.jobId)).state, 'completed');
  assert.equal(jobs.round(roundId).graded.A, 2);
  assert.deepEqual(jobs.batches().map(({ id }) => id), [receipt.batchId]);
  assert.equal(await readFile(join(runRoot, 'entered-' + first), 'utf8'), '1');
  assert.equal(await readFile(join(runRoot, 'entered-' + second), 'utf8'), '11');
});

test('preflight rejects invalid questions, changed datasets, library files and model routes', async (t) => {
  const { dataset, dbRoot, jobs, preview, config, save, runRoot } = await fixture(t);
  for (const ids of [[], [37, 37], [30], [-1], [1.5], ['37']]) {
    await assert.rejects(preview(ids), { code: 'invalid_source' });
  }
  const input = { datasetId: 'dev', modelId: 'fixture', questionIds: [37, 1] };
  const initial = await preview();
  assert.equal(initial.planned, 2);
  assert.equal(initial.candidateDatabases, 11);
  assert.doesNotMatch(JSON.stringify(initial), /model\.invalid|dev\.json|UNSET_BIRD_FIXTURE_KEY/u);
  const expectStale = (id) => assert.throws(() => jobs.create(id, randomUUID()), { code: 'preview_stale' });
  await writeFile(dataset, (await readFile(dataset, 'utf8')) + '\n');
  expectStale(initial.previewId);
  const second = await preview();
  const db = new DatabaseSync(join(dbRoot, 'db1', 'db1.sqlite'));
  db.exec('BEGIN IMMEDIATE; UPDATE sample SET value = 7');
  try { await assert.rejects(preview(), { code: 'invalid_source' }); }
  finally { db.exec('ROLLBACK'); }
  db.exec('UPDATE sample SET value = 8');
  db.close();
  expectStale(second.previewId);
  const third = await preview();
  config.models[0].provider = 'other-provider';
  await save();
  expectStale(third.previewId);
  const fourth = await jobs.preview(input);
  const control = new DatabaseSync(join(runRoot, 'control.sqlite'));
  control.prepare('UPDATE previews SET expires = ? WHERE id = ?').run(0, fourth.previewId);
  control.close();
  assert.throws(() => jobs.create(fourth.previewId, randomUUID()), { code: 'preview_expired' });
  assert.deepEqual(jobs.batches(), []);
});

test('evaluation registration accepts only DSH model references', async (t) => {
  const { file, directory, config, save } = await fixture(t, true);
  assert.equal(managedEvaluationConfig(file, directory).models.size, 1);
  for (const extra of [{ endpoint: 'https://model.invalid' }, { credential: { kind: 'env', variable: 'PRIVATE_KEY' } }]) {
    const [original] = config.models;
    config.models = [{ ...original, ...extra }];
    await save();
    assert.throws(() => managedEvaluationConfig(file, directory), /Invalid DSH evaluation model/u);
    config.models = [original];
  }
});

test('legacy-only configuration uses the canonical DSH home for the default run root', async (t) => {
  let jobs;
  t.after(() => jobs?.close());
  const { directory } = await birdFixture(t);
  const home = join(directory, 'real-dsh-home');
  const alias = join(directory, 'dsh-home-alias');
  await mkdir(home);
  await symlink(home, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const file = join(directory, 'empty-evaluation.json');
  await writeFile(file, '{"version":1,"legacyBatches":[]}');
  jobs = new EvaluationJobs(file, alias);
  await jobs.ready;
  const reader = new EvaluationReader(file, jobs);
  const response = reader.fetch(new Request('http://localhost/api/semantic-workbench.evaluation?view=options'));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { configured: true, available: true, datasets: [], models: [] });
  await access(join(home, 'semantic-eval', 'control.sqlite'));
});

test('background creation publishes a fixed plan without requesting an answer', async (t) => {
  const { jobs, preview, runRoot } = await fixture(t);
  const { previewId } = await preview();
  const requestId = randomUUID();
  const receipt = jobs.create(previewId, requestId);
  assert.equal(receipt.state, 'queued');
  assert.match(receipt.batchId, /^batch-[0-9a-f-]+$/u);
  assert.equal(jobs.batches()[0].state, 'preparing');
  const completed = await settled(jobs, receipt.jobId);
  assert.equal(completed.state, 'completed');
  const [batch] = jobs.batches();
  assert.equal(batch.state, 'frozen');
  const plan = readPlan(join(runRoot, 'batches', receipt.batchId));
  assert.deepEqual(plan.questions.map(({ question_id, db_id }) => [question_id, db_id]), [[37, 'db0'], [1, 'db1']]);
  assert.equal(plan.kind, 'batch');
  assert.equal(plan.image, undefined);
  assert.equal(plan.prompt, undefined);
  assert.equal(plan.execution, undefined);
  assert.deepEqual(jobs.executions(receipt.batchId), []);
  assert.deepEqual(await readdir(jobs.batchPath(receipt.batchId)), ['batch.json']);
  await assert.rejects(runBatch(jobs.batchPath(receipt.batchId), fixtureAnswer), { code: 'runtime_mismatch' });
  assert.equal(plan.snapshot.length, 11);
  assert.equal(jobs.create(previewId, requestId).jobId, receipt.jobId);
});

test('managed batches share identical databases across sources and keep using the original version after an update', async (t) => {
  const f = await fixture(t, true);
  const { jobs, runRoot } = f;
  const alternate = join(f.directory, 'alternate');
  await cp(f.dbRoot, alternate, { recursive: true });
  f.config.datasets.push({ ...f.config.datasets[0], id: 'alternate', dbRoot: alternate });
  await f.save();
  const first = await prepared(f);
  const run = jobs.batchPath(first.id);
  const plan = readPlan(run);
  assert.equal(plan.format_version, 2);
  const versions = join(runRoot, 'snapshots');
  const databases = join(versions, plan.snapshot_id, 'databases');
  const file = join(databases, 'db0', 'db0.sqlite');
  const before = await stat(file);
  const preview = await jobs.preview({ datasetId: 'alternate', modelId: 'fixture', questionIds: [1] });
  const second = jobs.create(preview.previewId, randomUUID());
  assert.equal((await settled(jobs, second.jobId)).state, 'completed');
  const secondRun = jobs.batchPath(second.batchId);
  const secondPlan = readPlan(secondRun);
  assert.equal(secondPlan.snapshot_id, plan.snapshot_id);
  assert.deepEqual(secondPlan.questions.map(({ question_id }) => question_id), [1]);
  assert.equal((await stat(file)).ino, before.ino);
  assert.deepEqual((await readdir(versions, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map(({ name }) => name),
    [plan.snapshot_id]);
  assert.equal((await readdir(databases)).length, 11);
  for (const path of [run, secondRun]) await assert.rejects(access(join(path, 'snapshot')), { code: 'ENOENT' });
  await assert.rejects(access(join(runRoot, 'entered-37')), { code: 'ENOENT' });
  await assert.rejects(access(join(runRoot, 'entered-1')), { code: 'ENOENT' });

  const db = new DatabaseSync(join(f.dbRoot, 'db1', 'db1.sqlite'));
  db.exec('DROP TABLE sample');
  db.close();
  const third = await prepared(f, [1]);
  assert.notEqual(readPlan(jobs.batchPath(third.id)).snapshot_id, plan.snapshot_id);
  await rm(f.dbRoot, { recursive: true });
  const start = jobs.change('start', first.id, first.revision, randomUUID());
  assert.equal((await settled(jobs, start.jobId)).state, 'completed');
  const subset = await prepareStrategy(jobs, second.batchId);
  const subsetStart = jobs.change('start', subset.id, subset.revision, randomUUID());
  assert.equal((await settled(jobs, subsetStart.jobId)).state, 'completed');
  const reader = new EvaluationReader(f.file, jobs);
  const report = (row = first) => reader.fetch(new Request(
    `http://localhost/api?view=report&batchId=${row.batch_id}&executionId=${row.id}`));
  assert.deepEqual((await (await report()).json()).rows.map(({ questionId, ex }) => [questionId, ex]), [[37, 1], [1, 1]]);
  assert.deepEqual((await (await report(subset)).json()).rows.map(({ questionId, ex }) => [questionId, ex]), [[1, 1]]);
  const regrade = jobs.regrade(first.id, randomUUID(), () => ({ source: run, ids: [37, 1] }));
  assert.equal((await settled(jobs, regrade.jobId)).state, 'completed');
  assert.deepEqual(jobs.regradeResult(regrade.jobId).rows.map(({ questionId, ex }) => [questionId, ex]), [[37, 1], [1, 1]]);
  await rm(file);
  const failed = jobs.regrade(first.id, randomUUID(), () => ({ source: run, ids: [37, 1] }));
  assert.equal((await settled(jobs, failed.jobId)).code, 'snapshot_mismatch');
  assert.equal((await report()).status, 200);
});

test('one active model job shares the CLI write lock and pause admits no second question', async (t) => {
  const fixtureData = await fixture(t, true);
  const { jobs, runRoot } = fixtureData;
  const batch = await prepared(fixtureData);
  const lock = new DatabaseSync(join(jobs.batchPath(batch.id), '.writer.sqlite'));
  lock.exec('BEGIN EXCLUSIVE');
  try {
    const blocked = jobs.change('start', batch.id, batch.revision, randomUUID());
    assert.equal((await settled(jobs, blocked.jobId)).code, 'writer_busy');
  } finally {
    lock.close();
  }
  const { revision } = jobs.executions(batch.batch_id)[0];
  const requestId = randomUUID();
  await writeFile(join(runRoot, 'hold-37'), '');
  const start = jobs.change('resume', batch.id, revision, requestId);
  assert.equal(jobs.change('resume', batch.id, revision, requestId).jobId, start.jobId);
  assert.throws(() => jobs.change('start', batch.id, revision, requestId), { code: 'conflict' });
  assert.throws(() => jobs.change('resume', batch.id, revision, randomUUID()), { code: 'conflict' });
  await waitForFile(join(runRoot, 'entered-37'));
  const running = jobs.executions(batch.batch_id)[0];
  assert.equal(running.state, 'running');
  const pause = jobs.change('pause', batch.id, running.revision, randomUUID());
  assert.equal(jobs.executions(batch.batch_id)[0].state, 'pause_requested');
  await writeFile(join(runRoot, 'release-37'), '');
  assert.equal((await settled(jobs, pause.jobId)).state, 'completed');
  const suspended = jobs.executions(batch.batch_id)[0];
  assert.equal(suspended.state, 'paused');
  await assert.rejects(access(join(runRoot, 'entered-1')));
  const saved = await readFile(join(jobs.batchPath(batch.id), 'questions', '37', 'score', 'results.json'));
  const finish = jobs.change('resume', batch.id, suspended.revision, randomUUID());
  assert.equal((await settled(jobs, finish.jobId)).state, 'completed');
  assert.equal(jobs.executions(batch.batch_id)[0].state, 'completed');
  await access(join(runRoot, 'entered-1'));
  assert.deepEqual(await readFile(join(jobs.batchPath(batch.id), 'questions', '37', 'score', 'results.json')), saved);
  assert.equal(await readFile(join(runRoot, 'entered-37'), 'utf8'), '1');
});

test('a restarted consumer waits for explicit resume and recovers published predictions and staged scores', async (t) => {
  const fixtureData = await fixture(t, true);
  const { runRoot, restart } = fixtureData;
  const batch = await prepared(fixtureData);
  let { jobs } = fixtureData;
  await writeFile(join(runRoot, 'exit-after-score'), '');
  const started = jobs.change('start', batch.id, batch.revision, randomUUID());
  const first = join(jobs.batchPath(batch.id), 'questions', '37');
  await waitForFile(join(first, 'attempts', '1', 'score', 'results.json'));
  jobs = await restart();
  assert.equal(jobs.job(started.jobId).state, 'interrupted');
  const [interrupted] = jobs.executions(batch.batch_id);
  assert.equal(interrupted.state, 'interrupted');
  assert.equal(await readFile(join(runRoot, 'entered-37'), 'utf8'), '1');
  await assert.rejects(access(join(runRoot, 'entered-1')));
  await writeFile(join(runRoot, 'exit-after-score'), 'disabled');
  const resume = jobs.change('resume', batch.id, interrupted.revision, randomUUID());
  assert.equal((await settled(jobs, resume.jobId)).state, 'completed');
  assert.equal(await readFile(join(runRoot, 'entered-37'), 'utf8'), '1');
  const attempts = join(first, 'attempts', '1');
  assert.equal(JSON.parse(await readFile(join(attempts, 'end.json'), 'utf8')).status, 'scored');
  await access(join(first, 'score', 'results.json'));
});

test('worker exit cancels an in-flight host answer and allows explicit resume', async (t) => {
  const f = await fixture(t, true);
  const batch = await prepared(f, [37]);
  await writeFile(join(f.runRoot, 'exit-during-answer'), '');
  const started = f.jobs.change('start', batch.id, batch.revision, randomUUID());
  await waitForFile(join(f.runRoot, 'answer-cancelled'));
  assert.equal(await readFile(join(f.runRoot, 'entered-37'), 'utf8'), '1');
  await rm(join(f.runRoot, 'exit-during-answer'));
  const jobs = await f.restart();
  assert.equal(jobs.job(started.jobId).state, 'interrupted');
  const resume = jobs.change('resume', batch.id, jobs.executions(batch.batch_id)[0].revision, randomUUID());
  assert.equal((await settled(jobs, resume.jobId)).state, 'completed');
  assert.equal(await readFile(join(f.runRoot, 'entered-37'), 'utf8'), '11');
  assert.equal(readPlan(jobs.batchPath(batch.id)).questions[0].question_id, 37);
});

test('a pause during the only question is honored even if that question fails', async (t) => {
  const f = await fixture(t, true);
  const batch = await prepared(f, [37]);
  await writeFile(join(f.runRoot, 'hold-37'), '');
  await writeFile(join(f.runRoot, 'failure-37'), '');
  const running = f.jobs.change('start', batch.id, batch.revision, randomUUID());
  await waitForFile(join(f.runRoot, 'entered-37'));
  const pause = f.jobs.change('pause', batch.id, f.jobs.executions(batch.batch_id)[0].revision, randomUUID());
  await writeFile(join(f.runRoot, 'release-37'), '');
  assert.equal((await settled(f.jobs, pause.jobId)).state, 'completed');
  assert.equal(f.jobs.job(running.jobId).state, 'paused');
  assert.equal(f.jobs.executions(batch.batch_id)[0].state, 'paused');
  await rm(join(f.runRoot, 'failure-37'));
  const retry = f.jobs.change('resume', batch.id, f.jobs.executions(batch.batch_id)[0].revision, randomUUID());
  assert.equal((await settled(f.jobs, retry.jobId)).state, 'completed');
  assert.equal(await readFile(join(f.runRoot, 'entered-37'), 'utf8'), '11');
});

test('restart reconciles a published preparation and keeps a failed reservation for diagnosis', async (t) => {
  const fixtureData = await fixture(t, true);
  const { jobs, preview, runRoot, restart } = fixtureData;
  const { previewId } = await preview();
  const published = jobs.create(previewId, randomUUID());
  await settled(jobs, published.jobId);
  await writeFile(join(runRoot, 'exit-before-prepare'), '');
  const pending = jobs.create(previewId, randomUUID());
  await waitForFile(join(runRoot, 'prep-exited'));
  const db = new DatabaseSync(join(runRoot, 'control.sqlite'));
  db.prepare("UPDATE jobs SET state = 'running' WHERE id = ?").run(published.jobId);
  db.prepare("UPDATE batches SET state = 'preparing' WHERE id = ?").run(published.batchId);
  db.close();
  const reopened = await restart();
  assert.equal(reopened.job(published.jobId).state, 'completed');
  assert.equal(reopened.job(pending.jobId).code, 'prepare_failed');
  assert.deepEqual(new Map(reopened.batches().map(({ id, state }) => [id, state])),
    new Map([[pending.batchId, 'prepare_failed'], [published.batchId, 'frozen']]));
});

test('regrading uses exactly the published predictions at acceptance and retains independently readable results', async (t) => {
  const f = await fixture(t, true);
  const batch = await prepared(f);
  const { jobs, runRoot } = f;
  const run = jobs.batchPath(batch.id);
  const submission = async () => ({ status: 'completed', text: '', submission: { abstain: true }, evidence: {} });
  assert.throws(() => jobs.regrade(batch.id, randomUUID(), () => ({ source: run, ids: [] })), { code: 'no_predictions' });
  await runBatch(run, submission, { limit: 1 });
  await rm(f.dataset);
  await writeFile(join(runRoot, 'hold-regrade'), '');
  const requestId = randomUUID();
  const selected = jobs.regrade(batch.id, requestId, () => ({ source: run, ids: savedPredictionIds(run) }));
  assert.throws(() => jobs.regrade(batch.id, randomUUID(), () => ({ source: run, ids: [37] })), { code: 'conflict' });
  await runBatch(run, submission, { limit: 1 });
  await writeFile(join(runRoot, 'release-regrade'), '');
  const job = await settled(jobs, selected.jobId);
  assert.equal(job.state, 'completed');
  assert.equal(jobs.regrade(batch.id, requestId, () => assert.fail('Replay must use prior input')).jobId, selected.jobId);
  const output = jobs.regradeResult(selected.jobId);
  assert.equal(output.batchId, batch.batch_id);
  assert.equal(output.executionId, batch.id);
  assert.deepEqual(output.rows.map(({ questionId, ex }) => [questionId, ex]), [[37, 0]]);
  assert.deepEqual(savedPredictionIds(run), [37, 1]);
  await assert.rejects(access(join(runRoot, 'entered-37')));
  const db = new DatabaseSync(join(runRoot, 'control.sqlite'));
  db.prepare("UPDATE jobs SET state = 'running', output = NULL WHERE id = ?").run(selected.jobId);
  db.close();
  const reopened = await f.restart();
  assert.equal(reopened.job(selected.jobId).state, 'completed');
  assert.deepEqual(reopened.regradeResult(selected.jobId), output);
  const modified = join(runRoot, 'snapshots', readPlan(run).snapshot_id, 'databases', 'db1', 'db1.sqlite');
  await chmod(modified, 0o600);
  const sqlite = new DatabaseSync(modified);
  sqlite.exec('UPDATE sample SET value = 99');
  sqlite.close();
  const drift = reopened.regrade(batch.id, randomUUID(), () => ({ source: run, ids: savedPredictionIds(run) }));
  assert.equal((await settled(reopened, drift.jobId)).code, 'snapshot_mismatch');
  assert.deepEqual(reopened.regradeResult(selected.jobId), output);
});

test('restart closes the attempt when the final score already published before its receipt', async (t) => {
  const f = await fixture(t, true);
  const batch = await prepared(f);
  const receipt = f.jobs.change('start', batch.id, batch.revision, randomUUID());
  assert.equal((await settled(f.jobs, receipt.jobId)).state, 'completed');
  const end = join(f.jobs.batchPath(batch.id), 'questions', '1', 'attempts', '1', 'end.json');
  await rm(end);
  const control = new DatabaseSync(join(f.runRoot, 'control.sqlite'));
  control.prepare("UPDATE jobs SET state = 'running' WHERE id = ?").run(receipt.jobId);
  control.prepare("UPDATE batches SET state = 'running' WHERE id = ?").run(batch.id);
  control.close();
  const reopened = await f.restart();
  assert.equal(reopened.job(receipt.jobId).state, 'completed');
  assert.equal(JSON.parse(await readFile(end, 'utf8')).status, 'scored');
  assert.equal(await readFile(join(f.runRoot, 'entered-1'), 'utf8'), '1');
});

test('resume scores a saved prediction with no usable model credential or container image', async (t) => {
  const f = await fixture(t, true);
  const batch = await prepared(f, [37]);
  await writeFile(join(f.runRoot, 'exit-before-score'), '');
  const started = f.jobs.change('start', batch.id, batch.revision, randomUUID());
  await waitForFile(join(f.runRoot, 'score-exited'));
  const prediction = join(f.jobs.batchPath(batch.id), 'questions', '37', 'answer.json');
  const saved = await readFile(prediction);
  await writeFile(join(f.runRoot, 'model-unavailable'), '');
  await rm(join(f.runRoot, 'exit-before-score'));
  await writeFile(join(f.runRoot, 'image-unavailable'), '');
  const jobs = await f.restart();
  assert.equal(jobs.job(started.jobId).state, 'interrupted');
  const resume = jobs.change('resume', batch.id, jobs.executions(batch.batch_id)[0].revision, randomUUID());
  assert.equal((await settled(jobs, resume.jobId)).state, 'completed');
  assert.deepEqual(await readFile(prediction), saved);
  assert.equal(await readFile(join(f.runRoot, 'entered-37'), 'utf8'), '1');
});

test('recovery cleans only the container matching the persisted daemon and ownership label', async (t) => {
  const image = await localAnswerImage().catch(() => undefined);
  if (!image) return t.skip('Local locked BIRD image unavailable');
  const identity = await identifyAnswerContainer(image.id);
  const docker = async (...args) => (await promisify(execFile)('docker', [...identity.target.args, ...args], { timeout: 10_000 })).stdout.trim();
  const id = await docker('create', '--name', identity.name, '--network=none', '--label',
    'dsh.semantic-eval.attempt=' + identity.token, image.id);
  t.after(() => docker('container', 'rm', '--force', id).catch(() => {}));
  assert.equal(await retireAnswerContainer({ ...identity, target: { ...identity.target, daemon: 'wrong-daemon' } }), false);
  assert.equal(await retireAnswerContainer({ ...identity, token: randomUUID() }), false);
  await docker('container', 'rename', id, identity.name + '-renamed');
  assert.equal(await retireAnswerContainer(identity), true);
  await assert.rejects(docker('container', 'inspect', id));
});

test('the owner operation regrades an original CLI batch with no configured model', async (t) => {
  const f = await fixture(t, true);
  await createBatch(f);
  await runBatch(f.run, async () => ({ status: 'completed', text: 'invalid response', evidence: {} }), { limit: 1 });
  f.config.models = [];
  f.config.legacyBatches.push({ id: 'legacy-fixture', path: f.run, label: 'CLI' });
  await f.save();
  await rm(f.dataset);
  const reader = new EvaluationReader(f.file, f.jobs);
  const url = 'http://localhost/api/semantic-workbench.evaluation';
  const response = await reader.operate(new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'regrade', batchId: 'legacy-fixture', requestId: randomUUID() }),
  }));
  assert.equal(response.status, 202);
  const { jobId } = await response.json();
  assert.equal((await settled(f.jobs, jobId)).state, 'completed');
  const result = await reader.fetch(new Request(url + '?view=regrade&jobId=' + jobId + '&questionId=37')).json();
  assert.equal(result.batchId, 'legacy-fixture');
  assert.deepEqual(result.rows.map(({ questionId, status }) => [questionId, status]), [[37, 'invalid_submission']]);
  assert.doesNotMatch(JSON.stringify(result), /dev\.json|model\.invalid|fixture-image/u);
});

test('the owner publishes a new column-projection judgment only for saved wrong answers', async (t) => {
  const f = await fixture(t, true);
  await createBatch(f);
  const { scoreAnswer } = await import('../packages/semantic-eval/src/single.ts');
  await runBatch(f.run, async (input) => {
    const first = input.question.includes('37');
    return fixtureAnswer(input, { database: first ? 'db0/db0.sqlite' : 'db1/db1.sqlite',
      sql: first ? 'SELECT 99, value FROM sample' : 'SELECT value FROM sample' });
  }, { score: (directory, grading, question, prediction, verify) =>
    scoreAnswer(directory, grading, question, prediction, verify, 'bird-dev-set-ex-v1') });
  const score = join(f.run, 'questions', '37', 'score');
  const original = await readFile(join(score, 'results.json'), 'utf8');
  assert.deepEqual(readBatch(f.run).items.map(({ result }) => result.status), ['result_mismatch', 'correct']);
  f.config.legacyBatches.push({ id: 'legacy-fixture', path: f.run, label: 'CLI' });
  await f.save();
  const reader = new EvaluationReader(f.file, f.jobs);
  const url = 'http://localhost/api/semantic-workbench.evaluation';
  const response = await reader.operate(new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'regrade', batchId: 'legacy-fixture', requestId: randomUUID(), incorrectOnly: true }),
  }));
  assert.equal(response.status, 202);
  const { jobId } = await response.json();
  assert.equal((await settled(f.jobs, jobId)).state, 'completed');
  const result = await reader.fetch(new Request(url + '?view=regrade&jobId=' + jobId)).json();
  assert.deepEqual(result.rows.map(({ questionId, ex, scorerVersion }) => [questionId, ex, scorerVersion]),
    [[37, 1, 'bird-column-projection-ex-v1']]);
  assert.deepEqual(readBatch(f.run).items.map(({ result }) => result.ex), [1, 1]);
  assert.equal(readBatch(f.run).items[0].result.bird_ex, 0);
  assert.equal(await readFile(join(score, 'results.bird.json'), 'utf8'), original);
});
