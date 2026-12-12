import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBatch, runBatch } from '../packages/semantic-eval/src/batch.ts';
import { scoreAnswer } from '../packages/semantic-eval/src/single.ts';
import { birdFixture, fixtureAnswer } from './support/bird-evaluation-fixture.mjs';

const { BatchReportReader, EvaluationReader } = await import('../packages/semantic-plugin/src/evaluation-host.ts');
const url = 'http://localhost/api/semantic-workbench.evaluation?';
const report = 'view=report&batchId=legacy-test';
const item = 'view=question&batchId=legacy-test&questionId=37';

test('A/B counts actual delivery across retries over all four assignments and pairs costs only on double successes', async t => {
  const { compareReports, projectReport } = await import('../packages/semantic-eval/src/report.ts');
  const { readBatch } = await import('../packages/semantic-eval/src/batch.ts');
  const f = await birdFixture(t);
  await createBatch(f);
  await runBatch(f.run, async input => fixtureAnswer(input), { limit: 1 });
  const { plan, items: [graded, pending] } = readBatch(f.run);
  const version = 'e'.repeat(64);
  const doc = (call_id, text) => ({
    name: 'read_database_description', call_id, status: 'completed', delivered: true,
    arguments: { database_id: 'db0', table: 'sample' },
    description: JSON.stringify({ version, status: text ? 'ok' : 'empty', next_cursor: null, truncated: false,
      records: [{ source: 'db0/database_description/sample.csv', record: 2, column: 'value', original_column_name: 'value',
        column_name: '', column_description: text, data_format: '', value_description: '' }] }),
  });
  function item(id, ex, calls) {
    const row = structuredClone(ex === null ? pending : graded);
    row.question.question_id = id;
    if (ex !== null) {
      row.result.ex = ex;
      row.answer.duration_ms = 30;
      row.answer.evidence = { model_requests: 1, material_version: version, tool_calls: calls,
        usage: { input_tokens: 6, output_tokens: 4, requests_with_usage: 1 } };
    }
    return row;
  }
  const query = { name: 'query_sqlite', call_id: 'q1' };
  const left = projectReport([item(1, 1, [query]), item(2, 0, [query]), item(3, 1, [query]), item(4, 0, [])], plan.snapshot);
  const first = item(1, 1, [doc('read', 'green'), doc('read', 'green'), doc('read2', 'green'), query, { ...query, call_id: 'q2' }]);
  first.answer.attempt = first.attempts[0].number = 2;
  first.attempts.unshift({ number: 1, start: { kind: 'answer' }, end: { stage: 'answer', status: 'model_error', duration_ms: 12,
    evidence: { material_version: version, model_requests: 1, usage: { input_tokens: 3, requests_with_usage: 0,
      requests_with_input: 1 }, tool_calls: [doc('read', '')] } } });
  const items = [first, item(2, 1, [doc('empty', '')]), item(3, 0, [query]), item(4, null)];
  const right = () => projectReport(items, plan.snapshot, true, version);
  const report = compareReports(left, right(), 'current');
  assert.deepEqual(report.right.descriptions, { assigned: 4, attempted: 3, incomplete: 1, called: 2, read: 1, unknown: 0 });
  assert.deepEqual(report.right.overall, { numerator: 2, denominator: 3 });
  assert.deepEqual(report.counts, { both: 1, leftOnly: 1, rightOnly: 1, neither: 0, unpaired: 1 });
  assert.deepEqual(report.pairedCost, { input: { left: 6, right: 9, count: 1 }, output: { left: null, right: null, count: 0 },
    durationMs: { left: 30, right: 42, count: 1 }, tools: { left: 1, right: 5, count: 1 } });
  delete items[2].answer.evidence.tool_calls;
  items[1].answer.evidence.tool_calls = [{ ...doc('not-seen', 'green'), delivered: false }];
  assert.equal(right().descriptions.unknown, 1);
  assert.equal(right().descriptions.read, 1);
  first.answer.evidence.material_version = 'a'.repeat(64);
  assert.equal(right().descriptions.read, 0);
  assert.equal(right().descriptions.unknown, 2);
});

test('A/A compares six planned rows by ID with independent coverage, costs, versions and unavailable pairs', async t => {
  const { compareReports, projectReport } = await import('../packages/semantic-eval/src/report.ts');
  const { readBatch } = await import('../packages/semantic-eval/src/batch.ts');
  const f = await birdFixture(t);
  await createBatch(f);
  await runBatch(f.run, async () => ({ status: 'model_error', code: 'TIMEOUT', evidence: {
    usage: { input_tokens: 4, output_tokens: 7 }, tool_calls: [{ call_id: 'same' }],
  } }), { limit: 1 });
  await runBatch(f.run, async input => {
    const answer = fixtureAnswer(input);
    answer.evidence.usage = { input_tokens: 6, output_tokens: 0, requests_with_usage: 1 };
    answer.evidence.tool_calls[0].call_id = 'same';
    return answer;
  }, { limit: 1 });
  const { plan, items: [graded, pending] } = readBatch(f.run);
  graded.attempts[0].end.duration_ms = 20;
  graded.answer.duration_ms = 30;
  graded.answer.evidence.tool_calls.push({ call_id: 'same' });
  function report(scores) {
    return projectReport(scores.map((ex, index) => {
      const item = structuredClone(ex === undefined ? pending : graded);
      item.question.question_id = [37, 1, 3, 6, 7, 0][index];
      if (item.result) {
        item.result.ex = ex;
        item.result.bird_ex = ex;
        if (index === 1) delete item.answer.evidence.usage;
        if (ex === null) { item.state = 'infrastructure_failure'; item.result.status = 'infrastructure_error'; }
      }
      return item;
    }), plan.snapshot);
  }
  const left = report([1, 1, 0, 0, 1, 1]);
  const right = report([1, 0, 1, 0, null, undefined]);
  right.rows.reverse();
  const comparison = compareReports(left, right, 'current');
  assert.deepEqual(comparison.rows.map(row => row.questionId), [37, 1, 3, 6, 7, 0]);
  assert.deepEqual(comparison.counts, { both: 1, leftOnly: 1, rightOnly: 1, neither: 1, unpaired: 2 });
  assert.deepEqual([comparison.paired, comparison.left.correct, comparison.right.correct, comparison.net], [4, 2, 2, 0]);
  assert.deepEqual(comparison.left.overall, { numerator: 4, denominator: 6 });
  assert.deepEqual(comparison.right.overall, { numerator: 2, denominator: 4 });
  assert.deepEqual(comparison.rows[0].left.cost, { input: 10, output: 7, tools: 3, durationMs: 50 });
  assert.equal(comparison.rows[1].left.cost.input, undefined);
  assert.deepEqual(comparison.left.cost.output, { total: 35, count: 5 });
  assert.deepEqual(comparison.right.cost.tools, { total: 15, count: 5 });
  right.rows.at(-1).scorerVersion = 'bird-dev-set-ex-v1';
  assert.equal(compareReports(left, right, 'current').paired, 3);
  for (const row of right.rows) row.scorerVersion = 'bird-dev-set-ex-v1';
  assert.equal(compareReports(left, right, 'current').net, null);
  assert.equal(compareReports(left, right, 'bird').paired, 4);
  left.rows[0].birdEx = null;
  assert.equal(compareReports(left, right, 'bird').paired, 3);
});

test('batch report readers share pending work and start fresh after failure and publication', async (t) => {
  const options = await birdFixture(t);
  await createBatch(options);
  const path = await realpath(options.run);
  const config = join(options.directory, 'register.json');
  const countFile = join(options.directory, 'report-reads');
  await writeFile(config, JSON.stringify({ version: 1, legacyBatches: [{ id: 'legacy-test', label: 'CLI', path }] }));
  const worker = new URL('data:text/javascript,' + encodeURIComponent(`
    import { appendFileSync } from 'node:fs';
    import { parentPort, workerData } from 'node:worker_threads';
    import { readBatchReport } from ${JSON.stringify(new URL('../packages/semantic-plugin/src/evaluation-host.ts', import.meta.url).href)};
    appendFileSync(${JSON.stringify(countFile)}, 'read\\n');
    parentPort.postMessage(readBatchReport(workerData));
  `));
  const reports = new BatchReportReader(worker);
  const reader = new EvaluationReader(config, undefined, reports);
  const replacement = new EvaluationReader(config, undefined, reports);
  const get = (signal) => reader.fetch(new Request(url + report, { signal }));
  const reads = async () => (await readFile(countFile, 'utf8')).trim().split('\n').length;
  const manifest = join(path, 'batch.json');
  const plan = await readFile(manifest);
  await writeFile(manifest, '{');
  const failed = await Promise.all([get(), get()]);
  assert.deepEqual(failed.map(({ status }) => status), [422, 422]);
  assert.equal(await reads(), 1);

  await writeFile(manifest, plan);
  const controller = new AbortController();
  const first = get(controller.signal);
  const second = replacement.fetch(new Request(url + report));
  controller.abort();
  const [left, right] = await Promise.all([first, second]);
  assert.equal(right.status, 200);
  const pending = await right.json();
  assert.deepEqual(await left.json(), pending);
  assert.equal(pending.summary.published, 0);
  assert.equal(await reads(), 2);

  await runBatch(path, fixtureAnswer, { limit: 1 });
  const fresh = await get();
  assert.equal(fresh.headers.get('cache-control'), 'no-store');
  assert.equal((await fresh.json()).summary.published, 1);
  assert.equal(await reads(), 3);
});

test('independent results require verifiable full coverage and support older plans', async (t) => {
  const options = await birdFixture(t);
  const partial = join(options.directory, 'partial');
  await createBatch(options);
  await createBatch({ ...options, run: partial, ids: [37] });
  await runBatch(options.run, fixtureAnswer);
  await runBatch(partial, fixtureAnswer);
  const config = join(options.directory, 'register.json');
  await writeFile(config, JSON.stringify({ version: 1, legacyBatches: [
    { id: 'legacy-test', label: 'Full', path: options.run },
    { id: 'legacy-partial', label: 'Partial', path: partial },
  ] }));
  const read = (reader, search) => reader.fetch(new Request(url + search));
  const catalog = 'view=results';
  const result = 'view=result&resultId=legacy-test';
  const reader = new EvaluationReader(config);
  assert.deepEqual((await (await read(reader, catalog)).json()).completed.map(({ resultId }) => resultId), ['legacy-test']);
  assert.deepEqual((await (await read(reader, result)).json()).summary.endToEnd, { numerator: 2, denominator: 2 });
  assert.equal((await read(reader, 'view=result&resultId=legacy-partial')).status, 404);

  const manifest = join(options.run, 'batch.json');
  const plan = JSON.parse(await readFile(manifest, 'utf8'));
  delete plan.dataset_total;
  await writeFile(manifest, JSON.stringify(plan));
  assert.equal((await (await read(reader, catalog)).json()).completed[0].unavailable, true);
  assert.equal((await read(reader, result)).status, 422);
  const withDataset = new EvaluationReader(config, {
    batches: () => [], executions: () => [], resultRounds: () => [],
    config: () => ({ datasets: new Map([['dev', { label: 'BIRD Dev', datasetFile: options.dataset }]]) }),
  });
  assert.deepEqual((await (await read(withDataset, catalog)).json()).completed, []);
  assert.equal((await read(withDataset, result)).status, 404);
  const oldPartial = await readFile(join(partial, 'batch.json'), 'utf8').then(JSON.parse);
  delete oldPartial.dataset_total;
  await writeFile(join(partial, 'batch.json'), JSON.stringify(oldPartial));
  const questions = JSON.parse(await readFile(options.dataset, 'utf8'));
  await writeFile(options.dataset, JSON.stringify(questions.slice(0, 1)));
  assert.deepEqual((await (await read(withDataset, catalog)).json()).completed, []);
  assert.equal((await read(withDataset, 'view=result&resultId=legacy-partial')).status, 404);
});

test('registration isolates missing, incompatible, moved and linked batches and never accepts request paths', async (t) => {
  const options = await birdFixture(t);
  await createBatch(options);
  const canonical = await realpath(options.run);
  const configDir = await mkdtemp(join(await realpath(tmpdir()), 'bird-registry-'));
  t.after(() => rm(configDir, { recursive: true, force: true }));
  const config = join(configDir, 'config.json');
  const registry = (legacyBatches) => writeFile(config, JSON.stringify({ version: 1, legacyBatches }));
  const entry = { id: 'legacy-test', label: 'CLI fixture', path: canonical };
  const get = (reader, search = 'view=batches') => reader.fetch(new Request(url + search));
  const availability = async (reader) => (await (await get(reader)).json()).batches.map(({ availability }) => availability);
  assert.equal((await (await get(new EvaluationReader())).json()).configured, false);
  await registry([]);
  assert.deepEqual(await availability(new EvaluationReader(config)), []);
  await registry([entry, { ...entry, id: 'legacy-duplicate', path: join(canonical, '.') }]);
  assert.equal((await get(new EvaluationReader(config))).status, 503);
  const moved = join(options.directory, 'moved');
  const broken = join(options.directory, 'broken');
  const unpublished = join(options.directory, 'unpublished');
  const missing = join(options.directory, 'missing');
  await cp(canonical, moved, { recursive: true });
  await mkdir(broken);
  await mkdir(unpublished);
  await writeFile(join(broken, 'batch.json'), '{"format_version":999}');
  const link = join(options.directory, 'linked');
  await symlink(canonical, link, process.platform === 'win32' ? 'junction' : 'dir');
  await registry([entry, ...[missing, unpublished, broken, moved, link].map((path, index) =>
    ({ id: 'legacy-item-' + index, label: 'Fixture ' + index, path }))]);
  const reader = new EvaluationReader(config);
  assert.deepEqual(await availability(reader), ['available', 'unavailable', 'unavailable', 'unavailable', 'unavailable', 'unavailable']);
  const listed = await (await get(reader)).json();
  assert.match(listed.batches[4].message, /位置/u);
  assert.equal((await get(reader, report)).status, 200);
  assert.equal((await get(reader, report + '&path=' + encodeURIComponent(canonical))).status, 400);
  assert.equal((await get(reader, report + '&view=batches')).status, 400);
  assert.equal((await get(reader, 'view=report&batchId=../legacy-test')).status, 400);
  assert.equal((await get(reader, 'view=report&batchId=legacy-unknown')).status, 404);
  assert.equal((await get(reader, item.replace('37', '01'))).status, 400);
  assert.equal((await get(reader, item.replace('37', '99'))).status, 404);
  const questions = join(canonical, 'questions');
  await rename(questions, join(canonical, 'original'));
  await symlink(join(canonical, 'original'), questions, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await get(reader, item)).status, 422);
  assert.equal((await get(reader, report)).status, 422);
  assert.equal((await get(reader, 'view=report&batchId=legacy-item-0')).status, 422);
  await writeFile(config, '{');
  assert.equal((await get(new EvaluationReader(config))).status, 503);
});

test('views follow atomic publishing and project only owner-facing fields, including old optional records', async (t) => {
  const options = await birdFixture(t);
  await createBatch(options);
  const config = join(options.directory, 'register.json');
  await writeFile(config, JSON.stringify({ version: 1, legacyBatches: [{ id: 'legacy-test', label: 'CLI', path: await realpath(options.run) }] }));
  const reader = new EvaluationReader(config);
  const get = async (query) => {
    const response = await reader.fetch(new Request(url + query));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  const planPath = join(options.run, 'batch.json');
  const before = await readFile(planPath);
  const { promise: staged, resolve: signal } = Promise.withResolvers();
  const { promise: released, resolve: release } = Promise.withResolvers();
  const run = runBatch(options.run, async (input) => fixtureAnswer(input, { sql: 'SELECT value /2 FROM sample' }), { limit: 1, score: async (...args) => {
    await scoreAnswer(...args);
    signal();
    await released;
  } });
  try {
    await Promise.race([staged, run]);
    const pending = await get(report);
    assert.deepEqual(pending.rows.map(({ state, ex, predictionSaved }) => [state, ex, predictionSaved]),
      [['awaiting_score', null, true], ['pending', null, false]]);
    assert.equal((await get(item)).attempts[0].status, undefined);
    assert.doesNotMatch(JSON.stringify(pending), /SELECT|SENTINEL|<script/u);
  } finally {
    release();
    await run;
  }
  assert.equal((await get(report)).summary.published, 1);
  const answerPath = join(options.run, 'questions', '37', 'answer.json');
  const answer = JSON.parse(await readFile(answerPath, 'utf8'));
  delete answer.evidence.usage;
  answer.text += ' Bearer SENTINEL-CREDENTIAL C:\\private\\SENTINEL-PATH /private/SENTINEL-PATH';
  await writeFile(answerPath, JSON.stringify(answer));
  await rename(join(options.run, 'snapshot'), join(options.directory, 'offline-snapshot'));
  const details = await get(item);
  assert.match(details.question.text, /<script>/u);
  assert.equal(details.question.referenceSql, 'SELECT value FROM sample');
  assert.equal(details.answer.usage.input, undefined);
  assert.equal(details.result.ex, 1);
  assert.equal(details.answer.sql, 'SELECT value /2 FROM sample');
  assert.equal(details.answer.sessionId, undefined);
  assert.doesNotMatch(JSON.stringify(details), /SENTINEL|authorization|privatePaths|model\.invalid|call_id|private evidence/iu);
  assert.deepEqual(await readFile(planPath), before);
  const scorePath = join(options.run, 'questions', '37', 'score', 'results.json');
  const score = JSON.parse(await readFile(scorePath, 'utf8'));
  score[0].selected_db_id = { path: 'C:\\private\\SENTINEL-PATH' };
  await writeFile(scorePath, JSON.stringify(score));
  assert.doesNotMatch(JSON.stringify(await get(report)), /SENTINEL/u);
  await writeFile(answerPath, 'null');
  assert.equal(reader.fetch(new Request(url + item)).status, 422);
  await writeFile(answerPath, JSON.stringify(answer));
  await writeFile(scorePath, 'null');
  const malformed = reader.fetch(new Request(url + item));
  assert.equal(malformed.status, 422);
  assert.doesNotMatch(await malformed.text(), /results\.json|SENTINEL/u);
});

test('question details link each archived DSH session without serving its events', async (t) => {
  const options = await birdFixture(t);
  await createBatch(options);
  const config = join(options.directory, 'register.json');
  await writeFile(config, JSON.stringify({ version: 1, legacyBatches: [{ id: 'legacy-test', label: 'CLI', path: await realpath(options.run) }] }));
  const reader = new EvaluationReader(config);
  const get = (query) => reader.fetch(new Request(url + query));
  const first = 'session-3232fac5-2cfc-4c14-83a9-ce3a3da1f50f';
  const second = 'session-caefc482-030b-41b3-a24b-432fdccae08a';

  await runBatch(options.run, async () => ({ status: 'model_error', code: 'TIMEOUT', evidence: {
    session_id: first, dsh_session_archived: true,
  } }), { limit: 1 });
  await runBatch(options.run, async (input) => {
    const answer = fixtureAnswer(input);
    Object.assign(answer.evidence, { session_id: second, dsh_session_archived: true });
    return answer;
  }, { limit: 1 });

  const details = await get(item).json();
  assert.equal(details.answer.sessionId, second);
  assert.equal(details.attempts[0].evidence.sessionId, first);
  assert.equal(details.result.ex, 1);
  assert.doesNotMatch(JSON.stringify(await (await get(report)).json()), /session-/u);
  assert.equal(get('view=history&batchId=legacy-test&questionId=37&attempt=2').status, 400);
});
