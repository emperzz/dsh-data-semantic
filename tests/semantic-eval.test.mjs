import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SQLiteSources } from 'dsh-semantic-core';

const cli = fileURLToPath(new URL('../packages/semantic-eval/src/cli.ts', import.meta.url));
const run = (...args) => promisify(execFile)(process.execPath, [cli, ...args]);
const output = async (...args) => JSON.parse((await run(...args)).stdout);
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
const countForever = 'WITH RECURSIVE c(n) AS (VALUES(1) UNION ALL SELECT n FROM c) SELECT count(*) FROM c';
const one = 'SELECT 1';
const series = 'WITH RECURSIVE c(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM c WHERE n < 501)';

async function fixture(t) {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'semantic-eval-'));
  t.after(() => rm(home, { force: true, recursive: true }));
  const root = join(home, '数据库 #');
  for (const id of ['alpha', 'beta']) {
    await mkdir(join(root, id), { recursive: true });
    const db = new DatabaseSync(join(root, id, `${id}.sqlite`));
    try {
      if (id === 'beta') db.exec("PRAGMA encoding='UTF-16be'");
      db.exec('CREATE TABLE t(x); INSERT INTO t VALUES (1), (2), (2)');
      db.exec('CREATE TABLE t\u00a0(x); INSERT INTO t\u00a0 VALUES (11)');
    } finally {
      db.close();
    }
  }
  const sources = new SQLiteSources(join(home, 'source.json'));
  sources.configure({ kind: 'directory', path: root });
  const { id } = (await sources.list()).databases.find(({ path }) => path === 'alpha/alpha.sqlite');
  return { home, root, sources, id };
}

test('compares complete ordered-column row sets with BIRD numeric equality', async (t) => {
  const { sources, id } = await fixture(t);
  const pairs = [
    ['SELECT DISTINCT x FROM t ORDER BY x DESC', 'SELECT x FROM t', true],
    ['SELECT 1 AS a, 2 AS a', 'SELECT 2, 1', false],
    ["SELECT 9007199254740992, x'ff', NULL, -0.0, 1e999", "SELECT 9007199254740992.0, x'ff', NULL, 0, 1e999", true],
    ['SELECT 9007199254740993', 'SELECT 9007199254740992.0', false],
    ["SELECT '1'", 'SELECT 1', false],
    ["SELECT x'31'", "SELECT '1'", false],
    ['SELECT NULL', "SELECT 'null'", false],
    ["SELECT 'a' || char(0) || 'b'", "SELECT 'a'", false],
    ["SELECT 'é' || char(0) || '字'", "SELECT CAST(x'C3A900E5AD97' AS TEXT) -- trailing comment;", true],
    ["SELECT char(65279) || 'x'", "SELECT 'x'", false],
    ['SELECT "literal"', "SELECT 'literal'; /* trailing comment */", true],
    ['SELECT 1 /* comment ending at EOF', 'SELECT 1', true],
    ['SELECT x FROM t\u00a0', 'SELECT 11', true],
    ['SELECT x FROM t WHERE 0', 'SELECT x, x FROM t WHERE 0', true],
    [`${series} SELECT n FROM c`, `${series} SELECT n FROM c WHERE n <= 500`, false],
    ['SELECT zeroblob(1048576) UNION ALL SELECT 1', 'SELECT zeroblob(1048576) UNION ALL SELECT 2', false],
  ];
  for (const [prediction, reference, equal] of pairs) {
    assert.deepEqual(await sources.compare(id, prediction, reference), { equal }, prediction);
  }
  const wide = (await sources.list()).databases.find(({ path }) => path === 'beta/beta.sqlite');
  assert.deepEqual(await sources.compare(wide.id, "SELECT 'a' || char(0) || '字'", "SELECT CAST(x'006100005B57' AS TEXT)"), { equal: true });
  assert.deepEqual(await sources.compare(wide.id, "SELECT 'a' || char(0) || '字'", "SELECT 'a'"), { equal: false });
});

test('identifies failures by side, keeps the database read-only and requires a stable snapshot', async (t) => {
  const { root, sources, id } = await fixture(t);
  const file = join(root, 'alpha', 'alpha.sqlite');
  const contents = await readFile(file);
  for (const [prediction, reference, kind, stage] of [
    ['SELECT missing FROM t', one, 'sql_error', 'prediction'],
    ['SELECT ?', one, 'sql_error', 'prediction'],
    ["SELECT CAST(x'ff' AS TEXT)", one, 'sql_error', 'prediction'],
    [one, 'SELECT missing FROM t', 'sql_error', 'reference'],
    ['SELECT 1; DELETE FROM t', one, 'sql_error', 'prediction'],
    ['WITH c AS (SELECT 1) DELETE FROM t RETURNING x', one, 'sql_error', 'prediction'],
    ['SELECT load_extension(\'forbidden\')', one, 'sql_error', 'prediction'],
    ['SELECT zeroblob(20000000)', one, 'resource_limit', 'prediction'],
    [one, 'SELECT zeroblob(90000000)', 'resource_limit', 'reference'],
    [countForever, one, 'timeout', 'prediction'],
    [one, countForever, 'timeout', 'reference'],
  ]) {
    const result = await sources.compare(id, prediction, reference, kind === 'timeout' ? { timeoutMs: 3500 } : {});
    assert.deepEqual([result.kind, result.stage], [kind, stage], prediction);
    assert.ok(result.message);
  }
  assert.deepEqual(await readFile(file), contents);
  await writeFile(file + '-wal', 'uncheckpointed');
  await assert.rejects(sources.compare(id, one, one), /快照.*日志/u);
});

test('projects question text, scores each saved submission and regrades from the stored inputs', async (t) => {
  const { home, root, id } = await fixture(t);
  const dataset = join(home, 'dev.json');
  const questions = join(home, 'questions.json');
  const predictionsPath = join(home, 'predictions.json');
  const first = join(home, 'first');
  const second = join(home, 'second');
  const cases = [
    [10, 'alpha', 'SELECT x FROM t', { database_id: id, sql: 'SELECT DISTINCT x FROM t' }, 'correct', 1],
    [21, 'beta', 'SELECT x FROM t', { database_id: id, sql: 'SELECT x FROM t' }, 'wrong_database', 0],
    [9, 'alpha', one, { database_id: id, sql: 'SELECT s FROM t' }, 'prediction_sql_error', 0],
    [53, 'alpha', one, { database_id: id, sql: 'SELECT 2' }, 'result_mismatch', 0],
    [27, 'alpha', one, { abstain: true }, 'abstained', 0],
    [18, 'alpha', one, undefined, 'missing_submission', 0],
    [124, 'alpha', one, { database_id: id, sql: ' ' }, 'invalid_submission', 0],
    [38, 'alpha', one, { database_id: 'alpha', sql: one }, 'unknown_database', 0],
    [90, 'alpha', 'SELECT missing FROM t', { database_id: id, sql: one }, 'reference_sql_error', null],
    [707, 'missing', one, { database_id: 'missing', sql: one }, 'infrastructure_error', null],
    [111, 'alpha', `${series} SELECT n FROM c`, { database_id: id, sql: `${series} SELECT n FROM c WHERE n <= 500` }, 'result_mismatch', 0],
    [327, 'alpha', one, { database_id: id, sql: 'SELECT zeroblob(20000000)' }, 'resource_limit', 0],
  ];
  await writeFile(dataset, JSON.stringify(cases.map(([question_id, db_id, SQL]) => ({ question_id, db_id, SQL,
    question: `检索 ${question_id}`, evidence: '仅评分侧可读', difficulty: 'simple' }))));
  const predictionBytes = JSON.stringify(Object.fromEntries(cases.map(([questionId, , , submission]) => [questionId, submission])), null, 4);
  await writeFile(predictionsPath, predictionBytes);

  await run('prepare', '--dataset', dataset, '--out', questions);
  assert.deepEqual(await readJson(questions), cases.map(([questionId]) => ({ question: `检索 ${questionId}` })));
  const discoveries = await output('databases', '--db-root', root);
  assert.deepEqual(discoveries.databases.map(({ path, db_id }) => [path, db_id]), [['alpha/alpha.sqlite', 'alpha'], ['beta/beta.sqlite', 'beta']]);
  assert.equal(discoveries.databases[0].database_id, id);
  await run('score', '--dataset', dataset, '--db-root', root, '--predictions', predictionsPath, '--run', first);
  assert.equal(await readFile(join(first, 'predictions.json'), 'utf8'), predictionBytes);
  const manifest = await readJson(join(first, 'run.json'));
  assert.deepEqual(manifest.databases, discoveries.databases);
  assert.deepEqual(manifest.questions[0], { question_id: 10, db_id: 'alpha', SQL: 'SELECT x FROM t', evidence: '仅评分侧可读', difficulty: 'simple' });
  assert.ok(manifest.scorer.version);
  assert.ok(manifest.scorer.sqlite_version);
  const results = await readJson(join(first, 'results.json'));
  assert.deepEqual(results.map(({ question_id, status, ex }) => [question_id, status, ex]),
    cases.map(([questionId, , , , status, ex]) => [questionId, status, ex]));
  const result = await output('show', '--run', first, '--question-id', '21');
  assert.deepEqual(result, results[1]);
  assert.equal(result.target_db_id, 'beta');
  assert.equal(result.selected_db_id, 'alpha');
  assert.equal(result.scorer_version, manifest.scorer.version);
  assert.equal(result.stage, undefined);

  await rm(dataset);
  await rm(predictionsPath);
  await run('regrade', '--from', first, '--run', second);
  assert.equal((await readJson(join(second, 'run.json'))).regraded_from, first);
  assert.deepEqual(await readJson(join(second, 'results.json')), results);
  await assert.rejects(run('regrade', '--from', first, '--run', first));
  assert.deepEqual(await readJson(join(first, 'results.json')), results);

  const edited = join(home, 'edited');
  await mkdir(edited);
  const [alpha, beta] = manifest.databases;
  await writeFile(join(edited, 'run.json'), JSON.stringify({ ...manifest, databases: [
    { ...alpha, database_id: beta.database_id }, { ...beta, database_id: alpha.database_id },
  ] }));
  await writeFile(join(edited, 'predictions.json'), predictionBytes);
  await assert.rejects(run('regrade', '--from', edited, '--run', join(home, 'rejected')),
    (error) => /数据库映射/u.test(error.stderr));

  await rename(root, `${root}-missing`);
  const third = join(home, 'third');
  await run('regrade', '--from', first, '--run', third);
  assert.equal((await output('show', '--run', third, '--question-id', '10')).status, 'infrastructure_error');
  await assert.rejects(run('show', '--run', third, '--question-id', '999'));
});
