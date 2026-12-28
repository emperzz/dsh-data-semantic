import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, chmod, cp, mkdir, readFile, readdir, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { readBatch, readPlan, runBatch, savedPredictionIds } from '../packages/semantic-eval/src/batch.ts';
import { identifyAnswerContainer, localAnswerImage, retireAnswerContainer } from '../packages/semantic-eval/src/container.ts';
import { managedEvaluationConfig } from '../packages/semantic-plugin/src/evaluation-config.ts';
import { EvaluationJobs } from '../packages/semantic-plugin/src/evaluation-jobs.ts';
import { EvaluationReader } from '../packages/semantic-plugin/src/evaluation-host.ts';
import { EvaluationControl } from '../packages/semantic-plugin/src/evaluation-control.ts';
import { EvaluationRounds, roundScope } from '../packages/semantic-plugin/src/evaluation-rounds.ts';
import { batchStrategies, roundStrategies } from '../packages/semantic-fullpage/src/evaluation-strategies.ts';
import { birdFixture, fixtureAnswer, publishFixture } from './support/evaluation-fixture.mjs';
import { fixture, frozen, nativePreview, prepareStrategy, prepared, runStrategy, waitForFile, settled, executionApi } from './support/evaluation-job-fixture.mjs';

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

test('a restarted store retains sampling settings, strategy results and incomplete staging files', async t => {
  const f = await fixture(t, true);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  f.jobs.setBatchSize(pair, 5);
  const { batchId, jobId } = await f.jobs.sampleConfirm((await f.jobs.samplePreview(pair)).previewId, randomUUID());
  await settled(f.jobs, jobId);
  const b = await runStrategy(f.jobs, batchId, await nativePreview(f, batchId));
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
  const db = new DatabaseSync(join(f.runRoot, 'control.sqlite'));
  try { db.prepare('UPDATE batches SET active_question = ? WHERE id = ?').run('[37,', b); }
  finally { db.close(); }
  const round = await get({ view: 'round-overview', resultId });
  assert.equal(round.batches[0].entries[0].batch.executionId, b);
  assert.equal(round.batches[0].entries[0].batch.activeQuestionIds, undefined);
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
    "INSERT INTO sample_rounds VALUES ('a','dev','m','same',1,'[1]'), ('b','dev','m','same',1,'[1]')",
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
  const { current } = rounds.sampling(source, scope);
  assert.equal(current.graded.A, 1534);
  assert.equal(current.remaining, 0);
  assert.throws(() => rounds.preview(source), { code: 'sampling_complete' });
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
  assert.equal((await jobs.samplePreview(pair)).available, 2);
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
  await assert.rejects(jobs.samplePreview(pair), { code: 'sampling_complete' });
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
  assert.doesNotMatch(JSON.stringify(initial), /model\.invalid|dev\.json|UNSET_EVAL_FIXTURE_KEY/u);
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

function savedContainers(root, id) {
  const control = new EvaluationControl(root);
  try { return control.containers(id); }
  finally { control.close(); }
}

test('parallel questions refill a free slot, drain on pause and resume only untouched work', async t => {
  const f = await fixture(t, true);
  const { jobs, runRoot } = f;
  const rows = JSON.parse(await readFile(f.dataset, 'utf8'));
  for (const id of [2, 3]) rows.push({ ...rows[1], question_id: id, question: 'Question ' + id });
  await writeFile(f.dataset, JSON.stringify(rows));
  await publishFixture(f.dbRoot);
  const ids = [37, 1, 2, 3];
  const batch = await prepared(f, ids);
  f.config.webSettings = { concurrency: 2 };
  await f.save();
  const { get } = executionApi(f);
  const status = async () => (await get({ view: 'executions', batchId: batch.batch_id })).executions[0];
  const mark = name => writeFile(join(runRoot, name), '');
  const entered = id => waitForFile(join(runRoot, 'entered-' + id));
  for (const id of ids.slice(0, 3)) await mark('hold-' + id);
  const start = jobs.change('start', batch.id, batch.revision, randomUUID());
  await Promise.all([entered(37), entered(1)]);
  const running = await status();
  assert.deepEqual(running.activeQuestionIds, [37, 1]);
  await assert.rejects(access(join(runRoot, 'entered-2')));
  const tokens = () => savedContainers(runRoot, batch.id).map(item => item.token);
  assert.equal(new Set(tokens()).size, 2);
  f.config.webSettings.concurrency = 1;
  await f.save();
  await mark('release-1');
  await entered(2);
  assert.deepEqual((await status()).activeQuestionIds, [37, 2]);
  assert.equal(tokens().length, 2);
  const pause = jobs.change('pause', batch.id, running.revision, randomUUID());
  assert.deepEqual((await status()).activeQuestionIds, [37, 2]);
  await mark('release-2');
  // Publishing the released question's score can take longer than the default one second.
  await t.waitFor(async () => assert.deepEqual((await status()).activeQuestionIds, [37]), { timeout: 10_000 });
  assert.equal(tokens().length, 1);
  assert.equal(jobs.job(pause.jobId).state, 'running');
  await mark('release-37');
  assert.equal((await settled(jobs, start.jobId)).state, 'paused');
  assert.deepEqual(tokens(), []);
  await assert.rejects(access(join(runRoot, 'entered-3')));
  const resume = jobs.change('resume', batch.id, (await status()).revision, randomUUID());
  assert.equal((await settled(jobs, resume.jobId)).state, 'completed');
  const items = readBatch(jobs.batchPath(batch.id)).items;
  assert.deepEqual(items.map(i => [i.result.question_id, i.result.ex, i.attempts.length]), ids.map(id => [id, 1, 1]));
});

test('parallel resume retains every unconfirmed identity and refuses new dispatch until recovery succeeds', async t => {
  const f = await fixture(t, true);
  f.config.webSettings = { concurrency: 2 };
  await f.save();
  const batch = await prepared(f);
  const marker = join(f.runRoot, 'cannot-retire');
  await writeFile(marker, '');
  await writeFile(join(f.runRoot, 'version-timeout'), '');
  for (const id of f.ids) await writeFile(join(f.runRoot, 'hold-' + id), '');
  const start = f.jobs.change('start', batch.id, batch.revision, randomUUID());
  await Promise.all(f.ids.map(id => waitForFile(join(f.runRoot, 'entered-' + id))));
  // The cleanup warning must also survive a fatal recheck of the shared snapshot.
  const snapshot = readPlan(f.jobs.batchPath(batch.id)).snapshot_id;
  const manifest = join(f.runRoot, 'snapshots', snapshot, 'manifest.json');
  await rename(manifest, manifest + '.held');
  try {
    for (const id of f.ids) await writeFile(join(f.runRoot, 'release-' + id), '');
    assert.equal((await settled(f.jobs, start.jobId)).code, 'orphan_unconfirmed');
  } finally { await rename(manifest + '.held', manifest); }
  const jobs = await f.restart();
  const resume = () => settled(jobs, jobs.change('resume', batch.id, jobs.executions(batch.batch_id)[0].revision, randomUUID()).jobId);
  assert.equal((await resume()).code, 'orphan_unconfirmed');
  assert.equal(savedContainers(f.runRoot, batch.id).length, 2);
  for (const id of f.ids) assert.equal(await readFile(join(f.runRoot, 'entered-' + id), 'utf8'), '1');
  await rm(marker);
  await rm(join(f.runRoot, 'version-timeout'));
  assert.equal((await resume()).state, 'completed');
  assert.deepEqual(savedContainers(f.runRoot, batch.id), []);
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
  skip: process.env.EVAL_TEST_CONTAINER !== '1',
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
    const b = await runStrategy(jobs, batchId, await nativePreview(f, batchId));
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

test('P0 a warm catalog rechecks plan availability without losing another model configuration', async t => {
  const f = await fixture(t, true);
  const { jobs } = f;
  const { get } = executionApi(f);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  const rounds = [];
  for (const name of ['first', 'second']) {
    f.config.models[0].name = name;
    await f.save();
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
      await runStrategy(jobs, batchId, await nativePreview(f, batchId));
      const whole = async () => roundStrategies(await get({ view: 'round-overview', resultId }), 'current');
      const set = db.prepare('UPDATE execution_links SET original = ? WHERE execution_id = ?');
      const original = jobs.batchPath(batchId);
      set.run(original + '.moved', a);
      try {
        const data = await whole();
        assert.deepEqual([data.A.missing, data.A.unavailable, data.B.summary.graded], [0, 2, 2]);
        assert.equal(data.reasons.get('A 报告不可用'), 2);
        const option = (await get({ view: 'results' })).scopes.find(r => r.resultId === resultId);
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
      assert.equal(data.scopes[0].resultId, batchId);
      assert.equal(data.scopes[0].unavailable, true, phase);
      assert.equal(data.scopes[0].completedAt, undefined);
      const source = data.completed.find(r => r.resultId === id);
      assert.equal(source?.unavailable, true, phase);
      assert.equal(source.unavailableSource, id);
      assert.equal(source?.strategy, 'A');
    } finally { await rename(path + '.held', path); }
    assert.ok((await get({ view: 'results' })).scopes[0].completedAt);
  }
  const parent = join(f.jobs.batchPath(batchId), 'batch.json');
  await rename(parent, parent + '.held');
  try {
    const { completed } = await get({ view: 'results' });
    assert.equal(completed.find(row => row.resultId === id).unavailableSource, batchId);
  } finally { await rename(parent + '.held', parent); }
});
