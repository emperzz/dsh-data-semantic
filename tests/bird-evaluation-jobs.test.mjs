import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { access, appendFile, chmod, cp, mkdir, readFile, readdir, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { batchSnapshotDirectory, planDigest, readBatch, readPlan, runBatch, savedPredictionIds } from '../packages/semantic-eval/src/batch.ts';
import { identifyAnswerContainer, localAnswerImage, retireAnswerContainer } from '../packages/semantic-eval/src/container.ts';
import { isMainThread } from 'node:worker_threads';
import { managedEvaluationConfig } from '../packages/semantic-plugin/src/evaluation-config.ts';
import { EvaluationJobs } from '../packages/semantic-plugin/src/evaluation-jobs.ts';
import { EvaluationReader } from '../packages/semantic-plugin/src/evaluation-host.ts';
import { EvaluationControl } from '../packages/semantic-plugin/src/evaluation-control.ts';
import { EvaluationRounds, roundScope } from '../packages/semantic-plugin/src/evaluation-rounds.ts';
import { batchStrategies, roundStrategies } from '../packages/semantic-fullpage/src/evaluation-strategies.ts';
import { KnowledgeStore } from 'dsh-semantic-core';
import { seedDocument } from './support/seed-document.mjs';
import { installKaggle } from './support/kaggle-fixture.mjs';
import { kaggleDatabases } from '../packages/semantic-eval/src/dataset.ts';
import { birdFixture, fixtureAnswer, installFixture, publishFixture } from './support/bird-evaluation-fixture.mjs';

async function fixture(t, synthetic = false, prepareModel = model => model, observeAnswer) {
  let jobs;
  t.after(() => jobs?.close());
  const source = await birdFixture(t);
  const dataset = JSON.parse(await readFile(source.dataset, 'utf8'));
  dataset[1].db_id = 'db1';
  await writeFile(source.dataset, JSON.stringify(dataset));
  source.directory = join(source.directory, 'bird-dev');
  await mkdir(source.directory);
  await installFixture(source.directory, source);
  const file = join(source.directory, 'config.json');
  const runRoot = join(source.directory, 'semantic-eval');
  const config = { version: 1, runRoot, legacyBatches: [],
    models: [{ ...source.model, id: 'fixture', label: 'Fixture' }] };
  const save = () => writeFile(file, JSON.stringify(config));
  await save();
  const exists = (name) => access(join(runRoot, name)).then(() => true, () => false);
  const dshModels = {
    async prepare(model) {
      if (await exists('model-unavailable')) throw new Error('Synthetic model unavailable');
      return { model: prepareModel(model) };
    },
    async answer(input, _model, _identity, signal) {
      const { paths, question } = input;
      observeAnswer?.(input);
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
  const restart = async (catalogRoot = join(source.directory, 'knowledge')) => {
    await jobs?.close();
    jobs = new EvaluationJobs(file, source.directory, {
      dshModels, catalogRoot,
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
  await publishFixture(f.dbRoot);
  const { previewId } = await jobs.previewMaterial(batchId, jobs.batchPath(batchId), 'B');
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
    // Only the B detail may return the fixture hint. Keep checking the rest of the response.
    if (data.question?.questionEvidence !== undefined) {
      assert.equal(jobs.executions(data.batchId).find(row => row.id === data.executionId)?.strategy, 'B');
    }
    const checked = JSON.stringify(data, function (key, value) {
      return this === data.question && key === 'questionEvidence' ? undefined : value;
    });
    assert.doesNotMatch(checked, /private evidence|dev\.json|fixture-image|SENTINEL/u);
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
  await assert.rejects(jobs.previewMaterial(batchId, jobs.batchPath(batchId), 'B'), { code: 'round_model_mismatch' });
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
  assert.deepEqual(jobs.round(roundId).graded, { A: 0, B: 0, C: 0 });
  assert.deepEqual((await get({ view: 'executions', batchId })).availableStrategies, ['A', 'B', 'C']);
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
  assert.deepEqual(jobs.round(roundId).graded, { A: 0, B: 0, C: 0 });
  maxTokens = 512;
  for (const run of jobs.executions(batchId).filter(row => row.state === 'blocked')) {
    const resumed = jobs.change('resume', run.id, run.revision, randomUUID());
    assert.equal((await settled(jobs, resumed.jobId)).state, 'completed');
  }
  assert.deepEqual(jobs.round(roundId).graded, { A: 2, B: 2, C: 0 });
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
  assert.deepEqual(list.availableStrategies, ['B', 'C']);
  assert.deepEqual(list.executions.map(e => [e.executionId, e.controlState]), [[execution.id, 'blocked']]);
  assert.equal((await post({ action: 'add-execution', batchId, strategy: 'A' }, 409)).code, 'strategy_exists');
  assert.equal((await readdir(f.runRoot)).some(name => name.startsWith('entered-')), false);
  const resumed = await post({ action: 'resume', batchId, executionId: execution.id, expectedRevision: list.executions[0].revision });
  assert.equal((await settled(jobs, resumed.jobId)).state, 'completed');
  assert.deepEqual(await readFile(join(run, 'batch.json')), before);
  assert.equal(jobs.executions(batchId).length, 1);
});

for (const firstRead of ['sampling', 'results', 'round-overview']) {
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
    const query = { view: 'round-overview', resultId: roundId };
    if (firstRead === 'sampling') assert.equal((await jobs.sampling(pair)).current.graded.A, 2);
    if (firstRead === 'round-overview') assert.equal(roundStrategies(await get(query), 'current').A.summary.graded, 2);
    if (firstRead === 'results') assert.equal((await get({ view: 'results' })).completed.length, 1);
    assert.deepEqual(jobs.round(roundId).graded, { A: 2, B: 0, C: 0 });
    assert.equal((await get({ view: 'results' })).completed[0].resultId, roundId);
    assert.equal(roundStrategies(await get(query), 'current').A.summary.graded, 2);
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

test('Web reports and regrades require the current frozen parent and recover without touching other sources', async t => {
  const f = await fixture(t, true);
  const { jobs } = f;
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const sample = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
  await settled(jobs, sample.jobId);
  const fixed = await frozen(f);
  const { get, post } = executionApi(f);
  const sets = [];
  for (const batchId of [sample.batchId, fixed.id]) {
    const a = await runStrategy(jobs, batchId);
    const b = await runStrategy(jobs, batchId, await nativeTicket(f, batchId));
    const resultId = jobs.roundId(batchId) ?? a;
    const { jobId } = await post({ action: 'regrade', batchId, executionId: a });
    await settled(jobs, jobId);
    const queries = [
      { view: 'overview', batchId },
      { view: 'executions', batchId },
      { view: 'report', batchId, executionId: a },
      { view: 'question', batchId, executionId: b, questionId: 37 },
      { view: 'report', batchId, executionId: b },
      { view: 'result-regrade', resultId, strategy: 'A' },
      { view: 'regrade', jobId },
      { view: 'regrade', jobId, questionId: 37 },
      { view: 'job', jobId },
    ];
    sets.push({ batchId, a, b, resultId, queries });
  }
  const catalog = async () => (await get({ view: 'results' })).completed;
  assert.equal((await catalog()).length, 4);
  await rm(f.dataset);
  f.config.models = [];
  await f.save();
  const before = await Promise.all(f.ids.map(id => readFile(join(f.runRoot, 'entered-' + id))));
  for (const set of sets) {
    const { batchId, a, b, queries } = set;
    const other = sets.find(item => item !== set);
    const path = join(jobs.batchPath(batchId), 'batch.json');
    const bytes = await readFile(path);
    const original = JSON.parse(bytes);
    original.questions[0].question += ' (changed)';
    const regrades = jobs.regrades(a);
    for (const fault of ['missing', 'changed']) {
      if (fault === 'missing') await rename(path, path + '.held');
      else await writeFile(path, JSON.stringify(original));
      try {
        assert.throws(() => readBatch(jobs.batchPath(a)));
        const sources = await catalog();
        assert.deepEqual(sources.filter(s => s.batchIds.includes(batchId)).map(s => s.unavailable), [true, true]);
        assert.equal(sources.filter(s => !s.unavailable).length, 2);
        assert.equal((await get({ view: 'batches' })).batches.find(x => x.batchId === batchId).availability, 'unavailable');
        for (const query of queries) {
          const failure = await get(query, 422);
          assert.match(failure.message, /冻结题单/);
          assert.deepEqual(Object.keys(failure).sort(), ['code', 'message']);
        }
        await get({ view: 'result-regrade', resultId: jobs.roundId(batchId) ?? b, strategy: 'B' }, 422);
        await post({ action: 'regrade', batchId, executionId: a }, 422);
        assert.deepEqual(jobs.regrades(a), regrades);
        const otherBatch = batchStrategies(await get({ view: 'overview', batchId: other.batchId }), 'current');
        assert.equal(otherBatch.comparison.paired, 2);
        assert.equal(otherBatch.A.report.summary.graded, 2);
        assert.equal((await get({ view: 'result-regrade', resultId: other.resultId, strategy: 'A' })).summary.graded, 2);
      } finally {
        if (fault === 'missing') await rename(path + '.held', path);
        else await writeFile(path, bytes);
      }
      assert.equal((await catalog()).filter(s => !s.unavailable).length, 4);
      for (const query of queries) await get(query);
      assert.equal(batchStrategies(await get({ view: 'overview', batchId }), 'current').comparison.paired, 2);
    }
  }
  assert.deepEqual(await Promise.all(f.ids.map(id => readFile(join(f.runRoot, 'entered-' + id)))), before);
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
    rounds.push({ id: jobs.roundId(sample.batchId), executionId: id, path: join(jobs.batchPath(id), 'batch.json') });
  }
  const [earlier, latest] = rounds;
  const catalog = async () => (await get({ view: 'results' })).completed;
  assert.equal((await catalog())[0].resultId, latest.id);
  await rename(latest.path, latest.path + '.held');
  const degraded = await catalog();
  assert.equal(degraded.find(row => !row.unavailable).resultId, earlier.id);
  assert.equal(degraded.find(row => row.resultId === latest.id).unavailable, true);
  assert.equal(degraded.find(row => row.resultId === latest.id).unavailableSource, latest.executionId);
  const read = async () => roundStrategies(await get({ view: 'round-overview', resultId: latest.id }), 'current').A;
  assert.deepEqual((await read()).rows, []);
  await rename(latest.path + '.held', latest.path);
  assert.equal((await catalog()).find(row => !row.unavailable).resultId, latest.id);
  assert.equal((await read()).summary.graded, 2);
});

test('KaggleDBQA preserves the full round, compares C with A and B and regrades without the sources', async t => {
  let jobs;
  t.after(() => jobs?.close());
  const { directory, model } = await birdFixture(t);
  const home = join(directory, 'kaggledbqa');
  const catalogRoot = join(home, 'knowledge');
  new KnowledgeStore(catalogRoot);
  const source = await installKaggle(home);
  const pair = { datasetId: 'kaggledbqa', modelId: 'fixture' };
  const file = join(home, 'config.json');
  await writeFile(file, JSON.stringify({ version: 1, models: [{ ...model, id: pair.modelId, label: 'Fixture' }] }));
  const inputs = [];
  const start = () => new EvaluationJobs(file, home, {
    catalogRoot, worker: new URL('./support/bird-evaluation-worker.mjs', import.meta.url),
    dshModels: {
      prepare: async model => ({ model }),
      async answer(input) {
        inputs.push(input);
        const index = Number(input.question.match(/^Read sample (\d+)-/u)[1]);
        const db = kaggleDatabases[input.semantic || input.descriptions ? index : (index + 1) % 8];
        return fixtureAnswer(input, { database: db + '/' + db + '.sqlite',
          sql: input.descriptions ? 'SELECT value + 1 FROM sample' : 'SELECT value FROM sample' });
      },
    },
  });
  jobs = start();
  await jobs.ready;
  const fixed = await jobs.preview({ ...pair, questionIds: [24, 0] });
  assert.deepEqual([fixed.planned, fixed.candidateDatabases], [2, 8]);
  const frozen = jobs.create(fixed.previewId, randomUUID());
  assert.equal((await settled(jobs, frozen.jobId)).state, 'completed');
  const plan = readPlan(jobs.batchPath(frozen.batchId));
  assert.deepEqual(plan.questions.map(q => [q.question_id, q.origin.split]), [[24, 'fewshot'], [0, 'test']]);
  assert.equal(plan.dataset_total, 272);
  assert.equal((await jobs.previewMaterial(frozen.batchId, jobs.batchPath(frozen.batchId), 'C')).usable, false);
  seedDocument(catalogRoot, 'field', { id: '01K00000000000000000000001', name: 'value', semantic_type: 'identifier' });
  jobs.setBatchSize(pair, 1);
  const preview = await jobs.samplePreview(pair);
  assert.equal(preview.available, 272);
  const { batchId, jobId } = await jobs.sampleConfirm(preview.previewId, randomUUID());
  assert.equal((await settled(jobs, jobId)).state, 'completed');
  const roundId = jobs.roundId(batchId);
  const schedule = await jobs.previewPlan({ roundId, strategies: ['A', 'B', 'C'] });
  assert.deepEqual(schedule.rows.map(r => r.action), ['create', 'create', 'create']);
  await jobs.confirmPlan(planCommand(schedule));
  const [{ items }] = jobs.plans(roundId);
  for (const item of items) {
    const job = await settled(jobs, item.jobId);
    assert.equal(job.state, 'completed', JSON.stringify(job));
  }
  assert.deepEqual(inputs.map(({ paths, descriptions, questionEvidence, semantic }) =>
    [paths.length, !!descriptions, questionEvidence, !!semantic]), [
    [8, false, undefined, false], [8, true, '', false], [8, false, undefined, true],
  ]);
  assert.equal(new Set(inputs.map(input => input.question)).size, 1);
  await jobs.close();
  jobs = start();
  await jobs.ready;
  const next = await jobs.samplePreview(pair);
  assert.equal(next.available, 271);
  assert.equal(next.startsRound, false);
  const { get, post } = executionApi({ file, jobs });
  const one = await get({ view: 'overview', batchId });
  const round = await get({ view: 'round-overview', resultId: roundId });
  for (const left of ['A', 'B']) {
    const pair = { left, right: 'C' };
    const summary = batchStrategies(one, 'current', pair);
    assert.equal(summary[left].report.rows[0].reason.status, left === 'A' ? 'wrong_database' : 'result_mismatch');
    assert.equal(summary.comparison.counts.rightOnly, 1);
    assert.equal(roundStrategies(round, 'current', pair).comparison.net, 1);
    assert.ok(summary.C.report.rows[0].origin.split);
  }
  jobs.setBatchSize(pair, 272);
  const tail = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
  assert.equal((await settled(jobs, tail.jobId)).state, 'completed');
  const ids = [batchId, tail.batchId].flatMap(id => readPlan(jobs.batchPath(id)).questions.map(q => q.question_id));
  assert.deepEqual(ids.sort((a, b) => a - b), Array.from({ length: 272 }, (_, i) => i));
  assert.equal(jobs.round(roundId).assigned, 272);
  await rename(source.directory, source.directory + '.offline');
  const replay = await post({ action: 'regrade', batchId, executionId: items[2].executionId });
  assert.equal((await settled(jobs, replay.jobId)).state, 'completed');
  const run = JSON.parse(await readFile(join(home, 'semantic-eval', 'regrades', replay.jobId, 'run.json')));
  assert.deepEqual(run.scorer, readPlan(jobs.batchPath(items[2].executionId)).scorer);
  assert.equal(run.scorer.limits.maxRows, 2_500_000);
  assert.equal(inputs.length, 3);
});

test('empty knowledge runs A/B over eleven candidates and the same batch later accepts only published C', async t => {
  const inputs = [];
  const f = await fixture(t, true, undefined, input => inputs.push(input));
  const store = new KnowledgeStore(join(f.directory, 'knowledge'));
  const { id: batchId } = await frozen(f, [37]);
  const original = f.jobs.batchPath(batchId);
  const before = planDigest(readPlan(original));
  await runStrategy(f.jobs, batchId);
  await runStrategy(f.jobs, batchId, await nativeTicket(f, batchId));
  assert.equal((await f.jobs.previewMaterial(batchId, original, 'C')).usable, false);
  seedDocument(store.catalogRoot, 'field', { id: '01K00000000000000000000001', name: 'value', semantic_type: 'identifier' });
  const c = await f.jobs.previewMaterial(batchId, original, 'C');
  await runStrategy(f.jobs, batchId, { strategy: 'C', previewId: c.previewId });
  assert.equal(planDigest(readPlan(original)), before);
  assert.deepEqual(inputs.map(({ paths, descriptions, questionEvidence, semantic }) =>
    [paths.length, !!descriptions, questionEvidence, !!semantic]), [
    [11, false, undefined, false], [11, true, 'private evidence', false], [11, false, undefined, true],
  ]);
  const summary = await executionApi(f).get({ view: 'overview', batchId });
  assert.equal(batchStrategies(summary, 'current', { left: 'A', right: 'C' }).comparison.counts.both, 1);
});

test('a missing or foreign C binding cannot use a populated catalog in batch or round previews', async t => {
  const f = await fixture(t, true);
  const { id: batchId } = await frozen(f);
  await nativeTicket(f, batchId);
  const other = join(f.directory, 'other');
  for (const root of [join(f.directory, 'knowledge'), other]) {
    new KnowledgeStore(root);
    seedDocument(root, 'field', { id: '01K00000000000000000000001', name: 'value', semantic_type: 'identifier' });
  }
  for (const binding of [null, other]) {
    const jobs = await f.restart(binding);
    await assert.rejects(jobs.previewMaterial(batchId, jobs.batchPath(batchId), 'C'), { code: 'semantic_source' });
    const preview = await jobs.previewPlan({ roundId: batchId, strategies: ['A', 'B', 'C'] });
    assert.deepEqual(preview.rows.map(row => row.action), ['create', 'create', 'blocked']);
    assert.ok(!preview.materials.some(item => item.counts));
  }
});

test('C preflight binds the instance catalog, rejects stale or crossed tickets and restarts with the frozen knowledge', async t => {
  const f = await fixture(t, true);
  const { jobs, directory, runRoot } = f;
  const { id: batchId } = await frozen(f, [37]);
  const { post } = executionApi(f);
  const catalog = join(directory, 'knowledge');
  new KnowledgeStore(catalog);
  const inspect = { action: 'preview-semantic', strategy: 'C', batchId, requestId: undefined };
  const add = previewId => ({ action: 'add-execution', strategy: 'C', batchId, previewId });
  await post({ ...inspect, catalogRoot: directory }, 400);
  await post({ ...inspect, action: 'preview-descriptions' }, 400);
  await post({ ...inspect, strategy: 'B' }, 400);
  await post({ ...inspect, strategy: 'D' }, 400);
  await post(add(undefined), 400);
  const empty = await post(inspect, 200);
  assert.equal(empty.usable, false);
  assert.equal((await post(add(empty.previewId), 422)).code, 'semantic_empty');
  const card = { id: '01K00000000000000000000002', title: 'sample', summary: '统计范围', status: 'active', body: '第一版\n## 依据\ndev.json' };
  seedDocument(catalog, 'domain', card);
  const first = await post(inspect, 200);
  assert.equal(first.conditions.strategy, 'C');
  assert.equal(first.usable, true);
  assert.deepEqual(first.counts, { asset: 0, field: 0, metric: 0, domain: 1 });
  assert.doesNotMatch(JSON.stringify(first), /第一版|\.yaml|knowledge\\/u);
  assert.equal((await post(add((await nativeTicket(f, batchId)).previewId), 409)).code, 'material_stale');
  assert.equal((await post({ ...add(first.previewId), strategy: 'B' }, 409)).code, 'material_stale');
  const update = body => writeFile(join(catalog, 'domain', card.id + '.yaml'), JSON.stringify({ ...card, body }));
  await update('第二版');
  assert.equal((await post(add(first.previewId), 409)).code, 'material_stale');
  assert.deepEqual(jobs.executions(batchId), []);
  const preview = await post(inspect, 200);
  const original = jobs.batchPath(batchId);
  const parent = readPlan(original);
  const snapshot = batchSnapshotDirectory(original, parent);
  await rename(snapshot, snapshot + '-moved');
  try {
    assert.equal((await post(add(preview.previewId), 422)).code, 'snapshot_mismatch');
    assert.deepEqual(jobs.executions(batchId), []);
  } finally { await rename(snapshot + '-moved', snapshot); }
  const exec = await prepareStrategy(jobs, batchId, { strategy: 'C', previewId: preview.previewId });
  const run = jobs.batchPath(exec.id);
  const plan = readPlan(run);
  assert.equal(plan.execution.material_version, preview.version);
  assert.equal(plan.prompt.version, 'bird-sqlite-v5-semantic-v1');
  const file = join(runRoot, 'semantic', preview.version, 'material.json');
  assert.match(await readFile(file, 'utf8'), /第二版/);
  await update('第三版');
  const reopened = await f.restart();
  const start = reopened.change('start', exec.id, reopened.executions(batchId).find(row => row.id === exec.id).revision, randomUUID());
  assert.equal((await settled(reopened, start.jobId)).state, 'completed');
  const { get } = executionApi(f, reopened);
  const detail = await get({ view: 'question', batchId, executionId: exec.id, questionId: 37 });
  assert.equal(detail.question.questionEvidence, undefined);
  assert.equal(detail.answer.descriptions, undefined);
  assert.equal(detail.answer.semantic.version, preview.version);
  assert.equal(detail.question.ex, 1);
  assert.equal(await readFile(join(runRoot, 'entered-37'), 'utf8'), '1');
  assert.match(await readFile(file, 'utf8'), /第二版/);
});

test('round plan checks C independently of native material and refuses drift before admitting either strategy', async t => {
  const f = await fixture(t, true);
  const { id: batchId } = await frozen(f);
  const root = join(f.directory, 'knowledge');
  new KnowledgeStore(root);
  await nativeTicket(f, batchId);
  const preview = () => f.jobs.previewPlan({ roundId: batchId, strategies: ['C', 'B'] });
  assert.deepEqual((await preview()).rows.map(row => row.action), ['create', 'blocked']);
  const seed = id => seedDocument(root, 'field', { id: '01K0000000000000000000000' + id, name: 'value' + id, semantic_type: 'identifier' });
  seed(1);
  const stale = await preview();
  seed(2);
  await assert.rejects(f.jobs.confirmPlan(planCommand(stale)), { code: 'plan_stale' });
  assert.deepEqual(f.jobs.executions(batchId), []);
  const current = await preview();
  assert.equal(current.materials.length, 2);
  assert.equal(current.materials.find(m => m.counts).counts.field, 2);
  assert.notEqual(current.rows[0].version, current.rows[1].version);
  await f.jobs.confirmPlan(planCommand(current));
  const [{ items }] = f.jobs.plans(batchId);
  assert.deepEqual(items.map(i => i.strategy), ['B', 'C']);
  for (const item of items) assert.equal((await settled(f.jobs, item.jobId)).state, 'completed');
  const { get, post } = executionApi(f);
  const pair = { left: 'B', right: 'C' };
  const data = roundStrategies(await get({ view: 'round-overview', resultId: batchId }), 'current', pair);
  assert.equal(data.comparison.paired, 2);
  assert.equal(data.C.summary.graded, 2);
  const executionId = items[1].executionId;
  const replay = await post({ action: 'regrade', batchId, executionId });
  assert.equal((await settled(f.jobs, replay.jobId)).state, 'completed');
  assert.equal(await readFile(join(f.runRoot, 'entered-37'), 'utf8'), '11');
});

test('only authorized B details expose the frozen hint', async t => {
  const f = await fixture(t, true);
  const rows = JSON.parse(await readFile(f.dataset, 'utf8'));
  rows[0].evidence = 'Use column value. password=hidden';
  rows[1].evidence = '   ';
  await writeFile(f.dataset, JSON.stringify(rows));
  await publishFixture(f.dbRoot);
  const { id: batchId } = await frozen(f);
  const { get } = executionApi(f);
  await nativeTicket(f, batchId);
  const preview = await f.jobs.previewPlan({ roundId: batchId, strategies: ['B', 'A'] });
  assert.deepEqual(preview.rows.map(r => [r.strategy, r.answers]), [['A', 2], ['B', 2]]);
  assert.equal(preview.materials.length, 1);
  await f.jobs.confirmPlan(planCommand(preview));
  const [{ items }] = f.jobs.plans(batchId);
  for (const item of items) assert.equal((await settled(f.jobs, item.jobId)).state, 'completed');
  const summary = await get({ view: 'overview', batchId });
  assert.doesNotMatch(JSON.stringify(summary), /Use column value|password=hidden/);
  assert.equal(summary.entries.length, 2);
  for (const { batch, report } of summary.entries) {
    assert.deepEqual(report.rows.map(row => row.hasEvidence), [true, false]);
    const detail = questionId => get({ view: 'question', batchId, executionId: batch.executionId, questionId });
    const first = await detail(37);
    if (batch.conditions.strategy === 'B') {
      assert.match(first.question.questionEvidence, /^Use column value/);
      assert.doesNotMatch(first.question.questionEvidence, /hidden/);
      assert.equal((await detail(1)).question.questionEvidence, '');
    } else assert.equal(first.question.questionEvidence, undefined);
  }
  const { comparison } = batchStrategies(summary, 'current', { left: 'A', right: 'B' });
  assert.equal(comparison.counts.both, 2);
  assert.deepEqual([comparison.leftBatch.executionId, comparison.rightBatch.executionId], items.map(item => item.executionId));
});

test('a damaged description version blocks B before it can request an answer', async t => {
  const f = await fixture(t, true);
  const { id: batchId } = await frozen(f);
  const { id, revision } = await prepareStrategy(f.jobs, batchId, await nativeTicket(f, batchId));
  const version = readPlan(f.jobs.batchPath(id)).execution.material_version;
  const jobs = await f.restart();
  const path = join(f.runRoot, 'descriptions', version, 'material.json');
  await chmod(path, 0o600);
  await writeFile(path, '{}');
  const receipt = jobs.change('start', id, revision, randomUUID());
  assert.equal((await settled(jobs, receipt.jobId)).code, 'material_mismatch');
  assert.deepEqual((await readdir(f.runRoot)).filter(name => name.startsWith('entered-')), []);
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
  const inspect = { action: 'preview-descriptions', batchId, strategy: 'B', requestId: undefined };
  const add = previewId => ({ action: 'add-execution', batchId, strategy: 'B', previewId });
  await post({ ...inspect, dbRoot }, 400);
  await post({ ...inspect, strategy: undefined }, 400);
  await post({ ...inspect, strategy: 'A' }, 400);
  await post({ ...inspect, strategy: 'X' }, 400);
  await post({ ...add('bad'), path: dbRoot }, 400);
  const empty = await post(inspect, 200);
  assert.deepEqual(empty.coverage.columns, [0, 11]);
  assert.equal((await post(add(empty.previewId), 422)).code, 'material_empty');
  await post({ action: 'create', previewId: empty.previewId }, 400);
  const source = join(dbRoot, 'db0', 'database_description');
  await mkdir(source);
  const csv = text => writeFile(join(source, 'sample.csv'),
    'original_column_name,column_name,column_description,data_format,value_description\nvalue,,' + text + ',,')
    .then(() => publishFixture(dbRoot));
  await csv('first');
  const old = await post(inspect, 200);
  await csv('second');
  assert.equal((await post(add(old.previewId), 409)).code, 'material_stale');
  assert.equal(jobs.executions(batchId).length, 0);
  const current = await post(inspect, 200);
  assert.notEqual(current.version, old.version);
  assert.deepEqual(current.coverage.columns, [1, 11]);
  assert.equal(current.conditions.strategy, 'B');
  const db = new DatabaseSync(join(runRoot, 'control.sqlite'));
  try {
    const update = db.prepare('UPDATE previews SET data = ? WHERE id = ?');
    const ticket = JSON.parse(db.prepare('SELECT data FROM previews WHERE id = ?').get(current.previewId).data);
    assert.equal(ticket.strategy, 'B');
    for (const strategy of ['A', undefined]) {
      update.run(JSON.stringify({ ...ticket, strategy }), current.previewId);
      assert.equal((await post(add(current.previewId), 409)).code, 'material_stale');
      assert.equal(jobs.executions(batchId).length, 0);
    }
  } finally { db.close(); }
  const command = { ...add((await post(inspect, 200)).previewId), requestId: randomUUID() };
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
  const overview = () => get({ view: 'overview', batchId });
  const empty = await overview();
  assert.deepEqual(empty.entries, []);
  assert.deepEqual(empty.availableStrategies, ['A', 'B', 'C']);
  assert.equal(empty.datasetLabel, jobs.config().datasets.get('dev').label);
  await post({ action: 'add-execution', batchId }, 400);
  await post({ action: 'start', batchId, expectedRevision: jobs.batches()[0].revision }, 409);
  await get({ view: 'report', batchId }, 400);
  const create = { action: 'add-execution', batchId, requestId: randomUUID(), ...await nativeTicket(f, batchId) };
  const [first, replay] = await Promise.all([post(create), post(create)]);
  assert.equal(first.jobId, replay.jobId);
  assert.equal((await post({ ...create, strategy: 'C' }, 409)).code, 'conflict');
  assert.equal((await post({ ...create, previewId: randomUUID() }, 409)).code, 'conflict');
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
  const activity = async () => (await get({ view: 'batches' })).batches.find(item => item.batchId === batchId);
  const active = await activity();
  assert.equal(active.controlState, 'frozen');
  assert.equal(active.hasActiveExecution, true);
  assert.deepEqual(active.regradeCounts, {});
  assert.equal((await overview()).entries[0].batch.controlState, 'running');
  await post({ action: 'pause', ...target, expectedRevision: running.revision });
  assert.equal((await activity()).hasActiveExecution, true);
  await writeFile(join(runRoot, 'release-' + ids[0]), '');
  assert.equal((await settled(jobs, started.jobId)).state, 'paused');
  assert.equal((await get({ view: 'report', ...target })).summary.graded, 1);
  const partial = await overview();
  const whole = async () => roundStrategies(await get({ view: 'round-overview', resultId: current.roundId }), 'current');
  const paused = await whole();
  assert.deepEqual([paused.A.missing, paused.B.summary.graded, paused.B.pending, paused.comparison.net], [2, 1, 1, null]);
  assert.equal(paused.batches[0].B.batch.controlState, 'paused');
  const pausedBatch = await activity();
  assert.equal(pausedBatch.hasActiveExecution, false);
  assert.equal(pausedBatch.executionJobs, active.executionJobs);
  assert.deepEqual(partial.entries.map(({ batch, report }) => [batch.conditions.strategy, batch.controlState,
    batch.executionId, report.summary.graded, report.descriptions.assigned]), [['B', 'paused', first.executionId, 1, 2]]);
  const resumed = await post({ action: 'resume', ...target, expectedRevision: jobs.executions(batchId)[0].revision });
  assert.equal((await settled(jobs, resumed.jobId)).state, 'completed');
  assert.equal((await activity()).executionJobs, pausedBatch.executionJobs + 1);
  const original = (await whole()).B;
  assert.deepEqual(original.summary.endToEnd, { numerator: 1, denominator: 2 });
  assert.ok(original.rows.every(row => row.executionId === first.executionId && row.batchId === batchId));
  assert.deepEqual(jobs.round(current.roundId).graded, { A: 0, B: 2, C: 0 });
  assert.deepEqual(jobs.executions(batchId).map(row => row.strategy), ['B']);
  await rm(join(runRoot, 'wrong-database-37'));
  const second = await runStrategy(jobs, batchId);
  const a = readPlan(jobs.batchPath(second)), b = readPlan(jobs.batchPath(first.executionId));
  assert.deepEqual(a.questions, b.questions);
  assert.deepEqual(a.snapshot, b.snapshot);
  assert.equal(a.snapshot_id, b.snapshot_id);
  assert.notEqual(a.prompt.version, b.prompt.version);
  const { A: basic, B: native, comparison } = batchStrategies(await overview(), 'current');
  assert.equal(comparison.paired, 2);
  assert.equal(comparison.net, -1);
  const { leftBatch, rightBatch, ...expected } = comparison;
  assert.equal(leftBatch.executionId, second);
  assert.equal(rightBatch.executionId, first.executionId);
  await get({ view: 'compare', batchId, left: second, right: first.executionId, basis: 'current' }, 400);
  await get({ view: 'result', resultId: current.roundId, strategy: 'B' }, 400);
  const unreadable = join(jobs.batchPath(second), 'questions', '37', 'score', 'results.json');
  await rename(unreadable, unreadable + '.held');
  try {
    const { entries: [ok, broken] } = await overview();
    assert.deepEqual(ok.report, native.report);
    assert.equal(broken.batch.availability, 'unavailable');
    assert.equal(broken.report, undefined);
    assert.ok(broken.batch.message);
    const damaged = await whole();
    assert.equal(damaged.A.unavailable, 2);
    assert.deepEqual(damaged.B.summary, original.summary);
    assert.equal(damaged.comparison.paired, 0);
  } finally { await rename(unreadable + '.held', unreadable); }
  assert.deepEqual((await overview()).entries[1].report, basic.report);
  assert.deepEqual((await whole()).comparison, expected);
  assert.equal((await get({ view: 'question', ...target, questionId: 37 })).question.predictedDb, 'db1');
  assert.equal((await get({ view: 'question', batchId, executionId: second, questionId: 37 })).question.predictedDb, 'db0');
  const beforeRegrade = await activity();
  const regrade = await post({ action: 'regrade', ...target });
  assert.equal((await settled(jobs, regrade.jobId)).state, 'completed');
  const afterRegrade = await activity();
  assert.equal(afterRegrade.executionJobs, beforeRegrade.executionJobs);
  assert.deepEqual(afterRegrade.regradeCounts, { B: { started: 1, settled: 1 } });
  assert.equal((await get({ view: 'regrade', jobId: regrade.jobId })).executionId, first.executionId);
  const scope = { view: 'result-regrade', resultId: current.roundId };
  assert.equal((await get({ ...scope, strategy: 'A' })).rows.length, 0);
  assert.equal((await get({ ...scope, strategy: 'B' })).rows.length, 2);
  await get(scope, 400);
  const refreshed = await whole();
  assert.deepEqual(refreshed.A.summary.endToEnd, { numerator: 2, denominator: 2 });
  assert.deepEqual(refreshed.B.rows, original.rows);
  assert.deepEqual((await jobs.sampling(pair)).current.graded, { A: 2, B: 2, C: 0 });
  assert.equal((await jobs.samplePreview(pair)).startsRound, true);
  const extra = await frozen(f);
  await get({ view: 'report', batchId: extra.id, executionId: second }, 404);
  await get({ view: 'report', batchId, executionId: batchId }, 400);
  await post({ ...start, batchId: extra.id }, 404);
  await get({ view: 'report', batchId, executionId: '../other' }, 400);
  await get({ view: 'report', batchId: first.executionId }, 400);
  const reopened = await f.restart();
  assert.equal((await executionApi(f, reopened).post(create)).jobId, first.jobId);
  assert.deepEqual(reopened.executions(batchId).map(e => e.state), ['completed', 'completed']);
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

test('A/B regrades and identical attempt numbers stay bound to the selected execution', async t => {
  const f = await fixture(t, true);
  const { id: basic, batch_id: batchId } = await prepared(f, [37]);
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
    });
  }
  const target = { batchId, executionId: child.executionId };
  await post({ action: 'regrade', ...target, incorrectOnly: true }, 400);
  const regrade = await post({ action: 'regrade', ...target });
  assert.equal((await settled(f.jobs, regrade.jobId)).state, 'completed');
  const left = await get({ view: 'question', batchId, executionId: basic, questionId: 37 });
  const right = await get({ view: 'question', ...target, questionId: 37 });
  assert.deepEqual([left.answer.sessionId, right.answer.sessionId], sessionIds);
  assert.deepEqual([left.result.ex, right.result.ex, right.question.birdEx], [1, 1, 0]);
  const overview = await get({ view: 'overview', batchId });
  assert.equal(batchStrategies(overview, 'current').comparison.counts.both, 1);
  assert.equal(batchStrategies(overview, 'bird').comparison.counts.neither, 1);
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
  assert.deepEqual(jobs.round(roundId).graded, { A: 0, B: 0, C: 0 });
  assert.deepEqual((await get({ view: 'results' })).completed, []);
  const overview = () => get({ view: 'round-overview', resultId: roundId });
  const empty = await overview();
  assert.deepEqual(empty.batches.map(row => [row.parent.batchId, row.questionIds.length, row.entries.length]),
    [[first, 1, 0], [second, 1, 0]]);
  const a = await runStrategy(jobs, first);
  const b = await runStrategy(jobs, second, await nativeTicket(f, second));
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
    for (const report of [split[strategy], await get({ view: 'result-regrade', resultId: roundId, strategy })]) {
      assert.deepEqual(report.rows.map(row => [row.batchId, row.executionId]), [[batchId, executionId]]);
      assert.equal(report.summary.planned, 2);
      assert.equal(report.summary.graded, 1);
    }
  }
  const otherB = await runStrategy(jobs, first, await nativeTicket(f, first));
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
  const b = await runStrategy(jobs, first.batchId, await nativeTicket(f, first.batchId));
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

test('broken execution links remain occupied and unavailable in both round and batch views', async t => {
  const f = await fixture(t, true);
  const { jobs } = f;
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const sample = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
  await settled(jobs, sample.jobId);
  const { get } = executionApi(f);
  const db = new DatabaseSync(join(f.runRoot, 'control.sqlite'));
  try {
    for (const batchId of [sample.batchId, (await frozen(f)).id]) {
      const resultId = jobs.roundId(batchId) ?? batchId;
      const a = await runStrategy(jobs, batchId);
      await runStrategy(jobs, batchId, await nativeTicket(f, batchId));
      const whole = async () => roundStrategies(await get({ view: 'round-overview', resultId }), 'current');
      const set = db.prepare('UPDATE execution_links SET original = ? WHERE execution_id = ?');
      const original = jobs.batchPath(batchId);
      set.run(original + '.moved', a);
      try {
        const data = await whole();
        assert.deepEqual([data.A.missing, data.A.unavailable, data.B.summary.graded], [0, 2, 2]);
        assert.equal(data.reasons.get('A 报告不可用'), 2);
        const option = (await get({ view: 'results' })).rounds.find(r => r.resultId === resultId);
        assert.ok(option.completedAt && option.unavailable);
        const batch = await get({ view: 'overview', batchId });
        assert.deepEqual(batch.availableStrategies, ['C']);
        const broken = batch.entries.find(e => e.batch.conditions.strategy === 'A');
        assert.equal(broken.batch.availability, 'unavailable');
        assert.equal(broken.report, undefined);
        assert.equal(broken.batch.actions?.length ?? 0, 0);
        await get({ view: 'question', batchId, executionId: a, questionId: 37 }, 404);
      } finally { set.run(original, a); }
      assert.equal((await whole()).comparison.paired, 2);
    }
  } finally { db.close(); }
});

test('full fixed directory flags a missing execution plan on cold and warm reads', async t => {
  const f = await fixture(t, true);
  const { id: batchId } = await frozen(f);
  const id = await runStrategy(f.jobs, batchId);
  const path = join(f.jobs.batchPath(id), 'batch.json');
  const { get } = executionApi(f);
  for (const phase of ['cold', 'warm']) {
    await rename(path, path + '.held');
    try {
      const data = await get({ view: 'results' });
      assert.equal(data.rounds[0].resultId, batchId);
      assert.equal(data.rounds[0].unavailable, true, phase);
      assert.equal(data.rounds[0].completedAt, undefined);
      const source = data.completed.find(r => r.resultId === id);
      assert.equal(source?.unavailable, true, phase);
      assert.equal(source.unavailableSource, id);
      assert.equal(source?.strategy, 'A');
    } finally { await rename(path + '.held', path); }
    assert.ok((await get({ view: 'results' })).rounds[0].completedAt);
  }
  const parent = join(f.jobs.batchPath(batchId), 'batch.json');
  await rename(parent, parent + '.held');
  try {
    const { completed } = await get({ view: 'results' });
    assert.equal(completed.find(row => row.resultId === id).unavailableSource, batchId);
  } finally { await rename(parent + '.held', parent); }
});

test('fixed B first has no implicit run and concurrent A creation accepts only one writer', async t => {
  const f = await fixture(t, true);
  const { jobs } = f;
  const { post, get } = executionApi(f);
  const { id: batchId } = await frozen(f, [1, 37]);
  const parent = (await get({ view: 'batches' })).batches[0];
  assert.equal(parent.executionId, undefined);
  assert.deepEqual(parent.actions, []);
  assert.deepEqual((await get({ view: 'executions', batchId })).availableStrategies, ['A', 'B', 'C']);
  const b = await runStrategy(jobs, batchId, await nativeTicket(f, batchId));
  assert.deepEqual(jobs.executions(batchId).map(e => e.strategy), ['B']);
  assert.deepEqual(readPlan(jobs.batchPath(b)).questions.map(q => q.question_id), [1, 37]);
  const standalone = (await get({ view: 'results' })).completed[0];
  assert.deepEqual((await get({ view: 'results' })).rounds.map(r => r.resultId), [batchId]);
  const fixed = await get({ view: 'round-overview', resultId: batchId });
  assert.deepEqual(fixed.batches[0].questionIds, [1, 37]);
  assert.equal(fixed.batches[0].entries[0].batch.executionId, b);
  await get({ view: 'round-overview', resultId: b }, 400);
  await get({ view: 'round-overview', resultId: batchId, strategy: 'B' }, 400);
  assert.equal(standalone.strategy, 'B');
  assert.equal(standalone.resultId, b);
  const result = roundStrategies(fixed, 'current').B;
  assert.equal(result.rows.length, 2);
  assert.ok(result.rows.every(row => row.batchId === batchId && row.executionId === b));
  await get({ view: 'result-regrade', resultId: b }, 400);
  const cmd = { action: 'add-execution', batchId, strategy: 'A', requestId: randomUUID() };
  const [one, two] = await Promise.all([post(cmd), post({ ...cmd, requestId: randomUUID() }, 409)]);
  assert.equal(two.code, 'strategy_exists');
  assert.equal((await post(cmd)).jobId, one.jobId);
  const db = new DatabaseSync(join(f.runRoot, 'control.sqlite'));
  try {
    db.prepare('UPDATE receipts SET input = ? WHERE id = ?').run(JSON.stringify([cmd.action, batchId]), cmd.requestId);
    assert.equal((await post(cmd, 409)).code, 'conflict');
  } finally { db.close(); }
  assert.equal((await settled(jobs, one.jobId)).state, 'completed');
  assert.deepEqual((await get({ view: 'executions', batchId })).availableStrategies, ['C']);
  assert.equal(jobs.executions(batchId).length, 2);
  assert.equal((await get({ view: 'report', batchId, executionId: one.executionId })).summary.published, 0);
});

test('contradictory formal reasons and scores are isolated before grouping or evidence reads', async t => {
  const f = await fixture(t, true);
  const { jobs } = f;
  const { get } = executionApi(f);
  const batchId = (await frozen(f)).id;
  const a = await runStrategy(jobs, batchId);
  const b = await runStrategy(jobs, batchId, await nativeTicket(f, batchId));
  const file = join(jobs.batchPath(a), 'questions', '37', 'score', 'results.json');
  const original = await readFile(file);
  const [result] = JSON.parse(original);
  assert.equal(result.ex, 1);
  const read = async () => roundStrategies(await get({ view: 'round-overview', resultId: batchId }), 'current');
  for (const change of [{ status: 'wrong_database' }, { ex: 0 }, { status: 'timeout', stage: 'reference', ex: 0 }]) {
    await writeFile(file, JSON.stringify([{ ...result, ...change }]));
    await get({ view: 'question', batchId, executionId: a, questionId: 1 }, 422);
    assert.equal((await get({ view: 'question', batchId, executionId: b, questionId: 1 })).question.questionId, 1);
    const round = await read();
    assert.equal(round.A.unavailable, 2);
    assert.equal(round.B.summary.graded, 2);
    assert.equal(round.comparison.paired, 0);
    await get({ view: 'question', batchId, executionId: a, questionId: 37 }, 422);
  }
  await writeFile(file, original);
  assert.equal((await get({ view: 'question', batchId, executionId: a, questionId: 1 })).question.questionId, 1);
  assert.equal((await read()).comparison.paired, 2);
  const db = new DatabaseSync(join(f.runRoot, 'control.sqlite'));
  const update = db.prepare('UPDATE batches SET state = ? WHERE id = ?');
  try {
    for (const state of ['preparing', 'prepare_failed']) {
      update.run(state, a);
      await get({ view: 'question', batchId, executionId: a, questionId: 1 }, 422);
      await get({ view: 'report', batchId, executionId: a }, 422);
      const batch = batchStrategies(await get({ view: 'overview', batchId }), 'current');
      assert.equal(batch.A.report, undefined);
      assert.equal(batch.comparison, undefined);
      await get({ view: 'result-regrade', resultId: a, strategy: 'A' }, 422);
      assert.equal((await read()).B.summary.graded, 2);
    }
  } finally { update.run('completed', a); db.close(); }
  assert.equal((await read()).comparison.paired, 2);
});

test('a verified original BIRD comparison survives a later current EX failure without changing official coverage', async t => {
  const f = await fixture(t, true);
  const { jobs, runRoot } = f;
  const { get } = executionApi(f);
  const { id: batchId } = await frozen(f, [37]);
  const right = await runStrategy(jobs, batchId, await nativeTicket(f, batchId));
  await writeFile(join(runRoot, 'null-score'), '');
  await writeFile(join(runRoot, 'wrong-database-37'), '');
  const { id: left, revision } = await prepareStrategy(jobs, batchId);
  const started = jobs.change('start', left, revision, randomUUID());
  assert.equal((await settled(jobs, started.jobId)).code, 'run_failed');
  const overview = await get({ view: 'overview', batchId });
  const current = batchStrategies(overview, 'current').comparison;
  assert.equal(current.rightBatch.executionId, right);
  assert.equal(current.paired, 0);
  assert.equal(current.rows[0].reason, '缺少有效判分');
  assert.deepEqual(current.left.overall, { numerator: 0, denominator: 0 });
  const bird = batchStrategies(overview, 'bird').comparison;
  assert.equal(bird.paired, 1);
  assert.equal(bird.rows[0].outcome, 'rightOnly');
  assert.deepEqual(bird.left.overall, { numerator: 0, denominator: 1 });
  assert.deepEqual(bird.right.overall, { numerator: 1, denominator: 1 });
  const { entries: [b, a] } = overview;
  assert.deepEqual([a.report.summary.graded, b.report.summary.graded], [0, 1]);
  assert.deepEqual([a.report.rows[0].ex, a.report.rows[0].birdEx], [null, 0]);
  const detail = await get({ view: 'question', batchId, executionId: left, questionId: 37 });
  assert.deepEqual([detail.question.ex, detail.question.birdEx], [null, 0]);
  await get({ view: 'round-overview', resultId: batchId }, 422); // Partial fixed selection.
  const round = { total: 1, assigned: 1, batches: [{ parent: { planned: 1 }, questionIds: [37], entries: [b, a] }] };
  assert.equal(roundStrategies(round, 'current').comparison.paired, 0);
  const original = roundStrategies(round, 'bird');
  assert.equal(original.comparison.counts.rightOnly, 1);
  assert.equal(original.A.summary.graded, 0);
  const file = join(jobs.batchPath(left), 'questions', '37', 'score', 'results.json');
  const grades = JSON.parse(await readFile(file, 'utf8'));
  grades[0].scorer_version = 'unknown';
  await writeFile(file, JSON.stringify(grades));
  const unknown = roundStrategies({ ...round, batches: [{ ...round.batches[0], ...await get({ view: 'overview', batchId }) }] }, 'bird');
  assert.equal(unknown.A.mixedVersions, true);
  assert.equal(unknown.comparison.paired, 0);
  assert.equal(unknown.reasons.get('评分版本未知'), 1);
});

test('complete evaluation results aggregate unequal batches and keep the previous result during the next round', async (t) => {
  const { jobs, runRoot, dataset, dbRoot, file } = await fixture(t, true);
  const questions = JSON.parse(await readFile(dataset, 'utf8'));
  questions.push({ ...questions[1], question_id: 2, question: 'Fixture question 2' });
  await writeFile(dataset, JSON.stringify(questions));
  await publishFixture(dbRoot);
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

test('adding B to a sampled batch preserves frozen inputs and grades across restart', async t => {
  const f = await fixture(t, true);
  const { jobs, runRoot } = f;
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const receipt = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
  await settled(jobs, receipt.jobId);
  const { batchId } = receipt;
  const roundId = jobs.roundId(batchId);
  await writeFile(join(runRoot, 'wrong-database-37'), '');
  const a = await runStrategy(jobs, batchId);
  await nativeTicket(f, batchId);
  const { get, post } = executionApi(f);
  assert.deepEqual((await get({ view: 'overview', batchId })).availableStrategies, ['B', 'C']);
  for (const choice of [{ strategy: 'D', previewId: randomUUID() }, { strategy: 'X' }, { strategy: 'constructor' }, { strategy: 'B' }, { strategy: 'A', previewId: randomUUID() }]) {
    await post({ action: 'add-execution', batchId, ...choice }, 400);
  }
  const paths = [join(jobs.batchPath(batchId), 'batch.json'), join(jobs.batchPath(a), 'batch.json'),
    ...f.ids.map(id => join(jobs.batchPath(a), 'questions', String(id), 'score', 'results.json'))];
  const snapshot = () => Promise.all(paths.map(path => readFile(path)));
  const before = await snapshot();
  await jobs.close();
  const args = ['tests/support/bird-extension.mjs', f.file, batchId, roundId, a];
  await promisify(execFile)(process.execPath, args);
  assert.deepEqual(await snapshot(), before);
  const restarted = await f.restart();
  assert.deepEqual(restarted.round(roundId).graded, { A: 2, B: 2, C: 0 });
});

test('a restarted store retains sampling settings, strategy results and incomplete staging files', async t => {
  const f = await fixture(t, true);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  f.jobs.setBatchSize(pair, 5);
  const { batchId, jobId } = await f.jobs.sampleConfirm((await f.jobs.samplePreview(pair)).previewId, randomUUID());
  await settled(f.jobs, jobId);
  const b = await runStrategy(f.jobs, batchId, await nativeTicket(f, batchId));
  const resultId = f.jobs.roundId(batchId);
  await f.jobs.close();
  const staging = join(f.runRoot, 'batches', '.interrupted-preparation');
  await mkdir(staging);
  await writeFile(join(staging, 'batch.json'), 'unfinished');
  const jobs = await f.restart();
  const { get } = executionApi(f, jobs);
  assert.equal((await jobs.sampling(pair)).batchSize, 5);
  assert.deepEqual(jobs.round(resultId).graded, { A: 0, B: 2, C: 0 });
  assert.equal((await get({ view: 'overview', batchId })).entries[0].batch.executionId, b);
  const round = await get({ view: 'round-overview', resultId });
  assert.equal(round.batches[0].entries[0].batch.executionId, b);
  await get({ view: 'result-regrade', resultId }, 400);
  assert.equal(roundStrategies(round, 'current').B.summary.graded, 2);
  const a = await runStrategy(jobs, batchId);
  const report = await get({ view: 'overview', batchId });
  assert.deepEqual(report.entries.map(e => e.batch.executionId), [b, a]);
  assert.equal(await readFile(join(staging, 'batch.json'), 'utf8'), 'unfinished');
});

test('current control tables with SQLite quoting retain foreign keys and active job exclusion', async t => {
  const { evaluationSchema } = await import('../packages/semantic-plugin/src/evaluation-schema.ts');
  const { directory } = await birdFixture(t);
  const file = join(directory, 'control.sqlite');
  const db = new DatabaseSync(file);
  db.exec(evaluationSchema.replace('TABLE IF NOT EXISTS execution_links', 'TABLE IF NOT EXISTS "execution_links"'));
  db.close();
  const control = new EvaluationControl(directory);
  try {
    assert.throws(() => control.db.exec("INSERT INTO sample_grades VALUES ('absent', 1)"), /FOREIGN KEY/);
    control.insertJob('batch', 'start', {});
    assert.throws(() => control.insertJob('batch', 'resume', {}), /UNIQUE/);
    assert.throws(() => control.insertJob('batch', 'sample-confirm', {}), /UNIQUE/);
  } finally { control.close(); }
});

test('blank stores initialize, while missing tables, columns, keys and single-writer constraints fail read-only', async t => {
  const { directory } = await birdFixture(t);
  const file = join(directory, 'control.sqlite');
  await writeFile(file, '');
  const blank = new EvaluationControl(directory);
  assert.deepEqual(blank.batches(), []);
  blank.close();
  const original = await readFile(file);
  for (const damage of [
    'DROP TABLE sample_grades',
    'ALTER TABLE sample_rounds DROP COLUMN question_order',
    'ALTER TABLE jobs DROP COLUMN output',
    'DROP TABLE containers; CREATE VIEW containers AS SELECT id AS batch_id, model AS data FROM batches',
    'DROP TABLE sample_settings; CREATE TABLE sample_settings (dataset_id TEXT NOT NULL, model_id TEXT NOT NULL, batch_size INTEGER NOT NULL, revision INTEGER NOT NULL)',
    'ALTER TABLE sample_questions ADD COLUMN graded INTEGER NOT NULL DEFAULT 0',
    "PRAGMA foreign_keys=OFF; INSERT INTO sample_grades VALUES ('absent', 1)",
    'DROP INDEX active_sample_job',
    "DROP INDEX active_regrade_job; CREATE UNIQUE INDEX active_regrade_job ON jobs(batch_id) WHERE state='completed'",
    "INSERT INTO batches(id, label, planned, model_id, model_label, model, state, revision, latest_job) VALUES('unbound','x',1,'m','m','{}','completed',1,'j')",
  ]) {
    await writeFile(file, original);
    const db = new DatabaseSync(file);
    try { db.exec(damage); } finally { db.close(); }
    const before = await readFile(file);
    const files = await readdir(directory);
    assert.throws(() => new EvaluationControl(directory), { code: 'unsupported_store' }, damage);
    assert.deepEqual(await readFile(file), before, damage);
    assert.deepEqual(await readdir(directory), files, damage);
  }
});

test('a missing execution plan_digest rejects a populated store before enabling WAL or starting a worker', async t => {
  const f = await fixture(t, true);
  await prepared(f);
  await f.jobs.close();
  const file = join(f.runRoot, 'control.sqlite');
  const db = new DatabaseSync(file);
  db.exec('ALTER TABLE execution_links DROP COLUMN plan_digest; PRAGMA journal_mode=DELETE');
  db.close();
  const before = await readFile(file);
  const files = await readdir(f.runRoot);
  const jobs = new EvaluationJobs(f.file, f.directory);
  try {
    await assert.rejects(jobs.ready, { code: 'unsupported_store' });
    assert.equal(jobs.available, false);
    assert.equal((await executionApi(f, jobs).get({ view: 'batches' }, 422)).code, 'unsupported_store');
  } finally { await jobs.close(); }
  assert.deepEqual(await readFile(file), before);
  assert.deepEqual(await readdir(f.runRoot), files);
});

test('unsupported evaluation stores are refused before recovery or WAL changes', async t => {
  const { evaluationSchema } = await import('../packages/semantic-plugin/src/evaluation-schema.ts');
  const { directory: home } = await birdFixture(t);
  const directory = join(home, 'semantic-eval');
  await mkdir(join(directory, 'batches'), { recursive: true });
  const file = join(home, 'config.json');
  const db = join(directory, 'control.sqlite');
  await writeFile(file, JSON.stringify({ version: 1, runRoot: directory }));
  for (const schema of [
    ...["'A', 'B'", "'A', 'B', 'C'", "'A', 'B', 'C', 'D'"].map(ids =>
      evaluationSchema.replace('CONSTRAINT bird_strategy_v3 ', '').replace("'A', 'B', 'C'", ids)),
    evaluationSchema.replace('strategy TEXT NOT NULL', 'strategy TEXT'),
    evaluationSchema.replace('batch_id TEXT NOT NULL REFERENCES batches(id)', 'batch_id TEXT NOT NULL'),
    "CREATE TABLE batches(id TEXT PRIMARY KEY); INSERT INTO batches VALUES('original')",
    `CREATE TABLE batches(id TEXT PRIMARY KEY, frozen_digest TEXT, state TEXT);
     CREATE TABLE execution_links(execution_id TEXT, batch_id TEXT, strategy TEXT, source_digest TEXT);
     INSERT INTO batches VALUES('original', NULL, 'completed')`,
  ]) {
    const old = new DatabaseSync(db);
    old.exec(schema);
    old.close();
    const before = await readFile(db);
    const files = await readdir(directory);
    const jobs = new EvaluationJobs(file, home);
    await assert.rejects(jobs.ready, { code: 'unsupported_store' });
    const res = new EvaluationReader(file, jobs).fetch(new Request('http://localhost/?view=batches'));
    assert.equal(res.status, 422);
    assert.match((await res.json()).message, /不支持旧版/);
    await jobs.close();
    assert.deepEqual(await readFile(db), before);
    assert.deepEqual(await readdir(directory), files);
    await rm(db);
  }
  await writeFile(db, 'damaged SQLite header');
  assert.throws(() => new EvaluationControl(directory), { code: 'unsupported_store' });
  assert.equal(await readFile(db, 'utf8'), 'damaged SQLite header');
  await rm(db);
  const orphan = join(directory, 'batches', 'orphan');
  await mkdir(orphan);
  await writeFile(join(orphan, 'batch.json'), '{}');
  assert.throws(() => new EvaluationControl(directory), { code: 'unsupported_store' });
  await assert.rejects(access(db), { code: 'ENOENT' });
  assert.equal(await readFile(join(orphan, 'batch.json'), 'utf8'), '{}');
  await writeFile(file, JSON.stringify({ version: 1, legacyBatches: [{ path: directory }] }));
  assert.throws(() => managedEvaluationConfig(file, directory), { code: 'unsupported_store' });
});

test('sampling allocates 1534 question IDs without overlap and counts each execution grade once', async (t) => {
  let control;
  t.after(() => control?.close());
  const { directory, model } = await birdFixture(t);
  control = new EvaluationControl(directory);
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
      control.db.prepare("UPDATE batches SET frozen_digest = 'digest', state = 'frozen' WHERE id = ?").run(batchId);
      const executionId = randomUUID();
      control.db.prepare(`INSERT INTO batches(id, label, planned, model_id, model_label, model, state, revision, latest_job)
        VALUES (?, 'A', ?, 'fixture', 'Fixture', '{}', 'completed', 1, 'synthetic')`).run(executionId, size);
      control.db.prepare("INSERT INTO execution_links VALUES (?, ?, 'source', 'digest', 'published', 'A')").run(executionId, batchId);
      rounds.allocate(data, batchId);
      for (const id of data.questionIds) {
        assert.equal(seen.has(id), false);
        seen.add(id);
        rounds.grade(executionId, id);
        rounds.grade(executionId, id);
      }
    });
  }
  assert.deepEqual([...seen].sort((a, b) => a - b), questionIds);
  const { current, rounds: history } = rounds.sampling(source, scope);
  assert.equal(history.length, 1);
  assert.equal(current.graded.A, 1534);
  assert.equal(current.remaining, 0);
  assert.equal(rounds.preview(source).startsRound, true);
  assert.equal(control.batches().length, 8);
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
  await publishFixture(f.dbRoot);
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
  await publishFixture(f.dbRoot);
  assert.equal((await jobs.sampling(pair)).current, undefined);
  assert.equal((await jobs.samplePreview(pair)).startsRound, true);
  await writeFile(f.dataset, original);
  await publishFixture(f.dbRoot);
  const beforeSnapshot = await jobs.samplePreview(pair);
  const db = new DatabaseSync(join(f.dbRoot, 'db5', 'db5.sqlite'));
  db.exec('UPDATE sample SET value = 123');
  db.close();
  await publishFixture(f.dbRoot);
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
  const overview = async () => roundStrategies(await executionApi(f, jobs).get({ view: 'round-overview', resultId: roundId }), 'current');
  const reserved = await overview();
  assert.deepEqual([reserved.frozen, reserved.unassigned, reserved.reasons.get('尚未冻结')], [0, 0, 2]);
  await assert.rejects(jobs.samplePreview(pair), { code: 'sampling_pending' });
  assert.equal(jobs.round(roundId).remaining, 0);
  assert.equal(jobs.round(roundId).graded.A, 0);
  await utimes(join(f.dbRoot, 'db5', 'db5.sqlite'), new Date(), new Date());
  await publishFixture(f.dbRoot);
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
  const failed = await overview();
  assert.deepEqual([failed.frozen, failed.A.summary.infrastructure, failed.A.summary.graded], [2, 2, 0]);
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
  await publishFixture(dbRoot);
  const second = await preview();
  const db = new DatabaseSync(join(dbRoot, 'db1', 'db1.sqlite'));
  db.exec('BEGIN IMMEDIATE; UPDATE sample SET value = 7');
  try { await assert.rejects(preview(), { code: 'invalid_source' }); }
  finally { db.exec('ROLLBACK'); }
  db.exec('UPDATE sample SET value = 8');
  db.close();
  expectStale(second.previewId);
  await publishFixture(dbRoot);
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
  for (const extra of [{ protocol: 'openai' }, { endpoint: 'https://model.invalid' }, { credential: { kind: 'env', variable: 'PRIVATE_KEY' } }]) {
    const [original] = config.models;
    config.models = [{ ...original, ...extra }];
    await save();
    assert.throws(() => managedEvaluationConfig(file, directory), /Invalid DSH evaluation model/u);
    config.models = [original];
  }
});

test('an empty registration uses the canonical DSH home for the default run root', async (t) => {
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

test('managed batches reuse the fixed source and keep using the original version after an update', async (t) => {
  const f = await fixture(t, true);
  const { jobs, runRoot } = f;
  const alternate = join(f.directory, 'alternate');
  await cp(f.dbRoot, alternate, { recursive: true });
  f.config.datasets = [{ id: 'alternate', label: 'Ignored', datasetFile: f.dataset, dbRoot: alternate }];
  await f.save();
  const first = await prepared(f);
  const run = jobs.batchPath(first.id);
  const plan = readPlan(run);
  assert.equal(plan.format_version, 3);
  const versions = join(runRoot, 'snapshots');
  const databases = join(versions, plan.snapshot_id, 'databases');
  const file = join(databases, 'db0', 'db0.sqlite');
  const before = await stat(file);
  await assert.rejects(jobs.preview({ datasetId: 'alternate', modelId: 'fixture', questionIds: [1] }), { code: 'unknown_option' });
  const preview = await jobs.preview({ datasetId: 'dev', modelId: 'fixture', questionIds: [1] });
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
  await publishFixture(f.dbRoot);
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
  await t.waitFor(() => assert.equal(f.jobs.available, false));
  assert.equal(f.jobs.busy, false, 'an abandoned receipt must not prevent restarting the host');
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
  assert.equal(f.jobs.busy, true, 'the current question is still in flight');
  await writeFile(join(f.runRoot, 'release-37'), '');
  assert.equal((await settled(f.jobs, pause.jobId)).state, 'completed');
  assert.equal(f.jobs.busy, false);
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

test('recovery cleans only the container matching the persisted daemon and ownership label', {
  skip: process.env.BIRD_TEST_CONTAINER !== '1',
}, async (t) => {
  const image = await localAnswerImage();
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
  await nativeTicket(f, batchId);
  return { ...f, allocate, batchId, roundId,
    plan: (...strategies) => f.jobs.previewPlan({ roundId, strategies }),
    calls: async () => (await readdir(f.runRoot)).filter(name => name.startsWith('entered-')) };
}

function planCommand({ roundId, previewId }, ...continueIds) {
  return { roundId, requestId: randomUUID(), previewId, continueIds };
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
  const b = await runStrategy(jobs, tail, await nativeTicket(f, tail));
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
  await appendFile(join(f.dbRoot, 'db0', 'database_description', 'sample.csv'), 'changed');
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

test('round plan on 1534 questions schedules only 934 B answers and preserves 2134 completed grades', {
  skip: process.env.BIRD_TEST_SCALE !== '1', timeout: 180_000,
}, async t => {
  const f = await fixture(t, true);
  const { jobs, runRoot } = f;
  const [row] = JSON.parse(await readFile(f.dataset, 'utf8'));
  await writeFile(f.dataset, JSON.stringify(Array.from({ length: 1534 }, (_, question_id) =>
    ({ ...row, question_id, question: 'Synthetic question ' + question_id }))));
  await publishFixture(f.dbRoot);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const batches = [], completed = [];
  for (let n = 0; n < 8; n++) {
    const receipt = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
    assert.equal((await settled(jobs, receipt.jobId)).state, 'completed');
    const batchId = receipt.batchId;
    batches.push(batchId);
    for (const strategy of n < 3 ? ['A', 'B'] : ['A']) {
      const { id } = await prepareStrategy(jobs, batchId, strategy === 'B' ? await nativeTicket(f, batchId) : undefined);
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
  const db = new DatabaseSync(join(runRoot, 'control.sqlite'));
  db.exec(`BEGIN;
    UPDATE batches SET state = 'completed' WHERE frozen_digest IS NULL;
    INSERT INTO sample_grades SELECT execution_id, question_id FROM sample_questions JOIN execution_links USING(batch_id);
    COMMIT`);
  db.close();
  const roundId = jobs.roundId(batches[0]);
  const original = { A: 1534, B: 600, C: 0 };
  assert.deepEqual(jobs.round(roundId).graded, original);
  const catalog = new KnowledgeStore(join(f.directory, 'knowledge'));
  seedDocument(catalog.catalogRoot, 'field', { id: '01K00000000000000000000001', name: 'value', semantic_type: 'identifier' });
  const semantic = await jobs.previewPlan({ roundId, strategies: ['C'] });
  assert.equal(semantic.materials.length, 1);
  assert.equal(semantic.materials[0].counts.field, 1);
  assert.deepEqual(semantic.rows.map(row => row.answers), [200, 200, 200, 200, 200, 200, 200, 134]);
  assert.ok(semantic.rows.every(row => row.version === semantic.materials[0].version));
  const preview = await jobs.previewPlan({ roundId, strategies: ['B'] });
  assert.deepEqual(preview.rows.map(r => r.answers), [0, 0, 0, 200, 200, 200, 200, 134]);
  assert.deepEqual(preview.rows.map(r => r.action), ['skip', 'skip', 'skip', ...Array(5).fill('create')]);
  assert.deepEqual((await readdir(runRoot)).filter(n => n.startsWith('entered-')), []);
  assert.equal(batches.flatMap(id => jobs.executions(id)).length, 11);
  const receipt = await jobs.confirmPlan(planCommand(preview));
  jobs.pausePlan(roundId, receipt.planId, randomUUID());
  const [{ items }] = jobs.plans(roundId);
  assert.deepEqual(items.map(i => i.batchId), batches.slice(3));
  assert.ok(items.every(i => i.strategy === 'B'));
  assert.equal(items.reduce((n, i) => n + i.answers, 0), 934);
  assert.deepEqual(jobs.round(roundId).graded, original);
  assert.equal(jobs.batches().length, 8);
  assert.deepEqual(batches.flatMap(id => jobs.executions(id).filter(e => e.state === 'completed').map(e => e.id)), completed);
  assert.deepEqual((await readdir(runRoot)).filter(n => n.startsWith('entered-')), []);
});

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
  // A frozen B continuation works without reading the changed source CSV.
  await appendFile(join(f.dbRoot, 'db0', 'database_description', 'sample.csv'), 'later');
  await writeFile(join(runRoot, 'model-unavailable'), '');
  const preview = await reopened.previewPlan({ roundId, strategies: ['B'] });
  assert.deepEqual(preview.rows.map(r => r.action), ['resume', 'blocked']);
  assert.deepEqual([preview.rows[0].answers, preview.rows[0].awaiting], [0, 1]);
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

test('round plan verifies previously frozen B independently from CSV and rejects a second consumer pause', async t => {
  const f = await planFixture(t);
  const tail = await f.allocate();
  const prepared = await prepareStrategy(f.jobs, tail, await nativeTicket(f, tail));
  const version = readPlan(f.jobs.batchPath(prepared.id)).execution.material_version;
  const file = join(f.runRoot, 'descriptions', version, 'material.json');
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
  const b = await prepareStrategy(jobs, batchId, await nativeTicket(f, batchId));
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
  assert.equal(item.initialGraded, 0);
  assert.equal(item.answers, 1);
  assert.equal((await settled(jobs, item.jobId)).state, 'failed'); // original infrastructure failure remains
  const report = await executionApi(f).get({ view: 'round-overview', resultId: roundId });
  assert.equal(report.batches[0].entries[0].report.summary.graded - item.initialGraded, 1);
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
  await writeFile(join(runRoot, 'exit-during-answer'), '');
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
  const b = await prepareStrategy(jobs, batchId, await nativeTicket(f, batchId));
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

test('fixed plan verifies drift at native DSH dispatch without preparing the first call twice', async t => {
  const f = await fixture(t, true);
  const a = await prepared(f);
  await f.jobs.close();
  const { DshEvaluationModels } = await import('../packages/semantic-plugin/src/evaluation-dsh-models.ts');
  let prepares = 0, answers = 0;
  const models = new DshEvaluationModels(() => ({
    listConfigurableProviders: () => [],
    async prepareCall() {
      prepares++;
      // The fixture's ready execution has no output limit. Change it between
      // confirmation and dispatch, without providing any upstream transport.
      return { config: prepares <= 2 ? {} : { maxTokens: 4096 } };
    },
  }), () => undefined);
  const dispatch = models.answer.bind(models);
  models.answer = (...args) => { answers++; return dispatch(...args); };
  const jobs = new EvaluationJobs(f.file, f.directory, {
    dshModels: models, worker: new URL('./support/bird-evaluation-worker.mjs', import.meta.url),
  });
  try {
    await jobs.ready;
    const preview = await jobs.previewPlan({ roundId: a.batch_id, strategies: ['A'] });
    assert.equal(preview.rows[0].action, 'start');
    await jobs.confirmPlan(planCommand(preview));
    const [item] = jobs.plans(a.batch_id)[0].items;
    const job = await settled(jobs, item.jobId);
    assert.equal(job.code, 'runtime_mismatch');
    assert.equal(answers, 1);
    assert.equal(prepares, 3);
    assert.deepEqual(savedPredictionIds(jobs.batchPath(a.id)), []);
  } finally { await jobs.close(); }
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

test('managed execution checks the live start, saved prediction and staging directory before publishing scores', async t => {
  const { registeredFiles } = await import('../packages/semantic-plugin/src/evaluation-host.ts');
  const { scoreAnswer } = await import('../packages/semantic-eval/src/single.ts');
  for (const change of ['start', 'receipts', 'receipts-on-error', 'prediction', 'staging', 'removed', 'after-score']) {
    const f = await fixture(t, true);
    const a = await prepared(f);
    const run = f.jobs.batchPath(a.id);
    const files = registeredFiles({ path: run });
    const question = join(run, 'questions', '37');
    const attempt = join(question, 'attempts', '1');
    const answer = join(question, 'answer.json');
    let original;
    const replaceDirectory = async path => {
      await rename(path, path + '.original');
      await mkdir(path);
      await writeFile(join(path, 'other'), '');
    };
    let calls = 0;
    await assert.rejects(runBatch(run, async input => {
      calls++;
      if (change === 'start') await rename(join(attempt, 'start.json'), join(attempt, 'held'));
      if (change.startsWith('receipts')) await rename(join(run, 'predictions'), join(run, 'held'));
      if (change === 'receipts-on-error') return { status: 'model_error', code: 'RATE_LIMIT', evidence: {} };
      return fixtureAnswer(input);
    }, { files, score: async (path, grading, item, submission, verify) => {
      original = await readFile(answer);
      if (change === 'prediction') {
        const different = JSON.parse(original);
        different.scoring_submission.sql = 'SELECT value + 1 FROM sample';
        await writeFile(answer, JSON.stringify(different));
      }
      if (change === 'staging' || change === 'removed') {
        const scoring = scoreAnswer(path, grading, item, submission, verify);
        if (change === 'removed') await rename(path, path + '.original');
        else await replaceDirectory(path);
        return scoring;
      }
      const result = await scoreAnswer(path, grading, item, submission, verify);
      if (change === 'after-score') await replaceDirectory(path);
      return result;
    } }), undefined, change);
    assert.equal(calls, 1, change);
    await assert.rejects(access(join(question, 'score')));
    if (change === 'start' || change.startsWith('receipts')) {
      await assert.rejects(access(answer));
      await assert.rejects(access(join(attempt, 'end.json')));
    } else {
      if (change === 'prediction') {
        assert.throws(() => readBatch(run), /预测/);
        await writeFile(answer, original);
      } else if (change === 'removed') await assert.rejects(access(join(attempt, 'score')));
      else assert.deepEqual(await readdir(join(attempt, 'score')), ['other']);
      await runBatch(run, () => assert.fail('A saved answer was repeated'), { limit: 1, files });
      assert.equal(readBatch(run).items[0].state, 'graded');
    }
  }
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
