import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sqliteDiscoveryId } from 'dsh-semantic-core';

import { createBatch, createExecution, planDigest, readPlan } from '../../packages/semantic-eval/src/batch.ts';
import { snapshotMount } from '../../packages/semantic-eval/src/single.ts';
import { EvaluationControl } from '../../packages/semantic-plugin/src/evaluation-control.ts';
import { datasets, inventory } from '../../packages/semantic-plugin/src/evaluation-datasets.ts';

// Model a completed publication for tests that intentionally change the synthetic sources.
export async function publishFixture(dbRoot) {
  const directory = dirname(dbRoot);
  const questions = JSON.parse(await readFile(join(directory, 'dev.json'), 'utf8')).length;
  await writeFile(join(directory, '.ready.json'), JSON.stringify({
    id: 'bird-dev', version: datasets['bird-dev'].version, questions, files: inventory(directory),
  }));
}

export async function installFixture(home, f) {
  const directory = join(dirname(home), 'datasets', 'bird-dev');
  const dataset = join(directory, 'dev.json');
  const dbRoot = join(directory, 'databases');
  await mkdir(directory, { recursive: true });
  await cp(f.dataset, dataset);
  await cp(f.dbRoot, dbRoot, { recursive: true });
  Object.assign(f, { dataset, dbRoot });
  await publishFixture(dbRoot);
}

export async function createTestExecution(f) {
  const sharedRunRoot = f.sharedRunRoot ?? await realpath(f.directory);
  const original = join(sharedRunRoot, 'batches', 'batch-' + randomUUID());
  await mkdir(join(sharedRunRoot, 'batches'), { recursive: true });
  await createBatch({ ...f, run: original, sharedRunRoot });
  const batchId = basename(original);
  const run = f.run;
  const sourceDigest = planDigest(readPlan(original));
  await createExecution({ run, original, batchId, sourceDigest, model: f.model, image: f.image, strategy: 'A' });
  return { original, run, batchId, executionId: basename(run), sourceDigest };
}

// Seed a current-format managed pair for read-only host tests without invoking a model.
export async function reportFixture(f, config, label = '合成题集') {
  await mkdir(f.directory, { recursive: true });
  const run = join(f.directory, 'batches', 'exec-' + randomUUID());
  const control = new EvaluationControl(f.directory);
  let pair;
  try {
    pair = await createTestExecution({ ...f, run });
    const insert = control.db.prepare(`INSERT INTO batches
      (id, label, planned, model_id, model_label, model, state, revision, latest_job, frozen_digest)
      VALUES (?, ?, ?, 'fixture', 'Fixture', ?, ?, 1, ?, ?)`);
    insert.run(pair.batchId, label + ' · Fixture', f.ids.length, JSON.stringify(f.model), 'frozen', randomUUID(), pair.sourceDigest);
    insert.run(pair.executionId, '策略 A', f.ids.length, JSON.stringify(f.model), 'ready', randomUUID(), null);
    control.db.prepare("INSERT INTO execution_links VALUES (?, ?, ?, ?, ?, 'A')")
      .run(pair.executionId, pair.batchId, pair.original, pair.sourceDigest, planDigest(readPlan(run)));
  } finally { control.close(); }
  await writeFile(config, JSON.stringify({ version: 1, runRoot: f.directory, legacyBatches: [] }));
  return pair;
}

// Read-only round reports need the published files, including the scored
// attempt that makes a removed result distinguishable from a pending question.
export async function seedReportAnswer(run, plan, question, { sql, ex, birdEx, usage }) {
  const { question_id, db_id } = question;
  const directory = join(run, 'questions', String(question_id));
  const attempt = join(directory, 'attempts', '1');
  const { database_id, path } = plan.snapshot.find(db => db.db_id === db_id);
  const id = sqliteDiscoveryId({ kind: 'directory', path: snapshotMount }, path);
  const { submission, evidence } = fixtureAnswer({ paths: [{ path, id }] }, { sql, database: path });
  Object.assign(evidence.usage, usage);
  await mkdir(attempt);
  await mkdir(join(directory, 'score'));
  await writeFile(join(attempt, 'start.json'), JSON.stringify({ kind: 'answer', at: plan.created_at }));
  await writeFile(join(attempt, 'end.json'), JSON.stringify({ stage: 'score', status: 'scored', at: plan.created_at }));
  await writeFile(join(directory, 'answer.json'), JSON.stringify({
    question_id, format_version: 1, attempt: 1, submission, scoring_submission: { database_id, sql }, evidence,
  }));
  await writeFile(join(directory, 'score', 'results.json'), JSON.stringify([{
    question_id, target_db_id: db_id, selected_db_id: db_id, scorer_version: plan.scorer.version,
    status: ex ? 'correct' : 'result_mismatch', ex, bird_ex: birdEx,
  }]));
}

// Call only after seeding every question of each prepared sample execution.
export function completeSampledExecutions(runRoot) {
  const db = new DatabaseSync(join(runRoot, 'control.sqlite'));
  try {
    db.exec(`BEGIN;
      UPDATE batches SET state = 'completed' WHERE id IN (SELECT execution_id FROM execution_links);
      INSERT INTO sample_grades SELECT execution_id, question_id FROM sample_questions JOIN execution_links USING(batch_id);
      COMMIT`);
  } finally { db.close(); }
}

export async function birdFixture(t, runRoot) {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'eval-web-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const directory = runRoot ?? base;
  const dbRoot = join(base, 'source');
  for (let index = 0; index < 11; index++) {
    const db = 'db' + index;
    await mkdir(join(dbRoot, db), { recursive: true });
    const sqlite = new DatabaseSync(join(dbRoot, db, db + '.sqlite'));
    // Give the three-strategy fixture its own snapshot, separate from earlier Docker test volumes.
    sqlite.exec('PRAGMA user_version = 3; CREATE TABLE sample(value); INSERT INTO sample VALUES (' + index + ')');
    sqlite.close();
  }
  const ids = [37, 1];
  const dataset = join(base, 'dev.json');
  await writeFile(dataset, JSON.stringify(ids.map((question_id) => ({
    question_id, db_id: 'db0', question: 'Compare <script>fixture</script> for ' + question_id,
    SQL: 'SELECT value FROM sample', evidence: 'private evidence', difficulty: question_id === 37 ? 'simple' : 'moderate',
  }))));
  await mkdir(join(directory, 'batches'), { recursive: true });
  return { directory, dbRoot, dataset, ids, sharedRunRoot: directory, run: join(directory, 'batches', 'batch-' + randomUUID()),
    model: { protocol: 'dsh', provider: 'fixture-provider', name: 'fixture' },
    image: { tag: 'fixture-image', id: 'sha256:' + 'a'.repeat(64) } };
}

export function fixtureAnswer({ paths }, { sql = 'SELECT value FROM sample', database = 'db0/db0.sqlite' } = {}) {
  const args = { database_id: paths.find(({ path }) => path === database).id, sql };
  const text = JSON.stringify(args);
  return {
    status: 'completed', text, submission: args,
    evidence: { protocol: 'dsh', model_requests: 1, usage: { input_tokens: 0, cache_read_input_tokens: 0, requests_with_usage: 1 },
      upstream_response: 'SENTINEL-CREDENTIAL', privatePaths: 'C:\\private\\SENTINEL-PATH',
      tool_calls: [
        { name: 'list_sqlite_databases', status: 'completed' },
        { name: 'query_sqlite', call_id: 'query-1', status: 'completed',
          arguments: { ...args, authorization: 'SENTINEL-CREDENTIAL' } },
      ] },
  };
}
