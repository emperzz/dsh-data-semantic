import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, chmod, cp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createBatch, readPlan, runBatch, savedPredictionIds } from '../packages/semantic-eval/src/batch.ts';
import { identifyAnswerContainer, localAnswerImage, retireAnswerContainer } from '../packages/semantic-eval/src/container.ts';
import { modelConfig, modelFromCredential } from '../packages/semantic-eval/src/model-gateway.ts';
import { EvaluationJobs } from '../packages/semantic-plugin/src/evaluation-jobs.ts';
import { EvaluationReader } from '../packages/semantic-plugin/src/evaluation-host.ts';
import { birdFixture } from './support/bird-evaluation-fixture.mjs';

async function fixture(t, synthetic = false) {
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
    models: [{ ...source.model, id: 'fixture', label: 'Fixture', credential: {
      kind: 'env', variable: synthetic ? 'BIRD_TEST_EVALUATION_KEY' : 'UNSET_BIRD_FIXTURE_KEY',
    } }] };
  const save = () => writeFile(file, JSON.stringify(config));
  await save();
  const restart = async () => {
    await jobs?.close();
    jobs = new EvaluationJobs(file, source.directory, synthetic ? {
      worker: new URL('./support/bird-evaluation-worker.mjs', import.meta.url),
    } : {});
    await jobs.ready;
    return jobs;
  };
  await restart();
  const preview = (questionIds = [37, 1]) => jobs.preview({ datasetId: 'dev', modelId: 'fixture', questionIds });
  return { ...source, runRoot, jobs, preview, config, file, save, restart };
}

async function prepared(fixture, questionIds) {
  const { jobs, preview } = fixture;
  const { previewId } = await preview(questionIds);
  const create = jobs.create(previewId, randomUUID());
  assert.equal((await settled(jobs, create.jobId)).state, 'completed');
  return jobs.batches()[0];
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

test('preflight rejects invalid questions, changed datasets, library files and model destinations', async (t) => {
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
  config.models[0].endpoint = 'https://other.invalid/v1/messages';
  await save();
  expectStale(third.previewId);
  const fourth = await jobs.preview(input);
  const control = new DatabaseSync(join(runRoot, 'control.sqlite'));
  control.prepare('UPDATE previews SET expires = ? WHERE id = ?').run(0, fourth.previewId);
  control.close();
  assert.throws(() => jobs.create(fourth.previewId, randomUUID()), { code: 'preview_expired' });
  assert.deepEqual(jobs.batches(), []);
});

test('an explicit credential reference wins over the CLI default only for the selected Web model', async (t) => {
  const { directory, model } = await birdFixture(t);
  const file = join(directory, 'credentials.yaml');
  await writeFile(file, 'version: 1\nrefs:\n  SELECTED_KEY: selected-fixture-key\n');
  const original = process.env.BIRD_MODEL_API_KEY;
  process.env.BIRD_MODEL_API_KEY = 'cli-fixture-key';
  t.after(() => {
    if (original === undefined) delete process.env.BIRD_MODEL_API_KEY;
    else process.env.BIRD_MODEL_API_KEY = original;
  });
  assert.equal(modelFromCredential(model, { kind: 'dsh-ref', file, ref: 'SELECTED_KEY' }).key, 'selected-fixture-key');
  assert.equal(modelFromCredential(model, { kind: 'env', variable: 'BIRD_MODEL_API_KEY' }).key, 'cli-fixture-key');
  assert.equal(modelConfig(model.protocol, model.name, model.endpoint, file, 'SELECTED_KEY').key, 'cli-fixture-key');
});

test('a model credential uses the instance reference as soon as it is available', async (t) => {
  const { directory, model } = await birdFixture(t);
  const file = join(directory, 'instance.yaml');
  const fallbackFile = join(directory, 'default.yaml');
  const ref = 'SELECTED_KEY';
  const reference = { kind: 'dsh-ref', file, fallbackFile, ref };
  await writeFile(fallbackFile, 'version: 1\nrefs:\n  SELECTED_KEY: default-fixture-key\n');
  assert.equal(modelFromCredential(model, reference).key, 'default-fixture-key');
  await writeFile(file, 'version: 1\nrefs:\n  SELECTED_KEY: instance-fixture-key\n');
  assert.equal(modelFromCredential(model, reference).key, 'instance-fixture-key');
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

test('background creation publishes a fixed plan without model credentials', async (t) => {
  const image = await localAnswerImage().catch(() => null);
  if (!image) return t.skip('Local locked BIRD image unavailable');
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
  assert.equal(batch.state, 'ready');
  const plan = readPlan(join(runRoot, 'batches', receipt.batchId));
  assert.deepEqual(plan.questions.map(({ question_id, db_id }) => [question_id, db_id]), [[37, 'db0'], [1, 'db1']]);
  assert.deepEqual(plan.image, image);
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
  const subset = jobs.batches().find(({ id }) => id === second.batchId);
  const subsetStart = jobs.change('start', subset.id, subset.revision, randomUUID());
  assert.equal((await settled(jobs, subsetStart.jobId)).state, 'completed');
  const reader = new EvaluationReader(f.file, jobs);
  const report = (id = first.id) => reader.fetch(new Request(`http://localhost/api?view=report&batchId=${id}`));
  assert.deepEqual((await report().json()).rows.map(({ questionId, ex }) => [questionId, ex]), [[37, 1], [1, 1]]);
  assert.deepEqual((await report(subset.id).json()).rows.map(({ questionId, ex }) => [questionId, ex]), [[1, 1]]);
  const regrade = jobs.regrade(first.id, randomUUID(), () => ({ source: run, ids: [37, 1] }));
  assert.equal((await settled(jobs, regrade.jobId)).state, 'completed');
  assert.deepEqual(jobs.regradeResult(regrade.jobId).rows.map(({ questionId, ex }) => [questionId, ex]), [[37, 1], [1, 1]]);
  await rm(file);
  const failed = jobs.regrade(first.id, randomUUID(), () => ({ source: run, ids: [37, 1] }));
  assert.equal((await settled(jobs, failed.jobId)).code, 'snapshot_mismatch');
  assert.equal(report().status, 200);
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
  const { revision } = jobs.batches()[0];
  const requestId = randomUUID();
  await writeFile(join(runRoot, 'hold-37'), '');
  const start = jobs.change('resume', batch.id, revision, requestId);
  assert.equal(jobs.change('resume', batch.id, revision, requestId).jobId, start.jobId);
  assert.throws(() => jobs.change('start', batch.id, revision, requestId), { code: 'conflict' });
  assert.throws(() => jobs.change('resume', batch.id, revision, randomUUID()), { code: 'conflict' });
  await waitForFile(join(runRoot, 'entered-37'));
  const running = jobs.batches()[0];
  assert.equal(running.state, 'running');
  const pause = jobs.change('pause', batch.id, running.revision, randomUUID());
  assert.equal(jobs.batches()[0].state, 'pause_requested');
  await writeFile(join(runRoot, 'release-37'), '');
  assert.equal((await settled(jobs, pause.jobId)).state, 'completed');
  const suspended = jobs.batches()[0];
  assert.equal(suspended.state, 'paused');
  await assert.rejects(access(join(runRoot, 'entered-1')));
  const saved = await readFile(join(jobs.batchPath(batch.id), 'questions', '37', 'score', 'results.json'));
  const finish = jobs.change('resume', batch.id, suspended.revision, randomUUID());
  assert.equal((await settled(jobs, finish.jobId)).state, 'completed');
  assert.equal(jobs.batches()[0].state, 'completed');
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
  const [interrupted] = jobs.batches();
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

test('a pause during the only question is honored even if that question fails', async (t) => {
  const f = await fixture(t, true);
  const batch = await prepared(f, [37]);
  await writeFile(join(f.runRoot, 'hold-37'), '');
  await writeFile(join(f.runRoot, 'failure-37'), '');
  const running = f.jobs.change('start', batch.id, batch.revision, randomUUID());
  await waitForFile(join(f.runRoot, 'entered-37'));
  const pause = f.jobs.change('pause', batch.id, f.jobs.batches()[0].revision, randomUUID());
  await writeFile(join(f.runRoot, 'release-37'), '');
  assert.equal((await settled(f.jobs, pause.jobId)).state, 'completed');
  assert.equal(f.jobs.job(running.jobId).state, 'paused');
  assert.equal(f.jobs.batches()[0].state, 'paused');
  await rm(join(f.runRoot, 'failure-37'));
  const retry = f.jobs.change('resume', batch.id, f.jobs.batches()[0].revision, randomUUID());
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
    new Map([[pending.batchId, 'prepare_failed'], [published.batchId, 'ready']]));
});

test('regrading uses exactly the published predictions at acceptance and retains independently readable results', async (t) => {
  const f = await fixture(t, true);
  const batch = await prepared(f);
  const { jobs, runRoot } = f;
  const run = jobs.batchPath(batch.id);
  const submission = async () => ({ status: 'completed', text: '{"abstain":true}', evidence: {} });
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
  assert.equal(output.batchId, batch.id);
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
  f.config.models[0].credential.variable = 'UNSET_BIRD_FIXTURE_KEY';
  await f.save();
  await rm(join(f.runRoot, 'exit-before-score'));
  await writeFile(join(f.runRoot, 'image-unavailable'), '');
  const jobs = await f.restart();
  assert.equal(jobs.job(started.jobId).state, 'interrupted');
  const resume = jobs.change('resume', batch.id, jobs.batches()[0].revision, randomUUID());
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
