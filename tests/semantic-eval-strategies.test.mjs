import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, appendFile, chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { Config as piAiConfig } from '@deepseek-ai/dsh-llm-pi-ai';
import { batchSnapshotDirectory, planDigest, readPlan, runBatch } from '../packages/semantic-eval/src/batch.ts';
import { EvaluationJobs } from '../packages/semantic-plugin/src/evaluation-jobs.ts';
import { DshEvaluationModels } from '../packages/semantic-plugin/src/evaluation-dsh-models.ts';
import { batchStrategies, roundStrategies } from '../packages/semantic-fullpage/src/evaluation-strategies.ts';
import { KnowledgeStore, SQLiteSources } from 'dsh-semantic-core';
import { configureDocuments, maintenanceAssignment, maintenanceSummary } from '../packages/semantic-plugin/src/maintenance-documents.ts';
import { createEvaluationHome } from '../scripts/evaluation.mjs';
import { seedDocument } from './support/seed-document.mjs';
import { installKaggle } from './support/kaggle-fixture.mjs';
import { inspectDescriptions } from '../packages/semantic-eval/src/descriptions.ts';
import { loadSemantic } from '../packages/semantic-eval/headless/semantic-material.ts';
import { loadDescriptions } from '../packages/semantic-eval/headless/descriptions.ts';
import { kaggleDatabases } from '../packages/semantic-eval/src/dataset.ts';
import { birdFixture, fixtureAnswer, publishFixture } from './support/evaluation-fixture.mjs';
import { fixture, frozen, savedPredictionIds, nativePreview, strategyPreview, prepareStrategy, prepared, runStrategy, waitForFile, settled, executionApi, planCommand } from './support/evaluation-job-fixture.mjs';

test('sampled Flash continues after adding another model, but retains model overrides and route controls', async t => {
  const f = await fixture(t, true);
  const { jobs, model } = f;
  const profile = { baseURL: 'https://example.invalid' };
  const provider = model.provider, settingsNs = 'llm-pi-ai';
  const models = new DshEvaluationModels(() => ({
    listConfigurableProviders: () => [{ provider, settingsNs, settingsPath: ['providers', provider] }],
    async prepareCall(config) { return { config }; },
  }), () => ({ describe: () => [{ ns: settingsNs, value: {
    providers: piAiConfig({ providers: { [provider]: profile } }).providers.get(),
  } }] }));
  f.dshModels.prepare = models.prepare.bind(models);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const sample = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
  await settled(jobs, sample.jobId);
  const roundId = jobs.roundId(sample.batchId);
  const plan = async () => (await jobs.previewPlan({ roundId, strategies: ['A'] })).rows[0];
  const flash = { id: model.name, name: 'Flash' };
  profile.models = [flash, { id: 'M4', compat: { forceAdaptiveThinking: true } }];
  profile.displayName = 'Renamed';
  assert.equal((await jobs.sampling(pair)).current?.roundId, roundId);
  const execution = await prepareStrategy(jobs, sample.batchId);
  profile.models.reverse();
  flash.compat = { forceAdaptiveThinking: true };
  const blocked = await plan();
  assert.equal(blocked.action, 'blocked');
  assert.match(blocked.reason, /供应商|模型专属/);
  assert.doesNotMatch(blocked.reason, /example.invalid/);
  const start = jobs.change('start', execution.id, execution.revision, randomUUID());
  assert.equal((await settled(jobs, start.jobId)).code, 'round_model_mismatch');
  delete profile.models;
  profile.modelOverrides = { M4: { compat: flash.compat } };
  const recovered = await plan();
  assert.equal(recovered.action, 'resume');
  assert.doesNotMatch(recovered.reason, /不符/);
  assert.doesNotMatch(jobs.job(start.jobId).message, /当前/);
  profile.modelOverrides[model.name] = { compat: flash.compat };
  assert.equal((await plan()).action, 'blocked');
  delete profile.modelOverrides;
  profile.baseURL += '/other';
  assert.equal((await plan()).action, 'blocked');
  await assert.rejects(jobs.previewExecution(sample.batchId, 'B'), {
    code: 'round_model_mismatch', message: /供应商或模型专属设置/,
  });
  profile.baseURL = 'https://example.invalid';
  profile.models = [flash];
  delete flash.compat;
  const resume = jobs.change('resume', execution.id, recovered.revision, randomUUID());
  assert.equal((await settled(jobs, resume.jobId)).state, 'completed');
  assert.equal(jobs.round(roundId).graded.A, 2);
});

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
  const basic = { action: 'add-execution', batchId, ...await strategyPreview(jobs, batchId) };
  const ticket = await nativePreview(f, batchId);
  const native = { action: 'add-execution', batchId, ...ticket };
  maxTokens = 4096;
  assert.equal((await jobs.sampling(pair)).current, undefined);
  assert.match((await jobs.previewPlan({ roundId, strategies: ['A'] })).rows[0].reason, /输出上限/);
  assert.equal((await post(basic, 409)).code, 'round_model_mismatch');
  assert.equal((await post(native, 409)).code, 'round_model_mismatch');
  await assert.rejects(jobs.previewExecution(batchId, 'B'), { code: 'round_model_mismatch' });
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
    assert.match(blocked.message, /模型设置/);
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

test('execution conditions omit image details from preview and results', async t => {
  const f = await fixture(t, true);
  const { jobs } = f;
  const { id: batchId } = await frozen(f);
  const preview = await jobs.previewExecution(batchId, 'A');
  assert.equal(preview.conditions.image, undefined);
  await prepareStrategy(jobs, batchId, { strategy: 'A', previewId: preview.previewId });
  const { executions: [execution] } = await executionApi(f).get({ view: 'executions', batchId });
  assert.equal(execution.conditions.strategy, 'A');
  assert.equal(execution.conditions.image, undefined);
});

test('round plan resumes an older image on the current build without repeating the first answer', async t => {
  const images = [];
  const f = await fixture(t, true, undefined, (_, identity) => images.push(identity.image));
  const { jobs, runRoot } = f;
  await writeFile(join(runRoot, 'old-image'), '');
  const a = await prepared(f);
  const run = jobs.batchPath(a.id);
  const plan = await readFile(join(run, 'batch.json'));
  await writeFile(join(runRoot, 'hold-37'), '');
  const start = jobs.change('start', a.id, a.revision, randomUUID());
  await waitForFile(join(runRoot, 'entered-37'));
  jobs.change('pause', a.id, jobs.executions(a.batch_id)[0].revision, randomUUID());
  await writeFile(join(runRoot, 'release-37'), '');
  assert.equal((await settled(jobs, start.jobId)).state, 'paused');
  const first = join(run, 'questions', '37', 'answer.json');
  const answer = await readFile(first);
  await rm(join(runRoot, 'old-image'));
  const preview = await jobs.previewPlan({ roundId: a.batch_id, strategies: ['A'] });
  assert.deepEqual(preview.rows.map(r => [r.action, r.answers]), [['resume', 1]]);
  await writeFile(join(runRoot, 'rebuilt-image'), '');
  await jobs.confirmPlan(planCommand(preview, a.id));
  const job = jobs.plans(a.batch_id)[0].items[0];
  assert.equal((await settled(jobs, job.jobId)).state, 'completed');
  assert.deepEqual(images, ['sha256:' + '0'.repeat(64), 'sha256:' + 'b'.repeat(64)]);
  assert.deepEqual(await readFile(first), answer);
  assert.deepEqual(await readFile(join(run, 'batch.json')), plan);
  assert.deepEqual(savedPredictionIds(run), [37, 1]);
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
  assert.equal((await post({ action: 'add-execution', batchId, strategy: 'A', previewId: randomUUID() }, 409)).code, 'strategy_exists');
  assert.equal((await readdir(f.runRoot)).some(name => name.startsWith('entered-')), false);
  const resumed = await post({ action: 'resume', batchId, executionId: execution.id, expectedRevision: list.executions[0].revision });
  assert.equal((await settled(jobs, resumed.jobId)).state, 'completed');
  assert.deepEqual(await readFile(join(run, 'batch.json')), before);
  assert.equal(jobs.executions(batchId).length, 1);
});

test('KaggleDBQA preserves the full round, compares C with A and B and shows scores without the sources', async t => {
  let jobs;
  t.after(() => jobs?.close());
  const { directory, model } = await birdFixture(t);
  const home = createEvaluationHome(join(directory, 'kaggledbqa'));
  const catalogRoot = join(home, 'knowledge');
  new KnowledgeStore(catalogRoot);
  const source = await installKaggle(home);
  const pair = { datasetId: 'kaggledbqa', modelId: 'fixture' };
  const file = join(home, 'config.json');
  await writeFile(file, JSON.stringify({ version: 1, models: [{ ...model, id: pair.modelId, label: 'Fixture' }] }));
  const inputs = [];
  const start = () => new EvaluationJobs(file, home, {
    catalogRoot, worker: new URL('./support/evaluation-worker.mjs', import.meta.url),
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
  assert.equal((await jobs.previewExecution(frozen.batchId, 'C')).usable, false);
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
  assert.doesNotMatch(JSON.stringify(inputs), /maintenance|holdout|exposed|fewshot|question_id/u);
  await jobs.close();
  jobs = start();
  await jobs.ready;
  const next = await jobs.samplePreview(pair);
  assert.equal(next.available, 271);
  const { get } = executionApi({ file, jobs });
  const one = await get({ view: 'overview', batchId });
  const round = await get({ view: 'round-overview', resultId: roundId });
  const assignment = maintenanceAssignment(home);
  const [graded] = one.entries.find(item => item.batch.conditions.strategy === 'C').report.rows;
  const assigned = assignment.databases.find(db => db.database === graded.targetDb);
  assert.equal(graded.maintenance.group, assigned.maintenance.includes(graded.questionId) ? 'maintenance' : 'holdout');
  assert.deepEqual(Object.keys(graded.maintenance).sort(), ['group', 'percent']);
  assert.doesNotMatch(JSON.stringify(round), /"databases"|maintenance-sha256|maintenance\.json/u);
  for (const left of ['A', 'B']) {
    const pair = { left, right: 'C' };
    const summary = batchStrategies(one, 'current', pair);
    assert.equal(summary[left].report.rows[0].reason.status, left === 'A' ? 'wrong_database' : 'result_mismatch');
    assert.equal(summary.comparison.counts.rightOnly, 1);
    assert.equal(roundStrategies(round, 'current', pair).comparison.net, 1);
    assert.ok(summary.C.report.rows[0].origin.split);
    assert.deepEqual(summary.comparison.rows[0].left.maintenance, graded.maintenance);
    assert.deepEqual(summary.comparison.rows[0].right.maintenance, graded.maintenance);
  }
  jobs.setBatchSize(pair, 272);
  const tail = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
  assert.equal((await settled(jobs, tail.jobId)).state, 'completed');
  const ids = [batchId, tail.batchId].flatMap(id => readPlan(jobs.batchPath(id)).questions.map(q => q.question_id));
  assert.deepEqual(ids.sort((a, b) => a - b), Array.from({ length: 272 }, (_, i) => i));
  assert.equal(jobs.round(roundId).assigned, 272);
  const empty = await get({ view: 'overview', batchId: tail.batchId });
  assert.equal(empty.questionGroups.length, 271);
  const complete = [...empty.questionGroups, graded.maintenance];
  assert.equal(complete.filter(q => q.group === 'maintenance').length, 192);
  const executionId = items[2].executionId;
  const score = join(jobs.batchPath(executionId), 'questions', String(graded.questionId), 'score', 'run.json');
  const run = JSON.parse(await readFile(score));
  assert.deepEqual(run.scorer, readPlan(jobs.batchPath(executionId)).scorer);
  assert.equal(run.scorer.limits.maxRows, 2_500_000);
  const report = () => get({ view: 'report', batchId, executionId });
  await rename(source.directory, source.directory + '.offline');
  const offline = await report();
  assert.equal(offline.rows[0].maintenance, undefined);
  assert.equal(offline.summary.graded, 1);
  await rename(source.directory + '.offline', source.directory);
  assert.deepEqual((await report()).rows[0].maintenance, graded.maintenance);
  assert.equal(inputs.length, 3);
});

async function grantQuestions(home, candidate, percent = 70) {
  const sources = new SQLiteSources(join(home, 'semantic-sqlite-source.json'));
  await configureDocuments(home, sources, candidate, percent);
  return sources;
}

test('admission locks the initial percentage before any execution, including sampled batches', async t => {
  const f = await fixture(t, true);
  const { jobs, directory } = f;
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const sample = await jobs.samplePreview(pair);
  const sources = await grantQuestions(directory, '', 0);
  assert.equal(maintenanceSummary(directory).locked, false);
  const receipt = await jobs.sampleConfirm(sample.previewId, randomUUID());
  assert.equal(maintenanceSummary(directory).locked, true);
  await assert.rejects(configureDocuments(directory, sources, 'db0', 70), /已固定为 0%/u);
  await configureDocuments(directory, sources, 'db0', 0);
  assert.equal((await settled(jobs, receipt.jobId)).state, 'completed');
  const reopened = await f.restart();
  assert.equal(maintenanceSummary(directory).locked, true);
  const { get } = executionApi(f, reopened);
  const one = await get({ view: 'overview', batchId: receipt.batchId });
  assert.deepEqual(one.questionGroups.map(q => q.group), ['holdout', 'holdout']);
  assert.deepEqual(one.entries, []);
});

test('C rechecks the sources but grant changes alone do not invalidate a single or round ticket', async t => {
  const f = await fixture(t, true);
  const { jobs, directory } = f;
  const store = new KnowledgeStore(join(directory, 'knowledge'));
  seedDocument(store.catalogRoot, 'field', { id: '01K00000000000000000000001', name: 'value', semantic_type: 'identifier' });
  const { id: batchId } = await frozen(f);
  for (const percent of [50, 90]) await assert.rejects(grantQuestions(directory, '', percent), /已固定为 70%/u);
  const settings = join(directory, 'semantic-maintenance.json');
  assert.equal(JSON.parse(await readFile(settings)).percent, 70);
  const first = await jobs.previewExecution(batchId, 'C');
  const sources = await grantQuestions(directory, 'db0');
  const c = await prepareStrategy(jobs, batchId, { strategy: 'C', previewId: first.previewId });
  const next = (await frozen(f)).id;
  const prior = await jobs.previewPlan({ roundId: next, strategies: ['A', 'C'] });
  await configureDocuments(directory, sources, 'db1', 70);
  assert.equal(maintenanceAssignment(directory).exposed.length, 2);
  assert.deepEqual(prior.materials[0].counts, first.material.counts);
  assert.doesNotMatch(JSON.stringify([prior, first]), /"exposed"|"holdout"|maintenance-sha256/u);
  await writeFile(join(f.runRoot, 'hold-37'), '');
  await jobs.confirmPlan(planCommand(prior));
  const [{ items }] = jobs.plans(next);
  await waitForFile(join(f.runRoot, 'entered-37'));
  await configureDocuments(directory, sources, '', 70);
  await writeFile(join(f.runRoot, 'release-37'), '');
  for (const item of items) assert.equal((await settled(jobs, item.jobId)).state, 'completed');
  for (const id of [c.id, ...items.map(item => item.executionId)]) {
    const run = jobs.batchPath(id);
    assert.equal(readPlan(run).execution.maintenance_digest, undefined);
    await assert.rejects(access(join(run, 'maintenance.json')), { code: 'ENOENT' });
  }
  const db = new DatabaseSync(join(f.runRoot, 'control.sqlite'), { readOnly: true });
  try {
    for (const table of ['jobs', 'previews']) {
      assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM ' + table).all()), /maintenance-sha256|holdout|exposed/u);
    }
  } finally { db.close(); }
  await rename(f.dataset, f.dataset + '.offline');
  const reopened = await f.restart();
  const blocked = await reopened.previewPlan({ roundId: batchId, strategies: ['C'] });
  assert.equal(blocked.rows[0].action, 'blocked');
  await rename(f.dataset + '.offline', f.dataset);
  const existing = await reopened.previewPlan({ roundId: batchId, strategies: ['C'] });
  assert.equal(existing.rows[0].action, 'start');
  await reopened.confirmPlan(planCommand(existing));
  const [start] = reopened.plans(batchId)[0].items;
  assert.equal(start.executionId, c.id);
  assert.equal((await settled(reopened, start.jobId)).state, 'completed');
  const { get } = executionApi(f, reopened);
  const report = () => get({ view: 'report', batchId, executionId: c.id });
  await rename(f.dataset, f.dataset + '.offline');
  const offline = await report();
  assert.equal(offline.summary.graded, 2);
  assert.ok(offline.rows.every(row => !row.maintenance));
  await rename(f.dataset + '.offline', f.dataset);
  const restored = await report();
  assert.deepEqual(restored.summary, offline.summary);
  await rename(settings, settings + '.held');
  try {
    assert.deepEqual((await report()).rows, offline.rows);
    await assert.rejects(configureDocuments(directory, sources, '', 70), /授权记录/u);
    const other = await reopened.preview({ datasetId: 'dev', modelId: 'fixture', questionIds: [37] });
    const accepted = reopened.create(other.previewId, randomUUID());
    assert.equal((await settled(reopened, accepted.jobId)).state, 'completed');
    await assert.rejects(reopened.previewExecution(accepted.batchId, 'C'),
      { code: 'maintenance_source' });
    await assert.rejects(access(settings), { code: 'ENOENT' });
  } finally { await rename(settings + '.held', settings); }
  assert.deepEqual((await report()).rows, restored.rows);
  assert.deepEqual(restored.rows.map(r => r.maintenance.group), ['maintenance', 'maintenance']);
});

test('B and C refuse a different question set even if the entire selected batch still matches', async t => {
  const f = await fixture(t, true);
  const store = new KnowledgeStore(join(f.directory, 'knowledge'));
  seedDocument(store.catalogRoot, 'field', { id: '01K00000000000000000000001', name: 'value', semantic_type: 'identifier' });
  const { id } = await frozen(f, [37]);
  const executionId = await runStrategy(f.jobs, id);
  const { get } = executionApi(f);
  const report = () => get({ view: 'report', batchId: id, executionId });
  const valid = await report();
  assert.equal(valid.rows[0].maintenance.group, 'maintenance');
  const native = await nativePreview(f, id);
  const data = JSON.parse(await readFile(f.dataset));
  data[1].question += ' Changed outside this batch';
  await writeFile(f.dataset, JSON.stringify(data));
  await publishFixture(f.dbRoot);
  await assert.rejects(f.jobs.previewExecution(id, 'C'), { code: 'maintenance_source' });
  await assert.rejects(prepareStrategy(f.jobs, id, native), { code: 'maintenance_source' });
  assert.equal(f.jobs.executions(id).length, 1);
  const mismatched = await report();
  assert.equal(mismatched.rows[0].maintenance, undefined);
  assert.deepEqual(mismatched.summary, valid.summary);
});

test('empty knowledge runs A/B over eleven candidates and the same batch later accepts only published C', async t => {
  const inputs = [];
  const f = await fixture(t, true, undefined, input => inputs.push(input));
  const store = new KnowledgeStore(join(f.directory, 'knowledge'));
  const { id: batchId } = await frozen(f, [37]);
  const original = f.jobs.batchPath(batchId);
  const before = planDigest(readPlan(original));
  const native = await nativePreview(f, batchId);
  await grantQuestions(f.directory, 'db0');
  const { get } = executionApi(f);
  const a = await runStrategy(f.jobs, batchId);
  const detail = await get({ view: 'question', batchId, executionId: a, questionId: 37 });
  assert.deepEqual(detail.question.maintenance, { group: 'maintenance', percent: 70 });
  await runStrategy(f.jobs, batchId, native);
  const ab = batchStrategies(await get({ view: 'overview', batchId }), 'current');
  assert.equal(ab.C, undefined);
  assert.deepEqual(ab.comparison.rows[0].right.maintenance, detail.question.maintenance);
  assert.deepEqual(ab.comparison.rows[0].left.maintenance, detail.question.maintenance);
  assert.equal((await f.jobs.previewExecution(batchId, 'C')).usable, false);
  seedDocument(store.catalogRoot, 'field', { id: '01K00000000000000000000001', name: 'value', semantic_type: 'identifier' });
  const c = await f.jobs.previewExecution(batchId, 'C');
  await runStrategy(f.jobs, batchId, { strategy: 'C', previewId: c.previewId });
  assert.equal(planDigest(readPlan(original)), before);
  assert.doesNotMatch(JSON.stringify(inputs), /maintenance|holdout|exposed|database-documents|default-workspace|SELECT value FROM sample/u);
  assert.deepEqual(inputs.map(({ paths, descriptions, questionEvidence, semantic }) =>
    [paths.length, !!descriptions, questionEvidence, !!semantic]), [
    [11, false, undefined, false], [11, true, 'private evidence', false], [11, false, undefined, true],
  ]);
  const summary = await get({ view: 'overview', batchId });
  assert.deepEqual(batchStrategies(summary, 'current').comparison.rows, ab.comparison.rows);
  assert.equal(batchStrategies(summary, 'current', { left: 'A', right: 'C' }).comparison.counts.both, 1);
});

test('a missing or foreign C binding cannot use a populated catalog in batch or round previews', async t => {
  const f = await fixture(t, true);
  const { id: batchId } = await frozen(f);
  await nativePreview(f, batchId);
  const other = join(f.directory, 'other');
  for (const root of [join(f.directory, 'knowledge'), other]) {
    new KnowledgeStore(root);
    seedDocument(root, 'field', { id: '01K00000000000000000000001', name: 'value', semantic_type: 'identifier' });
  }
  for (const binding of [null, other]) {
    const jobs = await f.restart(binding);
    await assert.rejects(jobs.previewExecution(batchId, 'C'), { code: 'semantic_source' });
    const preview = await jobs.previewPlan({ roundId: batchId, strategies: ['A', 'B', 'C'] });
    assert.deepEqual(preview.rows.map(row => row.action), ['create', 'create', 'blocked']);
    assert.ok(!preview.materials.some(item => item.counts));
  }
});

test('C rejects private content and crossed targets, then answers with current knowledge after restart', async t => {
  const seen = [];
  const f = await fixture(t, true, undefined, input => seen.push(loadSemantic(input.semantic).documents));
  const { jobs, directory, runRoot } = f;
  const dataset = JSON.parse(await readFile(f.dataset));
  dataset[0].evidence = 'Count every second row.';
  dataset[1].evidence = '1'; // A hint inside a ULID must not block a legitimate card.
  await writeFile(f.dataset, JSON.stringify(dataset));
  await publishFixture(f.dbRoot);
  const { id: batchId } = await frozen(f, [37]);
  const { post } = executionApi(f);
  const catalog = join(directory, 'knowledge');
  new KnowledgeStore(catalog);
  const inspect = { action: 'preview-execution', strategy: 'C', batchId, requestId: undefined };
  const add = previewId => ({ action: 'add-execution', strategy: 'C', batchId, previewId });
  await post({ ...inspect, catalogRoot: directory }, 400);
  await post({ ...inspect, action: 'preview-descriptions' }, 400);
  await post({ ...inspect, strategy: 'B', version: 'old' }, 400);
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
  assert.deepEqual(first.material.counts, { asset: 0, field: 0, metric: 0, domain: 1 });
  assert.doesNotMatch(JSON.stringify(first), /第一版|\.yaml|knowledge\\/u);
  assert.equal((await post(add((await nativePreview(f, batchId)).previewId), 409)).code, 'execution_stale');
  assert.equal((await post({ ...add(first.previewId), strategy: 'B' }, 409)).code, 'execution_stale');
  const update = body => writeFile(join(catalog, 'domain', card.id + '.yaml'), JSON.stringify({ ...card, body }));
  await update('SELECT value FROM sample');
  assert.equal((await post(inspect, 422)).code, 'semantic_private');
  const sources = await grantQuestions(directory, '*');
  await configureDocuments(directory, sources, '', 70);
  for (const copied of ['database-documents/maintenance-qa/db0/batch-1.jsonl', '题号 #37',
    'Compare <script>fixture</script> for 1', '示例 SELECT  value\nFROM sample;', '规则 Count every second row.']) {
    await update(copied);
    assert.equal((await post(inspect, 422)).code, 'semantic_private');
  }
  assert.equal((await post(add(first.previewId), 422)).code, 'semantic_private');
  assert.deepEqual(jobs.executions(batchId), []);
  await update('第二版');
  const preview = first;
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
  assert.ok(!('material_version' in plan.execution));
  assert.equal(plan.prompt.version, 'bird-sqlite-v6-semantic-v7');
  await assert.rejects(access(join(runRoot, 'semantic')), { code: 'ENOENT' });
  await update('第三版');
  const reopened = await f.restart();
  const start = reopened.change('start', exec.id, reopened.executions(batchId).find(row => row.id === exec.id).revision, randomUUID());
  assert.equal((await settled(reopened, start.jobId)).state, 'completed');
  const { get } = executionApi(f, reopened);
  const detail = await get({ view: 'question', batchId, executionId: exec.id, questionId: 37 });
  assert.deepEqual(detail.question.maintenance, { group: 'maintenance', percent: 70 });
  assert.equal(detail.question.questionEvidence, undefined);
  assert.equal(detail.answer.descriptions, undefined);
  assert.equal(detail.answer.semantic, undefined);
  assert.equal(detail.question.ex, 1);
  assert.equal(await readFile(join(runRoot, 'entered-37'), 'utf8'), '1');
  assert.equal(seen[0][0].document.body, '第三版');
  assert.match(detail.answer.materialDigest, /^[a-f0-9]{64}$/);
  assert.ok(!(await readdir(run)).some(name => name.startsWith('.material-')));
});

test('round plan checks C independently and sees changes before confirmation, while queued and between questions', async t => {
  const seen = [];
  const f = await fixture(t, true, undefined, input => {
    if (input.semantic) {
      seen.push(loadSemantic(input.semantic).documents.map(s => s.document.name));
      if (seen.length === 1) seed(4);
    }
  });
  const { id: batchId } = await frozen(f);
  const root = join(f.directory, 'knowledge');
  new KnowledgeStore(root);
  await nativePreview(f, batchId);
  const preview = () => f.jobs.previewPlan({ roundId: batchId, strategies: ['C', 'B'] });
  assert.deepEqual((await preview()).rows.map(row => row.action), ['create', 'blocked']);
  const seed = id => seedDocument(root, 'field', { id: '01K0000000000000000000000' + id, name: 'value' + id, semantic_type: 'identifier' });
  seed(1);
  const current = await preview();
  seed(2);
  assert.equal(current.materials.length, 2);
  assert.equal(current.materials.find(m => m.counts).counts.field, 1);
  assert.ok(current.rows.every(row => !('version' in row)));
  const signal = name => join(f.runRoot, name + '-37');
  await writeFile(signal('hold'), '');
  await f.jobs.confirmPlan(planCommand(current));
  const [{ items }] = f.jobs.plans(batchId);
  assert.deepEqual(items.map(i => i.strategy), ['B', 'C']);
  await waitForFile(signal('entered'));
  seed(3);
  await writeFile(signal('release'), '');
  for (const item of items) assert.equal((await settled(f.jobs, item.jobId)).state, 'completed');
  const { get } = executionApi(f);
  assert.deepEqual(seen.map(s => s.length), [3, 4]);
  const pair = { left: 'B', right: 'C' };
  const data = roundStrategies(await get({ view: 'round-overview', resultId: batchId }), 'current', pair);
  assert.equal(data.comparison.paired, 2);
  assert.equal(data.C.summary.graded, 2);
  assert.equal(await readFile(join(f.runRoot, 'entered-37'), 'utf8'), '11');
});

test('C pause uses a newly approved field on resume, then scores offline with no catalog or registered model', async t => {
  const seen = [];
  const f = await fixture(t, true, undefined, input => seen.push(loadSemantic(input.semantic).documents.map(s => s.document.name)));
  const { directory, runRoot, jobs } = f;
  const store = new KnowledgeStore(join(directory, 'knowledge'));
  seedDocument(store.catalogRoot, 'field', { id: '01K00000000000000000000001', name: 'value', semantic_type: 'identifier' });
  const { id: batchId } = await frozen(f);
  const c = await prepareStrategy(jobs, batchId, await strategyPreview(jobs, batchId, 'C'));
  const run = jobs.batchPath(c.id);
  const revision = () => jobs.executions(batchId)[0].revision;
  await writeFile(join(runRoot, 'hold-37'), '');
  const started = jobs.change('start', c.id, c.revision, randomUUID());
  await waitForFile(join(runRoot, 'entered-37'));
  jobs.change('pause', c.id, revision(), randomUUID());
  await writeFile(join(runRoot, 'release-37'), '');
  assert.equal((await settled(jobs, started.jobId)).state, 'paused');
  const first = join(run, 'questions', '37', 'score', 'results.json');
  const original = await readFile(first);
  const pending = store.submitKnowledgeProposal({ kind: 'field', operation: 'create',
    document: { id: '01K00000000000000000000002', name: 'updated', semantic_type: 'identifier' },
    proposer: 'dsh-assistant', rationale: 'Verified', dshSessionId: 'test-session',
    evidence: [{ source: 'documentation', locator: 'private.csv' }] });
  store.reviewKnowledgeProposal('field', pending.id, { by: 'owner' }, 'approved');
  await writeFile(join(runRoot, 'exit-before-score'), '');
  jobs.change('resume', c.id, revision(), randomUUID());
  await waitForFile(join(runRoot, 'score-exited'));
  assert.deepEqual(seen.map(names => names.sort()), [['value'], ['updated', 'value']]);
  const second = join(run, 'questions', '1', 'answer.json');
  const prediction = await readFile(second);
  await rename(store.catalogRoot, store.catalogRoot + '-offline');
  await rm(join(runRoot, 'exit-before-score'));
  await writeFile(join(runRoot, 'model-unavailable'), '');
  await writeFile(join(runRoot, 'image-unavailable'), '');
  f.config.models = [];
  await f.save();
  const reopened = await f.restart();
  const preview = await reopened.previewPlan({ roundId: batchId, strategies: ['C'] });
  assert.deepEqual(preview.materials, []);
  assert.deepEqual(preview.rows.map(row => [row.action, row.answers, row.awaiting]), [['resume', 0, 1]]);
  await reopened.confirmPlan(planCommand(preview, c.id));
  assert.equal((await settled(reopened, reopened.plans(batchId)[0].items[0].jobId)).state, 'completed');
  const { get } = executionApi(f, reopened);
  const target = { batchId, executionId: c.id };
  assert.equal((await get({ ...target, view: 'report' })).summary.graded, 2);
  assert.deepEqual(await readFile(first), original);
  assert.deepEqual(await readFile(second), prediction);
  assert.equal(seen.length, 2);
});

test('an earlier unanswered question cannot strand a later prediction or expand a score-only plan', async t => {
  const f = await fixture(t, true);
  const { jobs, runRoot } = f;
  const store = new KnowledgeStore(join(f.directory, 'knowledge'));
  seedDocument(store.catalogRoot, 'field', { id: '01K00000000000000000000001', name: 'value', semantic_type: 'identifier' });
  await writeFile(join(runRoot, 'failure-37'), '');
  await writeFile(join(runRoot, 'exit-before-score'), '');
  const { id: batchId } = await frozen(f);
  const c = await prepareStrategy(jobs, batchId, await strategyPreview(jobs, batchId, 'C'));
  jobs.change('start', c.id, c.revision, randomUUID());
  await waitForFile(join(runRoot, 'score-exited'));
  const prediction = join(jobs.batchPath(c.id), 'questions', '1', 'answer.json');
  const saved = await readFile(prediction);
  await rm(join(runRoot, 'exit-before-score'));
  await rm(join(runRoot, 'failure-37'));
  const lock = join(store.catalogRoot, '.write-lock');
  await mkdir(lock);
  const reopened = await f.restart();
  const preview = await reopened.previewPlan({ roundId: batchId, strategies: ['C'] });
  assert.deepEqual(preview.rows.map(r => [r.action, r.answers, r.awaiting]), [['resume', 0, 1]]);
  assert.match(preview.rows[0].reason, /仅补评分.*结算/);
  await rm(lock, { recursive: true });
  await reopened.confirmPlan(planCommand(preview, c.id));
  const [item] = reopened.plans(batchId)[0].items;
  assert.equal(item.answers, 0);
  assert.equal((await settled(reopened, item.jobId)).state, 'completed');
  assert.deepEqual(await readFile(prediction), saved);
  const report = await executionApi(f, reopened).get({ view: 'report', batchId, executionId: c.id });
  assert.equal(report.summary.graded, 1);
  assert.equal(await readFile(join(runRoot, 'entered-37'), 'utf8'), '1');
  assert.equal(await readFile(join(runRoot, 'entered-1'), 'utf8'), '1');
  const next = await reopened.previewPlan({ roundId: batchId, strategies: ['C'] });
  assert.deepEqual(next.rows.map(r => [r.answers, r.awaiting]), [[1, 0]]);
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
  await nativePreview(f, batchId);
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

test('a damaged description source blocks B before it can request an answer', async t => {
  const f = await fixture(t, true);
  const { id: batchId } = await frozen(f);
  const { id, revision } = await prepareStrategy(f.jobs, batchId, await nativePreview(f, batchId));
  const jobs = await f.restart();
  await writeFile(join(f.dbRoot, 'db0', 'database_description', 'sample.csv'), 'bad');
  await publishFixture(f.dbRoot);
  const receipt = jobs.change('start', id, revision, randomUUID());
  assert.equal((await settled(jobs, receipt.jobId)).code, 'material_empty');
  assert.deepEqual((await readdir(f.runRoot)).filter(name => name.startsWith('entered-')), []);
});

test('B accepts updated registered documents and prepares them when actually answering', async t => {
  const seen = [];
  const f = await fixture(t, true, undefined, input => {
    seen.push(loadDescriptions(input.descriptions).databases[0].tables[0].records[0].column_description);
  });
  const { jobs, dbRoot, runRoot } = f;
  const { post } = executionApi(f);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const sample = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
  const { batchId } = sample;
  assert.equal((await settled(jobs, sample.jobId)).state, 'completed');
  const before = (await jobs.sampling(pair)).current;
  const inspect = { action: 'preview-execution', batchId, strategy: 'B', requestId: undefined };
  const add = previewId => ({ action: 'add-execution', batchId, strategy: 'B', previewId });
  await post({ ...inspect, dbRoot }, 400);
  await post({ ...inspect, strategy: undefined }, 400);
  const basic = await post({ ...inspect, strategy: 'A' }, 200);
  assert.equal(basic.conditions.strategy, 'A');
  assert.equal(basic.material, undefined);
  assert.equal((await post(add(basic.previewId), 409)).code, 'execution_stale');
  await post({ ...inspect, strategy: 'X' }, 400);
  await post({ ...add('bad'), path: dbRoot }, 400);
  const empty = await post(inspect, 200);
  assert.deepEqual(empty.material.coverage.columns, [0, 11]);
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
  assert.equal(jobs.executions(batchId).length, 0);
  const current = await post(inspect, 200);
  assert.ok(!('version' in current.material));
  assert.deepEqual(current.material.coverage.columns, [1, 11]);
  assert.equal(current.conditions.strategy, 'B');
  const db = new DatabaseSync(join(runRoot, 'control.sqlite'));
  try {
    const update = db.prepare('UPDATE previews SET data = ? WHERE id = ?');
    const ticket = JSON.parse(db.prepare('SELECT data FROM previews WHERE id = ?').get(current.previewId).data);
    assert.equal(ticket.strategy, 'B');
    for (const strategy of ['A', undefined]) {
      update.run(JSON.stringify({ ...ticket, strategy }), current.previewId);
      assert.equal((await post(add(current.previewId), 409)).code, 'execution_stale');
      assert.equal(jobs.executions(batchId).length, 0);
    }
  } finally { db.close(); }
  const command = { ...add(old.previewId), requestId: randomUUID() };
  const created = await post(command);
  assert.equal((await settled(jobs, created.jobId)).state, 'completed');
  await csv('third');
  const restarted = await f.restart();
  const api = executionApi(f, restarted);
  assert.equal((await api.post(command)).jobId, created.jobId);
  const list = (await api.get({ view: 'executions', batchId })).executions;
  assert.ok(!('materialVersion' in list[0].conditions));
  assert.equal(list[0].controlState, 'ready');
  await assert.rejects(access(join(runRoot, 'entered-37')), { code: 'ENOENT' });
  await assert.rejects(access(join(runRoot, 'descriptions')), { code: 'ENOENT' });
  const started = await api.post({ action: 'start', batchId, executionId: created.executionId, expectedRevision: list[0].revision });
  assert.equal((await settled(restarted, started.jobId)).state, 'completed');
  assert.deepEqual(seen, ['third', 'third']);
  assert.equal((await restarted.sampling(pair)).current.roundId, before.roundId);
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
  const create = { action: 'add-execution', batchId, requestId: randomUUID(), ...await nativePreview(f, batchId) };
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
    batch.executionId, report.summary.graded, report.summary.planned]), [['B', 'paused', first.executionId, 1, 2]]);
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
  const refreshed = await whole();
  assert.deepEqual(refreshed.A.summary.endToEnd, { numerator: 2, denominator: 2 });
  assert.deepEqual(refreshed.B.rows, original.rows);
  assert.deepEqual((await jobs.sampling(pair)).current.graded, { A: 2, B: 2, C: 0 });
  await assert.rejects(jobs.samplePreview(pair), { code: 'sampling_complete' });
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
  const create = { action: 'add-execution', batchId, ...await strategyPreview(f.jobs, batchId) };
  const published = await post({ ...create, ...await nativePreview(f, batchId) });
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

test('A/B attempts with identical numbers stay bound to the selected execution', async t => {
  const f = await fixture(t, true);
  const { id: basic, batch_id: batchId } = await prepared(f, [37]);
  const { get, post } = executionApi(f);
  const child = await post({ action: 'add-execution', batchId, ...await nativePreview(f, batchId) });
  await settled(f.jobs, child.jobId);
  const sessionIds = [];
  for (const id of [basic, child.executionId]) {
    const session = 'session-' + randomUUID();
    sessionIds.push(session);
    await runBatch(f.jobs.batchPath(id), async input => {
      const answer = fixtureAnswer(input, { sql: 'SELECT 99, value FROM sample' });
      Object.assign(answer.evidence, { session_id: session, dsh_session_archived: true });
      return answer;
    }, { prepareMaterial: async plan => (await inspectDescriptions(f.dbRoot, plan.snapshot)).material });
  }
  const target = { batchId, executionId: child.executionId };
  await post({ action: 'regrade', ...target }, 400);
  await get({ view: 'regrade', jobId: child.jobId }, 400);
  await get({ view: 'result-regrade', resultId: child.executionId, strategy: 'B' }, 400);
  const left = await get({ view: 'question', batchId, executionId: basic, questionId: 37 });
  const right = await get({ view: 'question', ...target, questionId: 37 });
  assert.deepEqual([left.answer.sessionId, right.answer.sessionId], sessionIds);
  assert.deepEqual([left.result.ex, right.result.ex, right.question.birdEx], [1, 1, 0]);
  const overview = await get({ view: 'overview', batchId });
  assert.equal(batchStrategies(overview, 'current').comparison.counts.both, 1);
  assert.equal(batchStrategies(overview, 'bird').comparison.counts.neither, 1);
});

test('pausing a queued strategy does not pause the active one or consume its checkpoints', async t => {
  const f = await fixture(t, true);
  const { jobs, runRoot } = f;
  const { id: batchId } = await frozen(f, [37, 1]);
  const a = await prepareStrategy(jobs, batchId);
  const b = await prepareStrategy(jobs, batchId, await nativePreview(f, batchId));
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

test('fixed B first has no implicit run and concurrent A creation accepts only one writer', async t => {
  const f = await fixture(t, true);
  const { jobs } = f;
  const { post, get } = executionApi(f);
  const { id: batchId } = await frozen(f, [1, 37]);
  const parent = (await get({ view: 'batches' })).batches[0];
  assert.equal(parent.executionId, undefined);
  assert.deepEqual(parent.actions, []);
  assert.deepEqual((await get({ view: 'executions', batchId })).availableStrategies, ['A', 'B', 'C']);
  const b = await runStrategy(jobs, batchId, await nativePreview(f, batchId));
  assert.deepEqual(jobs.executions(batchId).map(e => e.strategy), ['B']);
  assert.deepEqual(readPlan(jobs.batchPath(b)).questions.map(q => q.question_id), [1, 37]);
  const standalone = (await get({ view: 'results' })).completed[0];
  assert.deepEqual((await get({ view: 'results' })).scopes.map(r => r.resultId), [batchId]);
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
  const preview = await strategyPreview(jobs, batchId);
  const commands = [randomUUID(), randomUUID()].map(requestId => ({ action: 'add-execution', batchId, ...preview, requestId }));
  const results = await Promise.all(commands.map(command => post(command, data => data.code === 'strategy_exists' ? 409 : 202)));
  const winner = results.findIndex(data => data.jobId);
  assert.notEqual(winner, -1);
  const cmd = commands[winner], one = results[winner];
  assert.equal(results[1 - winner].code, 'strategy_exists');
  assert.equal((await post(cmd)).jobId, one.jobId);
  // Do not mutate the receipt through a second connection while the worker is publishing.
  assert.equal((await settled(jobs, one.jobId)).state, 'completed');
  const db = new DatabaseSync(join(f.runRoot, 'control.sqlite'));
  try {
    db.prepare('UPDATE receipts SET input = ? WHERE id = ?').run(JSON.stringify([cmd.action, batchId]), cmd.requestId);
    assert.equal((await post(cmd, 409)).code, 'conflict');
  } finally { db.close(); }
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
  const b = await runStrategy(jobs, batchId, await nativePreview(f, batchId));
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
  const right = await runStrategy(jobs, batchId, await nativePreview(f, batchId));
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
  await nativePreview(f, batchId);
  const { get, post } = executionApi(f);
  assert.deepEqual((await get({ view: 'overview', batchId })).availableStrategies, ['B', 'C']);
  for (const choice of [{ strategy: 'D', previewId: randomUUID() }, { strategy: 'X' }, { strategy: 'constructor' }, { strategy: 'B' }, { strategy: 'A' }]) {
    await post({ action: 'add-execution', batchId, ...choice }, 400);
  }
  const paths = [join(jobs.batchPath(batchId), 'batch.json'), join(jobs.batchPath(a), 'batch.json'),
    ...f.ids.map(id => join(jobs.batchPath(a), 'questions', String(id), 'score', 'results.json'))];
  const snapshot = () => Promise.all(paths.map(path => readFile(path)));
  const before = await snapshot();
  await jobs.close();
  const args = ['tests/support/evaluation-extension.mjs', f.file, batchId, roundId, a];
  await promisify(execFile)(process.execPath, args);
  assert.deepEqual(await snapshot(), before);
  const restarted = await f.restart();
  assert.deepEqual(restarted.round(roundId).graded, { A: 2, B: 2, C: 0 });
});

test('fixed plan verifies drift at native DSH dispatch without preparing the first call twice', async t => {
  const f = await fixture(t, true);
  const a = await prepared(f);
  await f.jobs.close();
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
    dshModels: models, worker: new URL('./support/evaluation-worker.mjs', import.meta.url),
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
