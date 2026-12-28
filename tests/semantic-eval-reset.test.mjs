import { reviewSessionId } from '../packages/semantic-plugin/src/evaluation-reviews.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { Session, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session';
import * as jsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import { createExecution, planDigest, readPlan, runBatch } from '../packages/semantic-eval/src/batch.ts';
import { EvaluationControl } from '../packages/semantic-plugin/src/evaluation-control.ts';
import { workspace } from '../packages/semantic-plugin/src/evaluation-environment.ts';
import { birdFixture, fixtureAnswer, reportFixture } from './support/evaluation-fixture.mjs';
import { launcherFixture } from './support/dev-host.mjs';
import { recoverBeforeStartup } from '../scripts/evaluation-reset-storage.mjs';
import { resetEnvironment } from '../scripts/evaluation-reset.mjs';
import { acquireHost } from '../scripts/evaluation.mjs';
import { executionApi, fixture, runStrategy, settled } from './support/evaluation-job-fixture.mjs';

test('reopen two sampled batches after reset, then preflight and rerun the original questions once', async t => {
  const calls = [];
  const f = await fixture(t, true, undefined, input => calls.push(input.question));
  const { jobs } = f;
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  jobs.setBatchSize(pair, 1);
  const batches = [];
  for (let i = 0; i < 2; i++) {
    const receipt = await jobs.sampleConfirm((await jobs.samplePreview(pair)).previewId, randomUUID());
    await settled(jobs, receipt.jobId);
    const batchId = receipt.batchId;
    const resultId = jobs.roundId(batchId);
    const original = await runStrategy(jobs, batchId);
    batches.push({ batchId, resultId, original, questions: readPlan(jobs.batchPath(batchId)).questions });
  }
  assert.equal(calls.length, 2);
  await jobs.close();
  const lock = acquireHost(f.directory);
  try {
    const preview = await resetEnvironment(f.directory, 'results');
    assert.equal(preview.executions.A, 2);
    await resetEnvironment(f.directory, 'results', preview.operation);
  } finally { lock.close(); }
  const restarted = await f.restart();
  const { get } = executionApi(f, restarted);
  for (const { batchId, resultId, original, questions } of batches) {
    const overview = await get({ view: 'round-overview', resultId });
    assert.equal(overview.assigned, 2);
    assert.deepEqual(overview.batches.find(b => b.parent.batchId === batchId).questionIds, questions.map(q => q.question_id));
    assert.deepEqual(overview.batches.find(b => b.parent.batchId === batchId).entries, []);
    await get({ view: 'report', batchId, executionId: original }, 404);
  }
  assert.equal(calls.length, 2);
  await assert.rejects(restarted.samplePreview(pair), { code: 'sampling_complete' });
  const id = await runStrategy(restarted, batches[0].batchId);
  assert.notEqual(id, batches[0].original);
  assert.deepEqual(calls.slice(2), calls.slice(0, 1));
});

async function environment(t) {
  const { cli, home, formal } = await launcherFixture(t);
  cli.createEvaluationHome();
  const reset = (scope, operation) => cli.launcher.reset('bird-dev', scope, operation);
  const f = await birdFixture(t, join(home, 'semantic-eval'));
  const a = await reportFixture(f, join(home, 'semantic-evaluation.json'));
  return { cli, home, f, a, reset, formal };
}

test('initializing one strategy keeps frozen allocation, other jobs and mixed plan replay, then all results can be reset', async t => {
  const { reset, home, f, a } = await environment(t);
  const b = 'exec-' + randomUUID();
  const run = join(f.directory, 'batches', b);
  await createExecution({ run, original: a.original, batchId: a.batchId, sourceDigest: a.sourceDigest,
    model: f.model, image: f.image, strategy: 'B' });
  const store = new EvaluationControl(f.directory);
  const plan = randomUUID(), round = randomUUID(), requestId = randomUUID();
  const input = JSON.stringify(['confirm-plan', round, plan, []]);
  const legacy = store.insertJob(a.executionId, 'regrade', { source: a.run }, undefined, 'completed');
  const output = join(f.directory, 'regrades', legacy.id);
  mkdirSync(output, { recursive: true });
  store.db.prepare("INSERT INTO batches SELECT ?, 'B',planned,model_id,model_label,model,'paused',1,NULL,latest_job,NULL,1,NULL FROM batches WHERE id=?")
    .run(b, a.executionId);
  store.db.prepare("INSERT INTO execution_links VALUES (?,?,?,?,?,'B')").run(b, a.batchId, a.original, a.sourceDigest, planDigest(readPlan(run)));
  store.db.prepare("INSERT INTO sample_rounds VALUES (?, 'bird-dev','fixture','scope',3,'[37,1,5]')").run(round);
  store.db.prepare('INSERT INTO sample_batches VALUES (?,?)').run(a.batchId, round);
  store.db.prepare('INSERT INTO sample_questions VALUES (?,37,?)').run(round, a.batchId);
  store.db.prepare('INSERT INTO sample_grades VALUES (?,37),(?,37)').run(a.executionId, b);
  const schedule = { planId: plan, roundId: round };
  const groupId = randomUUID();
  const [reviewA, reviewB] = [a.executionId, b].map(id => store.insertJob(id, 'review',
    { groupId, sources: { 37: 'digest' } }, id === a.executionId ? { requestId: groupId, input: '["review"]' } : undefined, 'completed'));
  const retryId = randomUUID();
  store.db.prepare('INSERT INTO receipts VALUES (?,?,?)').run(retryId, JSON.stringify(['resume-review', groupId, reviewA.id]), reviewA.id);
  const obsolete = store.savePreview({ batchId: a.batchId, strategy: 'A' });
  const untouched = store.savePreview({ batchId: a.batchId, strategy: 'C' });
  store.insertJob(a.executionId, 'start', { schedule }, { requestId, input }, 'completed');
  const remaining = store.insertJob(b, 'start', { schedule }, undefined, 'paused');
  store.close();
  assert.equal((await reset('C')).empty, true);
  const first = await reset('A');
  assert.deepEqual(first.executions, { A: 1, B: 0, C: 0 });
  assert.equal(first.reviews, 1);
  await assert.rejects(reset('results', first.operation), /失效/u);
  assert.ok(existsSync(a.run));
  const { operation } = await reset('A');
  await reset('A', operation);
  await assert.rejects(reset('A', operation), /失效/u);
  assert.equal((await reset()).operation, operation);
  assert.ok(!existsSync(a.run) && !existsSync(output) && existsSync(run));
  const after = new EvaluationControl(f.directory);
  try {
    assert.equal(after.job(reviewA.id), undefined);
    assert.equal(after.db.prepare('SELECT 1 FROM receipts WHERE id=?').get(retryId), undefined);
    assert.deepEqual(after.job(reviewB.id), reviewB);
    assert.equal(after.replay(groupId, '["review"]').id, reviewB.id);
    assert.equal(after.replay(requestId, input).id, remaining.id);
    assert.throws(() => after.executionTarget(obsolete.previewId, a.batchId, 'A'));
    assert.equal(after.executionTarget(untouched.previewId, a.batchId, 'C').strategy, 'C');
    assert.equal(after.hasStrategy(a.batchId, 'A'), false);
    assert.equal(after.batch(b).state, 'paused');
    assert.equal(after.db.prepare('SELECT execution_id FROM sample_grades').get().execution_id, b);
  } finally { after.close(); }
  await reset('results', (await reset('results')).operation);
  const clean = new EvaluationControl(f.directory);
  try {
    assert.equal(clean.replay(requestId, input), undefined);
    assert.equal(clean.db.prepare('SELECT question_id FROM sample_questions').get().question_id, 37);
    assert.deepEqual(clean.executions(a.batchId), []);
    assert.equal(clean.batch(a.batchId).frozen_digest, a.sourceDigest);
    assert.ok(existsSync(a.original));
    const next = clean.reserveExecution(a.batchId, 'A', a.original, a.sourceDigest, { id: 'fixture', label: 'Fixture', descriptor: f.model }, {});
    assert.notEqual(next.batch_id, a.executionId);
    assert.throws(() => clean.reserveExecution(a.batchId, 'A', a.original, a.sourceDigest, {}, {}));
  } finally { clean.close(); }
  await assert.rejects(reset('results'), /未结算/u);
});

test('maintenance reset separates archived maintenance from native answer replay and retains policy', async t => {
  const { home, reset, a } = await environment(t);
  const ctx = new Context();
  const root = join(home, 'sessions');
  await ctx.plugin(jsonl, { root }).await();
  const store = new EvaluationControl(join(home, 'semantic-eval'));
  const review = store.insertJob(a.executionId, 'review', {}, undefined, 'completed');
  store.updateJob(review.id, 'completed', null, { 37: { verdict: 'correct', digest: 'test' } });
  store.close();
  const ids = [randomUUID(), randomUUID(), 'session-' + randomUUID(), reviewSessionId(review.id, 37, 'test')];
  for (const id of ids) {
    const handle = await ctx.sessionPersistence.create({ id, version: SESSION_FORMAT_VERSION, isSeeded: false,
      cwd: join(home, ids.slice(2).includes(id) ? 'semantic-eval-replay' : workspace), createdAt: Date.now() });
    await handle.append([Session.create(id).append('turn/start', { turn: 1 })]);
    await handle.close();
  }
  await ctx.fiber.dispose();
  mkdirSync(join(home, 'storages'));
  const index = join(home, 'storages', 'workspace.json');
  writeFileSync(index, JSON.stringify({ global: { archivedSessionIds: ids.slice(1), pinnedSessionIds: [ids[0]] },
    tables: { workspaces: { active: { path: join(home, workspace), sessionIds: [ids[0]] } } } }));
  await runBatch(a.run, async data => {
    const answer = fixtureAnswer(data);
    // A failure closing the archive leaves a session without the success flag.
    Object.assign(answer.evidence, { session_id: ids[2] });
    return answer;
  }, { limit: 1 });
  const fields = join(home, 'knowledge', 'fields');
  mkdirSync(fields, { recursive: true });
  const policy = join(home, 'knowledge', '.auto-review.json');
  writeFileSync(policy, 'owner setting');
  const file = join(fields, 'value.yaml');
  writeFileSync(file, 'old');
  const writeLock = join(home, 'knowledge', '.write-lock');
  mkdirSync(writeLock);
  await assert.rejects(reset('knowledge'), /锁定/u);
  renameSync(writeLock, join(home, 'released'));
  const note = join(fields, 'notes.txt');
  writeFileSync(note, 'manual');
  await assert.rejects(reset('knowledge'), /非受管/u);
  renameSync(note, join(home, 'notes.txt'));
  const changes = join(home, 'knowledge', 'changes');
  mkdirSync(changes);
  const change = join(changes, 'proposal.yaml');
  writeFileSync(change, 'status: applying');
  await assert.rejects(reset('knowledge'), /尚未结算/u);
  writeFileSync(change, 'status: pending');
  const stale = await reset('knowledge');
  writeFileSync(file, 'new');
  await assert.rejects(reset('knowledge', stale.operation), /变化/u);
  const preview = await reset('knowledge');
  assert.equal(preview.sessions, 2);
  assert.equal(preview.changes, 1);
  const previous = readFileSync(index);
  const wrong = JSON.parse(previous);
  wrong.tables.workspaces.active.sessionIds.push(ids[2]);
  writeFileSync(index, JSON.stringify(wrong));
  await assert.rejects(reset('knowledge', preview.operation), /归属/u);
  writeFileSync(index, previous);
  await reset('knowledge', (await reset('knowledge')).operation);
  assert.equal(readFileSync(policy, 'utf8'), 'owner setting');
  assert.ok(!existsSync(file) && !existsSync(change) && existsSync(a.run));
  assert.deepEqual(JSON.parse(readFileSync(index)).global.archivedSessionIds, ids.slice(2));
  const results = await reset('results');
  assert.equal(results.sessions, 2);
  await reset('results', results.operation);
  assert.deepEqual(JSON.parse(readFileSync(index)).global.archivedSessionIds, []);
});

test('reset refuses live hosts, links and changed generations, recovers a staged switch before retry', async t => {
  const { cli, home, reset, formal, a } = await environment(t);
  const lock = cli.acquireHost(home);
  try { await assert.rejects(reset('A'), /停止/u); } finally { lock.close(); }
  const stale = await reset('A');
  writeFileSync(join(home, '.running'), JSON.stringify({ id: randomUUID(), port: 1 }));
  await assert.rejects(reset('A', stale.operation), /变化/u);
  const blocked = await reset('A');
  const backups = join(home, '.evaluation-resets');
  mkdirSync(join(backups, blocked.operation), { recursive: true });
  await assert.rejects(reset('A', blocked.operation), { code: 'EEXIST' });
  assert.ok(existsSync(a.run));
  const { operation } = await reset('A');
  const pending = reset('A', operation);
  await assert.rejects(cli.launcher.enter('bird-dev'), /初始化/u);
  await assert.rejects(reset('A', operation), /忙/u);
  await pending;
  // Recreate process loss after both filesystem and control-store switches, before commit.
  renameSync(join(backups, operation, 'completed.json'), join(backups, 'pending.json'));
  const consumer = new DatabaseSync(join(home, 'semantic-eval', '.consumer.sqlite'));
  try {
    consumer.exec('BEGIN EXCLUSIVE');
    assert.throws(() => recoverBeforeStartup(home), /未结算/u);
    assert.ok(!existsSync(a.run));
  } finally { consumer.close(); }
  recoverBeforeStartup(home);
  assert.equal((await reset()).state, 'rolled-back');
  assert.ok(existsSync(a.run));
  assert.equal((await reset('A')).executions.A, 1);
  // A crash after the first directory move, before swapping the control database.
  const dir = join(backups, operation);
  const record = JSON.parse(readFileSync(join(dir, 'rolled-back.json')));
  const slot = record.files.findIndex(row => row.name.endsWith(a.executionId));
  renameSync(join(dir, 'rolled-back.json'), join(backups, 'pending.json'));
  renameSync(a.run, join(dir, 'old-' + slot));
  mkdirSync(a.run);
  assert.throws(() => recoverBeforeStartup(home), /恢复记录/u);
  renameSync(a.run, join(home, 'conflict'));
  recoverBeforeStartup(home);
  assert.ok(existsSync(a.run));
  mkdirSync(formal);
  symlinkSync(formal, join(a.run, 'outside'), 'junction');
  await assert.rejects(reset('results'));
  assert.ok(existsSync(formal) && existsSync(a.run));
});

test('a foreign control schema blocks reset', async t => {
  const { home, reset, f, a } = await environment(t);
  const db = new DatabaseSync(join(f.directory, 'control.sqlite'));
  try { db.exec('CREATE TABLE unknown_store (id TEXT)'); } finally { db.close(); }
  await assert.rejects(reset('results'), /不支持/u);
  assert.ok(existsSync(a.run));
});

test('a selected strategy spans all models and fixed batches without changing frozen plans or the other dataset', async t => {
  const { cli, home, f, a, reset } = await environment(t);
  const other = cli.createEvaluationHome(join(home, '..', 'kaggledbqa'));
  const untouched = join(other, 'knowledge', 'domain');
  mkdirSync(untouched, { recursive: true });
  writeFileSync(join(untouched, 'keep.yaml'), 'keep');
  const second = await reportFixture({ ...f, model: { ...f.model, name: 'second' } }, join(home, 'semantic-evaluation.json'));
  const store = new EvaluationControl(f.directory);
  store.db.prepare("UPDATE batches SET model_id='second' WHERE id IN (?,?)").run(second.batchId, second.executionId);
  const round = randomUUID();
  store.db.prepare("INSERT INTO sample_rounds VALUES (?, 'bird-dev','fixture','scope',2,'[37,1]')").run(round);
  store.db.prepare('INSERT INTO sample_batches VALUES (?,?)').run(a.batchId, round);
  store.close();
  const preview = await reset('A');
  assert.equal(preview.batches, 2);
  await reset('A', preview.operation);
  for (const pair of [a, second]) {
    assert.equal(planDigest(readPlan(pair.original)), pair.sourceDigest);
    assert.ok(!existsSync(pair.run));
  }
  assert.equal(readFileSync(join(untouched, 'keep.yaml'), 'utf8'), 'keep');
  assert.equal((await reset('results')).empty, true);
});
