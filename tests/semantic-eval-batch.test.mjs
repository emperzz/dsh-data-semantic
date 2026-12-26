import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { appendFile, chmod, link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { SQLiteSources } from 'dsh-semantic-core';
import { createBatch, batchSnapshotDirectory, readPlan, readBatch, regradeBatch, runBatch, verifyBatchSnapshot } from '../packages/semantic-eval/src/batch.ts';
import { createTestExecution } from './support/evaluation-fixture.mjs';
import { prompt } from '../packages/semantic-eval/src/model-gateway.ts';
import { showResult } from '../packages/semantic-eval/src/run.ts';

const model = { protocol: 'dsh', provider: 'fixture-provider', name: 'fixture' };
const image = { tag: 'fixture-image', id: 'sha256:' + 'a'.repeat(64) };

async function fixture(t, ids = [37, 1]) {
  const directory = await mkdtemp(join(tmpdir(), 'eval-batch-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbRoot = join(directory, 'source');
  for (let index = 0; index < 11; index++) {
    const id = `db${index}`;
    await mkdir(join(dbRoot, id), { recursive: true });
    const db = new DatabaseSync(join(dbRoot, id, `${id}.sqlite`));
    db.exec(`CREATE TABLE sample(value); INSERT INTO sample VALUES (${index})`);
    db.close();
  }
  const dataset = join(directory, 'dev.json');
  const rows = Array.from({ length: 7 }, (_, index) => ({
    question_id: index === 0 ? 37 : index, db_id: `db${index}`, difficulty: index % 2 ? 'moderate' : 'simple',
    question: `Question ${index} <script>alert(1)</script>?`, SQL: index === 4 ? 'SELECT missing FROM sample' : 'SELECT value FROM sample',
    evidence: 'private evidence',
  }));
  await writeFile(dataset, JSON.stringify(rows));
  const run = join(await realpath(directory), 'batches', 'execution');
  return { directory, run, dataset, dbRoot, ids, model, image };
}

function complete(input, index, sql = 'SELECT value FROM sample') {
  assert.equal(input.paths.length, 11);
  assert.match(input.question, /^Question \d/u);
  const database = input.paths.find(({ path }) => path === `db${index}/db${index}.sqlite`);
  const submission = { database_id: database.id, sql };
  return { status: 'completed', text: JSON.stringify(submission), submission,
    evidence: { session_id: `session-${index}`, tool_calls: [
      { name: 'list_sqlite_databases', status: 'completed' },
      { name: 'query_sqlite', call_id: `query-${index}`, status: 'completed', arguments: { database_id: database.id, sql } },
    ] } };
}

test('an attempt creation conflict stops parallel admission before calling another model', async t => {
  const options = await fixture(t);
  await createTestExecution(options);
  const admitted = [];
  let calls = 0;
  await assert.rejects(runBatch(options.run, async input => {
    calls++;
    return complete(input, 1);
  }, { concurrency: 2, beforeQuestion(id) {
    admitted.push(id);
    if (id === 37) mkdirSync(join(options.run, 'questions', '37', 'attempts', '1'));
    return true;
  } }), { code: 'EEXIST' });
  assert.deepEqual(admitted, [37]);
  assert.equal(calls, 0);
});

test('parallel checkpoint rejection keeps the writer locked until the active attempt finishes', async t => {
  const options = await fixture(t, [37, 1, 2]);
  await createTestExecution(options);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { run } = options;
  const pending = runBatch(run, async input => {
    entered.resolve();
    await release.promise;
    return complete(input, 0);
  }, { concurrency: 2, checkpoints: { 1: 'changed' } });
  const rejected = assert.rejects(pending, { code: 'runtime_mismatch' });
  await entered.promise;
  try {
    await assert.rejects(runBatch(run, () => assert.fail('second writer')), { code: 'writer_busy' });
  } finally { release.resolve(); }
  await rejected;
  assert.deepEqual(readBatch(run).items.map(i => i.state), ['graded', 'pending', 'pending']);
  const resumed = await runBatch(run, async input => complete(input, 1), { concurrency: 2, limit: 1 });
  assert.equal(resumed.processed, 1);
  assert.deepEqual(readBatch(run).items.map(i => i.state), ['graded', 'graded', 'pending']);
});

test('a fixed batch stops at a question boundary and resumes without rerunning a published grade', async (t) => {
  const options = await fixture(t);
  await writeFile(join(options.dbRoot, 'db0', 'column-notes.csv'), 'private column notes');
  await createTestExecution(options);
  const snapshots = [];
  await runBatch(options.run, async (input) => {
    snapshots.push(input.snapshot);
    assert.match(input.question, /^Question 0/u);
    await assert.rejects(readFile(join(input.snapshot, 'db0', 'column-notes.csv')), { code: 'ENOENT' });
    return complete(input, 0);
  }, { limit: 1 });
  const first = await readFile(join(options.run, 'questions', '37', 'answer.json'), 'utf8');
  const answer = JSON.parse(first);
  assert.notEqual(answer.submission.database_id, answer.scoring_submission.database_id);
  assert.deepEqual(readBatch(options.run).items.map(({ state }) => state), ['graded', 'pending']);
  await rm(options.dataset);
  await runBatch(options.run, async (input) => {
    snapshots.push(input.snapshot);
    assert.match(input.question, /^Question 1/u);
    return complete(input, 1);
  });
  await runBatch(options.run, () => assert.fail('A published score must never call the answerer'));
  assert.equal(snapshots[0], snapshots[1]);
  assert.equal((await readdir(snapshots[0])).length, 11);
  assert.equal(await readFile(join(options.run, 'questions', '37', 'answer.json'), 'utf8'), first);
  assert.deepEqual(readBatch(options.run).items.map(({ result, attempts }) => [result.question_id, result.ex, attempts.length]),
    [[37, 1, 1], [1, 1, 1]]);
  const regraded = join(options.directory, 'regraded');
  await regradeBatch(options.run, regraded);
  assert.equal(showResult(regraded, '1').ex, 1);
  assert.equal(JSON.parse(await readFile(join(regraded, 'run.json'), 'utf8')).regraded_from, await realpath(options.run));
});

test('batch grading distinguishes verified SQL, invalid submissions and abstention', async (t) => {
  const options = await fixture(t, [37, 1, 2, 3, 4, 5, 6]);
  await createTestExecution(options);
  const previewSql = `WITH RECURSIVE numbers(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 105)
    SELECT abs(CASE WHEN n = 105 THEN -9223372036854775808 ELSE n END) FROM numbers`;
  await runBatch(options.run, async (input) => {
    const index = Number(/^Question (\d)/u.exec(input.question)[1]);
    if (index === 4) {
      return { status: 'completed', text: '', submission: { database_id: 'unknown', sql: 'SELECT 1' }, evidence: {} };
    }
    if (index === 5) return { status: 'completed', text: '{"abstain":true}', evidence: {} };
    if (index === 6) return { status: 'completed', text: '', submission: { abstain: true }, evidence: {} };
    if (index === 2) return complete(input, index, 'SELECT value FROM sample WHERE value = -1');
    if (index === 3) {
      const sources = new SQLiteSources(join(options.directory, 'preview-source.json'));
      sources.configure({ kind: 'directory', path: input.snapshot });
      const { databases } = await sources.list();
      const database = databases.find(({ path }) => path === 'db3/db3.sqlite');
      const preview = await sources.query(database.id, previewSql);
      assert.equal(preview.truncated, true);
      return complete(input, index, previewSql);
    }
    const outcome = complete(input, index);
    const trial = index === 0 ? complete(input, index, 'SELECT 1') : complete(input, 0);
    return { ...outcome, evidence: trial.evidence };
  });
  const { items } = readBatch(options.run);
  assert.deepEqual(items.map(({ result, answer }) => [result.status, answer.evidence.sql_validation?.status]), [
    ['invalid_submission', 'not_executed'],
    ['invalid_submission', 'not_executed'],
    ['result_mismatch', 'verified'],
    ['invalid_submission', 'sql_error'],
    ['invalid_submission', 'unknown_database'],
    ['invalid_submission', undefined],
    ['abstained', undefined],
  ]);
  for (const { answer, result } of items) {
    if (result.status === 'invalid_submission') assert.equal(answer.scoring_submission, null);
  }
});

test('column projection regrade requires one complete mapping and retains the original BIRD EX', async (t) => {
  const options = await fixture(t, [37, 1, 2, 3, 4, 5, 6]);
  const dataset = JSON.parse(await readFile(options.dataset, 'utf8'));
  const cases = [
    ["VALUES ('A', 10), ('B', 20)", "VALUES (20, 'B'), (10, 'A')", 0, 1],
    ["VALUES ('A', 10), ('B', 20)", "VALUES (10, 'x', 'A'), (20, 'y', 'B'), (10, 'z', 'A')", 0, 1],
    ["VALUES ('A', 10), ('B', 20)", "VALUES (20, 'x', 'A'), (10, 'y', 'B')", 0, 0],
    ["VALUES ('A'), ('B')", "VALUES ('A', 0), ('B', 0), ('C', 0)", 0, 0],
    ['SELECT 0, 1 WHERE 0', 'SELECT 0 WHERE 0', 1, 0],
    ['SELECT 0 WHERE 0', 'SELECT 0, 1 WHERE 0', 1, 1],
    ["VALUES (9007199254740993, X'21', 'a' || char(0) || 'b', NULL)",
      "VALUES (NULL, 'a' || char(0) || 'b', X'21', 9007199254740993)", 0, 1],
  ];
  await writeFile(options.dataset, JSON.stringify(dataset.map((row, index) => ({ ...row, SQL: cases[index][0] }))));
  await createTestExecution(options);
  const planPath = join(options.run, 'batch.json');
  const plan = JSON.parse(await readFile(planPath, 'utf8'));
  assert.equal(plan.scorer.version, 'bird-column-projection-ex-v1');
  await runBatch(options.run, async (input) => {
    const index = Number(/^Question (\d)/u.exec(input.question)[1]);
    return complete(input, index, cases[index][1]);
  });
  const original = readBatch(options.run).items.map(({ result }) => [result.ex, result.bird_ex]);
  assert.ok(readBatch(options.run).items.every(({ result }) => result.scorer_version === 'bird-column-projection-ex-v1'));
  assert.deepEqual(original, cases.map((entry) => [entry[3], entry[2]]));
  const output = join(options.directory, 'projected');
  await regradeBatch(options.run, output);
  const results = JSON.parse(await readFile(join(output, 'results.json'), 'utf8'));
  assert.deepEqual(results.map(({ ex }) => ex), cases.map((entry) => entry[3]));
  assert.ok(results.every(({ scorer_version }) => scorer_version === 'bird-column-projection-ex-v1'));
  assert.deepEqual(readBatch(options.run).items.map(({ result }) => [result.ex, result.bird_ex]), original);
});

test('a self-contained snapshot or run with no execution binding cannot be read or regraded as a managed batch', async t => {
  const f = await fixture(t);
  await createTestExecution(f);
  const file = join(f.run, 'batch.json');
  const { execution, ...unbound } = readPlan(f.run);
  const parent = join(execution.original_run, 'batch.json');
  const frozen = await readFile(parent);
  await writeFile(parent, JSON.stringify(unbound));
  assert.throws(() => readBatch(f.run));
  await writeFile(parent, frozen);
  for (const plan of [unbound, { ...unbound, format_version: 1, execution },
    ...['B', 'C'].map(strategy => ({ ...unbound, format_version: 2, execution: { ...execution, strategy,
      material_version: unbound.snapshot_id } }))]) {
    const text = JSON.stringify(plan);
    await writeFile(file, text);
    assert.throws(() => readBatch(f.run));
    await assert.rejects(regradeBatch(f.run, join(f.directory, 'invalid')));
    assert.equal(await readFile(file, 'utf8'), text);
  }
});

test('a retired answer contract cannot resume model execution', async (t) => {
  const options = await fixture(t, [37]);
  await createTestExecution(options);
  const manifestPath = join(options.run, 'batch.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  await writeFile(manifestPath, JSON.stringify({ ...manifest, prompt: { version: 'bird-sqlite-v3', text: prompt } }));
  await assert.rejects(runBatch(options.run, () => assert.fail('The model must not run')), { code: 'runtime_mismatch' });
});

test('an exited writer leaves its prediction recoverable and a fully generated score is only published once', async (t) => {
  const options = await fixture(t, [37]);
  await createTestExecution(options);
  const batchModule = new URL('../packages/semantic-eval/src/batch.ts', import.meta.url).href;
  const scoreModule = new URL('../packages/semantic-eval/src/single.ts', import.meta.url).href;
  async function exitDuringScore(afterScore) {
    const script = `
      import { runBatch } from ${JSON.stringify(batchModule)};
      import { scoreAnswer } from ${JSON.stringify(scoreModule)};
      await runBatch(process.argv[1], async ({ paths }) => {
        const args = { database_id: paths[0].id, sql: 'SELECT value FROM sample' };
        return { status: 'completed', text: JSON.stringify(args), submission: args, evidence: { tool_calls: [
          { name: 'query_sqlite', call_id: 'query-1', status: 'completed', arguments: args },
        ] } };
      }, { score: async (...args) => {
        if (${afterScore}) await scoreAnswer(...args);
        process.exit(83);
      } });
    `;
    await assert.rejects(promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, options.run]), { code: 83 });
  }
  await exitDuringScore(false);
  assert.equal(readBatch(options.run).items[0].state, 'awaiting_score');
  const regraded = join(options.directory, 'prior-to-score');
  await regradeBatch(options.run, regraded);
  assert.equal(showResult(regraded, '37').ex, 1);
  await exitDuringScore(true);
  await runBatch(options.run, () => assert.fail('The prediction already exists'),
    { score: () => assert.fail('The finished score already exists') });
  const item = readBatch(options.run).items[0];
  assert.equal(item.result.ex, 1);
  assert.deepEqual(item.attempts.map(({ end }) => end.status), ['interrupted', 'scored']);
});

test('one writer can run at a time and model failure can be retried in a later invocation', async (t) => {
  const options = await fixture(t, [37]);
  await createTestExecution(options);
  const { promise: entered, resolve: enter } = Promise.withResolvers();
  const { promise: finish, resolve } = Promise.withResolvers();
  const active = runBatch(options.run, async () => {
    enter();
    await finish;
    return { status: 'model_error', code: 'model_http_429', evidence: {} };
  });
  await entered;
  try {
    await assert.rejects(runBatch(options.run, () => assert.fail('A second writer must not run')), /批次正在执行/u);
  } finally {
    resolve();
    await active;
  }
  assert.equal(readBatch(options.run).items[0].state, 'infrastructure_failure');
  await runBatch(options.run, async (input) => complete(input, 0));
  assert.deepEqual(readBatch(options.run).items[0].attempts.map(({ end }) => end.code), ['model_http_429', undefined]);
});

test('batch validation rejects invalid IDs, a modified snapshot and an incompatible runtime', async (t) => {
  const options = await fixture(t);
  for (const ids of [[], [37, 37], [300]]) {
    await assert.rejects(createBatch({ ...options, ids }), /题号/u);
  }
  await createTestExecution(options);
  const manifestPath = join(options.run, 'batch.json');
  const manifestText = await readFile(manifestPath, 'utf8');
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.snapshot.length, 11);
  assert.match(manifest.snapshot[0].sha256, /^[a-f0-9]{64}$/u);
  assert.deepEqual(manifest.model, model);
  await writeFile(manifestPath, JSON.stringify({ ...manifest, prompt: { ...manifest.prompt, version: 'old' } }));
  const unreachable = () => assert.fail('An invalid plan must be rejected before a request');
  await assert.rejects(runBatch(options.run, unreachable), /版本/u);
  await writeFile(manifestPath, manifestText);
  await runBatch(options.run, async (input) => complete(input, 0), { limit: 1 });
  const file = join(batchSnapshotDirectory(options.run, readPlan(options.run)), 'db0', 'db0.sqlite');
  await chmod(file, 0o600);
  await appendFile(file, 'changed');
  await assert.rejects(runBatch(options.run, unreachable), /快照/u);
  await assert.rejects(regradeBatch(options.run, join(options.directory, 'fail')), /快照/u);
});

test('shared publication survives process exits and concurrent creators only copy one version', async (t) => {
  const options = await fixture(t, [37]);
  const sharedRunRoot = await realpath(options.directory);
  const batches = join(sharedRunRoot, 'batches');
  await mkdir(batches);
  const copies = join(sharedRunRoot, 'copies');
  const store = join(sharedRunRoot, 'snapshots');
  const batchModule = new URL('../packages/semantic-eval/src/batch.ts', import.meta.url).href;
  const script = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { basename, dirname } from 'node:path';
    const [options, copies, stop] = process.argv.slice(1);
    const copy = fs.copyFileSync;
    fs.copyFileSync = (...args) => {
      fs.appendFileSync(copies, '1');
      if (stop === 'source-drift' && basename(args[0]) === 'db9.sqlite') {
        const extra = dirname(dirname(args[0])) + '/dbExtra';
        fs.mkdirSync(extra);
        copy(args[0], extra + '/dbExtra.sqlite');
      }
      return copy(...args);
    };
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (!basename(from).startsWith('.prepare-')) return rename(from, to);
      if (stop === 'before') process.exit(81);
      rename(from, to);
      if (stop === 'after') process.exit(82);
    };
    const rm = fs.rmSync;
    fs.rmSync = (path, ...args) => {
      if (stop === 'manifest-cleanup' && basename(dirname(path)).startsWith('.prepare-') && basename(path).startsWith('.tmp-')) {
        throw Object.assign(new Error('Injected transient denial while unlinking manifest temporary file'), { code: 'EPERM' });
      }
      return rm(path, ...args);
    };
    syncBuiltinESMExports();
    const { createBatch } = await import(${JSON.stringify(batchModule)});
    await createBatch(JSON.parse(options));
  `;
  const create = (name, stop = '') => promisify(execFile)(process.execPath, ['--input-type=module', '-e', script,
    JSON.stringify({ ...options, sharedRunRoot, run: join(batches, name) }), copies, stop]);
  const published = async () => (await readdir(store)).filter((name) => /^[a-f0-9]{64}$/u.test(name));
  await assert.rejects(create('before', 'before'), { code: 81 });
  assert.deepEqual(await published(), []);
  assert.deepEqual(await readdir(batches), []);
  await assert.rejects(create('after', 'after'), { code: 82 });
  const [id] = await published();
  assert.match(id, /^[a-f0-9]{64}$/u);
  assert.deepEqual(await readdir(batches), []);
  await create('retry');
  assert.equal(readPlan(join(batches, 'retry')).snapshot_id, id);
  assert.equal((await readFile(copies, 'utf8')).length, 22);

  const changed = new DatabaseSync(join(options.dbRoot, 'db0', 'db0.sqlite'));
  changed.exec('UPDATE sample SET value = 9');
  changed.close();
  await Promise.all([create('concurrent-a'), create('concurrent-b')]);
  const a = readPlan(join(batches, 'concurrent-a')).snapshot_id;
  const b = readPlan(join(batches, 'concurrent-b')).snapshot_id;
  assert.equal(a, b);
  assert.notEqual(a, id);
  assert.deepEqual(new Set(await published()), new Set([a, id]));
  assert.equal((await readFile(copies, 'utf8')).length, 33);
  await verifyBatchSnapshot(join(batches, 'retry'));
  await verifyBatchSnapshot(join(batches, 'concurrent-a'));

  const updated = new DatabaseSync(join(options.dbRoot, 'db0', 'db0.sqlite'));
  updated.exec('UPDATE sample SET value = 10');
  updated.close();
  await create('manifest', 'manifest-cleanup');
  await verifyBatchSnapshot(join(batches, 'manifest'));

  const drifting = new DatabaseSync(join(options.dbRoot, 'db0', 'db0.sqlite'));
  drifting.exec('UPDATE sample SET value = 11');
  drifting.close();
  const beforeDrift = await published();
  await assert.rejects(create('source-drift', 'source-drift'), /候选库/u);
  assert.deepEqual(await published(), beforeDrift);
  assert.ok(!(await readdir(batches)).includes('source-drift'));
});

test('shared batches reject forged references, external links and changed manifests while preserving reports', async (t) => {
  const options = await fixture(t, [37]);
  const sharedRunRoot = await realpath(options.directory);
  const run = join(sharedRunRoot, 'batches', 'managed');
  await mkdir(join(sharedRunRoot, 'batches'));
  await createTestExecution({ ...options, run, sharedRunRoot });
  await runBatch(run, async (input) => complete(input, 0));
  const batch = join(run, 'batch.json');
  const original = await readFile(batch, 'utf8');
  const plan = JSON.parse(original);
  const unreachable = () => assert.fail('Unsafe snapshots must fail before the model runs');
  for (const snapshot_id of ['../outside', 'a'.repeat(64), `${plan.snapshot_id}\n`]) {
    await writeFile(batch, JSON.stringify({ ...plan, snapshot_id }));
    await assert.rejects(runBatch(run, unreachable), { code: 'snapshot_mismatch' });
  }
  await writeFile(batch, original);
  const version = join(sharedRunRoot, 'snapshots', plan.snapshot_id);
  await rename(version, join(sharedRunRoot, 'offline-version'));
  await assert.rejects(verifyBatchSnapshot(run), { code: 'snapshot_mismatch' });
  assert.equal(readBatch(run).items[0].result.ex, 1);
  await rename(join(sharedRunRoot, 'offline-version'), version);
  const manifest = join(version, 'manifest.json');
  const content = await readFile(manifest, 'utf8');
  await writeFile(manifest, '{}');
  await assert.rejects(runBatch(run, unreachable), { code: 'snapshot_mismatch' });
  await writeFile(manifest, content);
  const file = join(version, 'databases', 'db0', 'db0.sqlite');
  await rm(file);
  await link(join(options.dbRoot, 'db0', 'db0.sqlite'), file);
  await assert.rejects(regradeBatch(run, join(options.directory, 'broken-regrade')), { code: 'snapshot_mismatch' });
  assert.equal(readBatch(run).items[0].result.ex, 1);
});

test('shared preparation refuses noncanonical managed directory spellings on Windows', { skip: process.platform !== 'win32' }, async (t) => {
  const options = await fixture(t, [37]);
  const sharedRunRoot = await realpath(options.directory);
  const run = join(sharedRunRoot, 'batches', 'managed');
  const uppercaseBatches = join(sharedRunRoot, 'BATCHES');
  await mkdir(uppercaseBatches);
  await assert.rejects(createBatch({ ...options, run, sharedRunRoot }));
  assert.deepEqual(await readdir(uppercaseBatches), []);
  await rm(uppercaseBatches, { recursive: true });
  await mkdir(join(sharedRunRoot, 'batches'));
  const uppercaseSnapshots = join(sharedRunRoot, 'SNAPSHOTS');
  await mkdir(uppercaseSnapshots);
  await assert.rejects(createBatch({ ...options, run, sharedRunRoot }));
  assert.deepEqual(await readdir(uppercaseSnapshots), []);
  assert.deepEqual(await readdir(join(sharedRunRoot, 'batches')), []);
});

test('CLI regrades a shared plan and shows the saved prediction score without model credentials', async (t) => {
  const options = await fixture(t, [37]);
  const sharedRunRoot = await realpath(options.directory);
  const run = join(sharedRunRoot, 'batches', 'managed');
  await mkdir(join(sharedRunRoot, 'batches'));
  await createTestExecution({ ...options, run, sharedRunRoot });
  await runBatch(run, async (input) => complete(input, 0), { score: async () => { throw new Error('score interrupted'); } });
  await rm(options.dbRoot, { recursive: true });
  const invoke = async (...args) => JSON.parse((await promisify(execFile)(process.execPath,
    ['packages/semantic-eval/src/cli.ts', ...args])).stdout);
  const output = join(options.directory, 'cli-regrade');
  await invoke('regrade', '--from', run, '--run', output);
  assert.equal((await invoke('show', '--run', output, '--question-id', '37')).ex, 1);
});

test('snapshot drift stops parallel admission, drains active attempts and cannot publish a prediction', async t => {
  const options = await fixture(t, [37, 1, 2]);
  await createTestExecution(options);
  const file = join(batchSnapshotDirectory(options.run, readPlan(options.run)), 'db0', 'db0.sqlite');
  const original = await readFile(file);
  const changed = Promise.withResolvers();
  const result = runBatch(options.run, async input => {
    if (input.question.startsWith('Question 0 ')) {
      await chmod(file, 0o600);
      await appendFile(file, 'changed while answering');
      changed.resolve();
    }
    await changed.promise;
    return complete(input, 0);
  }, { concurrency: 2 });
  await assert.rejects(result, { code: 'snapshot_mismatch' });
  const { items } = readBatch(options.run);
  assert.deepEqual(items.map(i => i.attempts.length), [1, 1, 0]);
  for (const failed of items.slice(0, 2)) {
    assert.equal(failed.answer, undefined);
    assert.equal(failed.attempts[0].end.stage, 'answer');
  }
  await writeFile(file, original);
  await runBatch(options.run, async input => complete(input, 0), { limit: 1 });
  assert.equal(readBatch(options.run).items[0].answer.attempt, 2);
});

test('a verification infrastructure failure preserves the failed attempt and can be retried', async (t) => {
  const options = await fixture(t, [37]);
  await createTestExecution(options);
  const file = join(batchSnapshotDirectory(options.run, readPlan(options.run)), 'db0', 'db0.sqlite');
  const original = await readFile(file);
  let text;
  await assert.rejects(runBatch(options.run, async (input) => {
    await rm(file);
    const answer = complete(input, 0);
    text = answer.text;
    return answer;
  }), { code: 'snapshot_mismatch' });
  const failed = readBatch(options.run).items[0];
  assert.equal(failed.state, 'infrastructure_failure');
  assert.equal(failed.answer, undefined);
  assert.equal(failed.result, undefined);
  const { end } = failed.attempts[0];
  assert.equal(end.code, 'sql_validation_failed');
  assert.equal(end.evidence.sql_validation.status, 'infrastructure_error');
  assert.equal(end.text, text);
  await writeFile(file, original);
  await runBatch(options.run, async (input) => complete(input, 0));
  assert.equal(readBatch(options.run).items[0].result.ex, 1);
});

test('batch metrics count published rows once and exclude unavailable EX from SQL accuracy', async (t) => {
  const { summarizeBatch } = await import('../packages/semantic-eval/src/report.ts');
  const options = await fixture(t, [37, 1, 2, 3, 4, 5, 6]);
  await createTestExecution(options);
  const pending = summarizeBatch(readBatch(options.run).items);
  for (const metric of [pending.selection, pending.sql, pending.endToEnd]) {
    assert.deepEqual(metric, { numerator: 0, denominator: 0 });
  }
  await runBatch(options.run, async (input) => {
    const index = Number(/^Question (\d)/u.exec(input.question)[1]);
    if (index === 3) return { status: 'model_error', code: 'model_http_429', evidence: {} };
    if (index === 5) return { status: 'completed', text: 'no submission', evidence: {} };
    return complete(input, index === 1 ? 0 : index, index === 2 ? 'SELECT missing FROM sample' : undefined);
  }, { limit: 6 });
  const { items } = readBatch(options.run);
  assert.equal(items[2].answer.scoring_submission, null);
  assert.equal(items[2].answer.evidence.sql_validation.status, 'sql_error');
  assert.equal(items[2].result.status, 'invalid_submission');
  assert.deepEqual(summarizeBatch(items), {
    planned: 7, graded: 4, published: 5, incomplete: 1, infrastructure: 2,
    selection: { numerator: 2, denominator: 5 },
    sql: { numerator: 1, denominator: 1 },
    endToEnd: { numerator: 1, denominator: 4 },
  });
});

test('the shared report preserves mixed accuracy, timeout stages and optional usage', async (t) => {
  const { projectReport, projectEvidence, projectAttempts } = await import('../packages/semantic-eval/src/report.ts');
  const { scoreAnswer } = await import('../packages/semantic-eval/src/single.ts');
  const options = await fixture(t, [37, 1, 2, 4, 5, 6]);
  await createTestExecution(options);
  await runBatch(options.run, async (input) => {
    const index = Number(/^Question (\d)/u.exec(input.question)[1]);
    if (index === 5) return { status: 'model_error', code: 'model_http_429', evidence: {} };
    return complete(input, index === 1 ? 0 : index);
  }, { limit: 5, score: (directory, grading, question, prediction, verify) => {
    // Inject a prediction-side SQL error to exercise the report's failure classification.
    const submitted = question.question_id === 2 ? { ...prediction, sql: 'SELECT missing FROM sample' } : prediction;
    return scoreAnswer(directory, grading, question, submitted, verify);
  } });
  const { items, plan } = readBatch(options.run);
  const report = projectReport(items, plan.snapshot);
  assert.deepEqual(report.summary, {
    planned: 6, published: 4, graded: 3, infrastructure: 2, incomplete: 1,
    selection: { numerator: 3, denominator: 4 }, sql: { numerator: 1, denominator: 2 },
    endToEnd: { numerator: 1, denominator: 3 },
  });
  assert.deepEqual(report.rows.map(({ questionId, state, ex, predictedDb }) => [questionId, state, ex, predictedDb]), [
    [37, 'graded', 1, 'db0'], [1, 'graded', 0, 'db0'], [2, 'graded', 0, 'db2'],
    [4, 'infrastructure_failure', null, 'db4'], [5, 'infrastructure_failure', null, undefined],
    [6, 'pending', null, undefined],
  ]);
  assert.equal(report.rows[2].reason.key, 'prediction_sql_error');
  assert.equal(report.rows[3].reason.key, 'reference_sql_error');
  assert.equal(report.rows[4].reason.key, 'model_http_429');
  const timeouts = projectReport(['prediction', 'reference', 'infrastructure'].map((stage) => ({
    ...items[0], result: { ...items[0].result, status: 'timeout', stage },
  })), plan.snapshot);
  assert.deepEqual(timeouts.rows.map(({ reason }) => reason.key), ['timeout:prediction', 'timeout:reference', 'timeout:infrastructure']);
  assert.deepEqual(projectReport([items[5]], plan.snapshot).summary.endToEnd, { numerator: 0, denominator: 0 });
  assert.deepEqual(JSON.parse(JSON.stringify(projectEvidence({ protocol: 'dsh', model_requests: 2, usage: { input_tokens: 0, cache_read_input_tokens: 0, requests_with_usage: 1 } }).usage)),
    { input: 0, cacheRead: 0, requestsWithUsage: 1, requests: 2, cacheApplicable: true });
  assert.deepEqual(JSON.parse(JSON.stringify(projectEvidence(undefined).usage)), { cacheApplicable: false });
  assert.deepEqual(projectAttempts([
    { number: 1, start: { kind: 'answer', at: '2026-12-08T00:00:00Z' } },
    { number: 2, start: { kind: 'score', at: '2026-12-08T00:00:01Z' },
      end: { status: 'host_error', stage: 'score', at: '2026-12-08T00:00:02Z', duration_ms: 0, code: 'score_failed' } },
  ]).map(({ kind, status, stage, durationMs }) => [kind, status, stage, durationMs]),
    [['answer', undefined, undefined, undefined], ['score', 'host_error', 'score', 0]]);
});
