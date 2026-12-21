import assert from 'node:assert/strict';
import { readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { EvaluationJobs } from '../packages/semantic-plugin/src/evaluation-jobs.ts';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { runBatch } from '../packages/semantic-eval/src/batch.ts';
import { scoreAnswer } from '../packages/semantic-eval/src/single.ts';
import { birdFixture, createTestExecution, fixtureAnswer, reportFixture } from './support/bird-evaluation-fixture.mjs';
import { accessLabel } from '../packages/semantic-fullpage/src/evaluation-groups.ts';

const { BatchReportReader, EvaluationReader } = await import('../packages/semantic-plugin/src/evaluation-host.ts');
const url = 'http://localhost/api/semantic-workbench.evaluation?';
async function registered(t) {
  let jobs;
  t.after(() => jobs?.close());
  const options = await birdFixture(t);
  const home = options.directory;
  options.sharedRunRoot = options.directory = join(home, 'semantic-eval');
  const config = join(home, 'register.json');
  const { batchId, executionId, run } = await reportFixture(options, config);
  jobs = new EvaluationJobs(config, home);
  await jobs.ready;
  const reader = new EvaluationReader(config, jobs);
  const scope = 'batchId=' + batchId + '&executionId=' + executionId;
  return { options: { ...options, run }, config, jobs, reader, batchId, report: 'view=report&' + scope,
    item: 'view=question&' + scope + '&questionId=37' };
}

test('A/B counts actual delivery across retries over all four assignments and pairs costs only on double successes', async t => {
  const { compareReports, projectReport } = await import('../packages/semantic-eval/src/report.ts');
  const { readBatch } = await import('../packages/semantic-eval/src/batch.ts');
  const f = await birdFixture(t);
  f.run = join(f.directory, 'batches', 'exec');
  await createTestExecution(f);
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
  const right = () => projectReport(items, plan.snapshot, version);
  const report = compareReports(left, right(), 'current');
  assert.deepEqual(right().rows.map(accessLabel), ['已查阅说明', '调用无有效说明', '未调用说明工具', '尚未运行']);
  assert.deepEqual(report.right.descriptions, { assigned: 4, attempted: 3, incomplete: 1, called: 2, read: 1, unknown: 0 });
  assert.deepEqual(report.right.overall, { numerator: 2, denominator: 3 });
  assert.deepEqual(report.counts, { both: 1, leftOnly: 1, rightOnly: 1, neither: 0, unpaired: 1 });
  assert.deepEqual(report.pairedCost, { input: { left: 6, right: 9, count: 1 }, output: { left: null, right: null, count: 0 },
    durationMs: { left: 30, right: 42, count: 1 }, tools: { left: 1, right: 5, count: 1 } });
  delete items[2].answer.evidence.tool_calls;
  items[1].answer.evidence.tool_calls = [{ ...doc('not-seen', 'green'), delivered: false }];
  assert.deepEqual(right().rows.map(accessLabel), ['已查阅说明', '有效说明未确认送达', '查阅未知', '尚未运行']);
  assert.doesNotMatch(JSON.stringify(right()), /green|sample\.csv|tool_calls|column_description/);
  assert.equal(right().descriptions.unknown, 1);
  assert.equal(right().descriptions.read, 1);
  first.answer.evidence.material_version = 'a'.repeat(64);
  assert.equal(right().descriptions.read, 0);
  assert.equal(right().descriptions.unknown, 2);
  assert.equal(accessLabel(right().rows[0]), '查阅未知');
  items[1].answer.evidence.tool_calls[0].delivered = 'true';
  assert.equal(accessLabel(right().rows[1]), '查阅未知');
  assert.equal(right().descriptions.read, 0);
  first.answer.evidence.material_version = version;
  delete first.attempts[0].end.evidence;
  assert.equal(accessLabel(right().rows[0]), '已查阅说明');
  assert.equal(right().descriptions.read, 1);
  for (const damage of ['missing-retry', 'missing-answer', 'score-instead-of-answer']) {
    const broken = structuredClone(first);
    broken.attempts[0].end.evidence = { material_version: version, model_requests: 1, tool_calls: [],
      usage: { requests_with_usage: 1, input_tokens: 5 } };
    if (damage === 'score-instead-of-answer') broken.attempts[1].start.kind = 'score';
    else broken.attempts.splice(damage === 'missing-retry' ? 0 : 1, 1);
    const [row] = projectReport([broken], plan.snapshot, version).rows;
    assert.equal(row.cost.input, undefined, damage);
    assert.equal(row.descriptionAccess.unknown, true, damage);
    assert.equal(accessLabel(row), '已查阅说明', damage);
    broken.answer.evidence.tool_calls = [];
    assert.equal(accessLabel(projectReport([broken], plan.snapshot, version).rows[0]), '查阅未知');
  }
});

test('A/B compares six planned rows by ID with independent coverage, costs, versions and unavailable pairs', async t => {
  const { compareReports, projectReport } = await import('../packages/semantic-eval/src/report.ts');
  const { readBatch } = await import('../packages/semantic-eval/src/batch.ts');
  const f = await birdFixture(t);
  f.run = join(f.directory, 'batches', 'exec');
  await createTestExecution(f);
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
  function report(scores, adjust = () => {}) {
    return projectReport(scores.map((ex, index) => {
      const item = structuredClone(ex === undefined ? pending : graded);
      item.question.question_id = [37, 1, 3, 6, 7, 0][index];
      if (item.result) {
        item.result.ex = ex;
        item.result.bird_ex = ex;
        if (index === 1) delete item.answer.evidence.usage;
        if (ex === null) { item.state = 'infrastructure_failure'; item.result.status = 'infrastructure_error'; }
        adjust(item.result, index);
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
  assert.deepEqual(comparison.left.cost.output, { total: 35, count: 5, average: 7 });
  assert.deepEqual(comparison.right.cost.tools, { total: 15, count: 5, average: 3 });
  const projected = report([1, 1, 0, 0, 1, 1], (result, index) => {
    if (!index) result.bird_ex = 0;
  });
  assert.equal(compareReports(projected, right, 'current').rows[0].outcome, 'both');
  assert.equal(compareReports(projected, right, 'bird').rows[0].outcome, 'rightOnly');
  const unknown = report([1, 0, 1, 0, null, undefined], result => { result.scorer_version = 'unverified'; });
  assert.equal(unknown.rows[0].scorerVersion, undefined);
  assert.equal(unknown.rows[0].birdEx, null);
  for (const basis of ['current', 'bird']) {
    const compared = compareReports(projected, unknown, basis);
    assert.equal(compared.net, null);
    assert.equal(compared.rows[0].reason, '评分版本未知');
    assert.deepEqual(compared.right.overall, { numerator: 0, denominator: 0 });
  }
  for (const broken of [null, undefined, 2]) {
    const missing = report([1, 0, 1, 0, null, undefined], (result, index) => {
      if (!index) result.bird_ex = broken;
    });
    assert.equal(missing.rows[0].birdEx, null);
    assert.equal(compareReports(projected, missing, 'bird').paired, 3);
    assert.equal(compareReports(projected, missing, 'bird').rows[0].reason, '缺少原版 EX');
    assert.equal(compareReports(projected, missing, 'current').paired, 4);
  }
});

test('batch list reads activity and admissions together and retries unavailable control storage', async t => {
  const { options, jobs, config, item } = await registered(t);
  const executionId = new URL(url + item).searchParams.get('executionId');
  const reports = new BatchReportReader();
  const read = reports.read.bind(reports);
  const reader = new EvaluationReader(config, jobs, reports);
  const list = () => reader.fetch(new Request(url + 'view=batches'));
  // The host has obtained the parent rows, but the report worker has not read the job counts yet.
  reports.read = input => {
    const db = new DatabaseSync(join(options.directory, 'control.sqlite'));
    try {
      db.prepare("INSERT INTO jobs(id, batch_id, action, state, input) VALUES (?, ?, 'start', 'running', '{}')")
        .run(crypto.randomUUID(), executionId);
      db.prepare("UPDATE batches SET state = 'running' WHERE id = ?").run(executionId);
    } finally { db.close(); }
    return read(input);
  };
  const { batches: [active] } = await (await list()).json();
  assert.equal(active.executionJobs, 1);
  assert.equal(active.hasActiveExecution, true);

  reports.read = input => read({ ...input, list: input.list.map(entry =>
    ({ ...entry, path: join(options.directory, 'offline', 'batches', entry.id) })) });
  const failure = await list();
  assert.equal(failure.status, 503);
  assert.equal((await failure.json()).code, 'report_unavailable');
  reports.read = read;
  assert.equal((await list()).status, 200);
});

test('a temporary worker rejection returns a safe 503 and does not hide a later data failure', async t => {
  const { options, jobs, config, report, batchId, item } = await registered(t);
  const reports = new BatchReportReader();
  const read = reports.read.bind(reports);
  const reader = new EvaluationReader(config, jobs, reports);
  const get = query => reader.fetch(new Request(url + query));
  for (const query of ['view=overview&batchId=' + batchId, 'view=round-overview&resultId=' + batchId, 'view=results', report, item]) {
    assert.equal((await get(query)).status, 200);
    reports.read = async () => { throw new Error('SENTINEL-PRIVATE-WORKER-ERROR ' + options.run); };
    const failed = await get(query);
    assert.equal(failed.status, 503);
    assert.equal(failed.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(await failed.text(), /SENTINEL|bird-web-/);
    reports.read = read;
    assert.equal((await get(query)).status, 200);
  }
  await writeFile(join(options.run, 'batch.json'), '{}');
  assert.equal((await get(report)).status, 422);
  assert.equal((await (await get('view=overview&batchId=' + batchId)).json()).entries[0].batch.availability, 'unavailable');
});

test('batch report readers share pending work and start fresh after failure and publication', async (t) => {
  const { options, jobs, config, report, batchId } = await registered(t);
  const path = options.run;
  const countFile = join(options.directory, 'report-reads');
  const worker = new URL('data:text/javascript,' + encodeURIComponent(`
    import { appendFileSync } from 'node:fs';
    import { parentPort, workerData } from 'node:worker_threads';
    import { readBatchReport } from ${JSON.stringify(new URL('../packages/semantic-plugin/src/evaluation-host.ts', import.meta.url).href)};
    appendFileSync(${JSON.stringify(countFile)}, 'read\\n');
    parentPort.postMessage(readBatchReport(workerData));
  `));
  const reports = new BatchReportReader(worker);
  const reader = new EvaluationReader(config, jobs, reports);
  const replacement = new EvaluationReader(config, jobs, reports);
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

  const overview = () => reader.fetch(new Request(url + 'view=overview&batchId=' + batchId));
  const [a, b] = await Promise.all([overview(), overview()]);
  assert.equal(a.status, 200);
  assert.deepEqual(await a.json(), await b.json());
  assert.equal(await reads(), 4);
  await runBatch(path, fixtureAnswer);
  const current = await (await overview()).json();
  assert.equal(current.entries[0].report.summary.graded, 2);
  assert.doesNotMatch(JSON.stringify(current), /SENTINEL|private evidence|SELECT value FROM sample|\.sqlite|source_digest/u);
  assert.equal(await reads(), 5);

  const round = () => reader.fetch(new Request(url + 'view=round-overview&resultId=' + batchId));
  const [one, two] = await Promise.all([round(), round()]);
  const whole = await one.json();
  assert.deepEqual(await two.json(), whole);
  assert.deepEqual(whole.batches[0].entries[0].report, current.entries[0].report);
  assert.doesNotMatch(JSON.stringify(whole), /SENTINEL|private evidence|SELECT value FROM sample|\.sqlite|source_digest|referenceSql/u);
  assert.equal(await reads(), 6);
  assert.equal((await round()).status, 200);
  assert.equal(await reads(), 7);
});

test('refresh observes new records while one earlier read is held, with sharing inside each observation', async t => {
  const { options, jobs, config, item, batchId } = await registered(t);
  await runBatch(options.run, fixtureAnswer);
  const worker = new URL('data:text/javascript,' + encodeURIComponent(`
    import { parentPort, workerData } from 'node:worker_threads';
    import { readBatchReport } from ${JSON.stringify(new URL('../packages/semantic-plugin/src/evaluation-host.ts', import.meta.url).href)};
    const gate = new Int32Array(workerData.gate);
    const result = readBatchReport(workerData);
    if (Atomics.add(gate, 0, 1) === 0) {
      Atomics.notify(gate, 0);
      if (Atomics.wait(gate, 1, 0, 15000) === 'timed-out') throw Error('Unreleased old observation');
    }
    parentPort.postMessage(result);
  `));
  const gate = new Int32Array(new SharedArrayBuffer(8));
  const reports = new BatchReportReader(worker);
  const read = reports.read.bind(reports);
  const pending = Promise.withResolvers();
  let calls = 0;
  reports.read = (input, ...args) => {
    const promise = read({ ...input, gate: gate.buffer }, ...args);
    if (++calls === 4) pending.resolve();
    return promise;
  };
  const reader = new EvaluationReader(config, jobs, reports);
  const round = (id) => reader.fetch(new Request(url + 'view=round-overview&resultId=' + batchId,
    { headers: { 'X-BIRD-Observation': id } })).then(reply => reply.json());
  const before = crypto.randomUUID(), after = crypto.randomUUID();
  const first = round(before), duplicate = round(before);
  try {
    assert.notEqual(await Atomics.waitAsync(gate, 0, 0, 10000).value, 'timed-out');
    const score = join(options.run, 'questions', '37', 'score', 'results.json');
    const saved = await readFile(score);
    await writeFile(score, '{');
    const fresh = Promise.all([round(after), round(after)]);
    // Ensure both requests have reached the reader before releasing the old response.
    await pending.promise;
    Atomics.store(gate, 1, 1);
    Atomics.notify(gate, 1);
    const [next, same] = await fresh;
    assert.deepEqual(await first, await duplicate);
    assert.equal((await first).batches[0].entries[0].batch.availability, 'available');
    assert.deepEqual(next, same);
    assert.equal(next.batches[0].entries[0].batch.availability, 'unavailable');
    assert.equal(Atomics.load(gate, 0), 2);
    await writeFile(score, saved);
    const get = () => reader.fetch(new Request(url + item));
    const [a, b] = await Promise.all([get(), get()]);
    const answer = await a.json();
    assert.deepEqual(answer, await b.json());
    assert.equal(answer.question.questionId, 37);
    assert.equal(answer.rows, undefined);
    assert.equal(Atomics.load(gate, 0), 3, 'one shared detail worker');
  } finally {
    Atomics.store(gate, 1, 1);
    Atomics.notify(gate, 1);
    await Promise.allSettled([first, duplicate]);
  }
});

test('a late catalog cannot refill withdrawn completion times and a failed report revokes warm entries', async t => {
  const { options, jobs, config, item, report } = await registered(t);
  await runBatch(options.run, fixtureAnswer);
  const db = new DatabaseSync(join(options.directory, 'control.sqlite'));
  try { db.prepare("UPDATE batches SET state = 'completed' WHERE id = ?").run(new URL(url + item).searchParams.get('executionId')); }
  finally { db.close(); }
  const reports = new BatchReportReader();
  const read = reports.read.bind(reports);
  const held = Promise.withResolvers(), release = Promise.withResolvers();
  let first = true;
  reports.read = async (input, ...args) => {
    const result = await read(input, ...args);
    if ('catalog' in input && first) {
      first = false;
      held.resolve(result);
      await release.promise;
    }
    return result;
  };
  const reader = new EvaluationReader(config, jobs, reports);
  const get = query => reader.fetch(new Request(url + query));
  const catalog = async () => {
    const reply = await get('view=results');
    assert.equal(reply.status, 200);
    return (await reply.json()).rounds[0];
  };
  const old = get('view=results');
  const score = join(options.run, 'questions', '37', 'score', 'results.json');
  const good = await readFile(score);
  try {
    assert.ok(JSON.parse((await held.promise).body).rounds[0].completedAt);
    await writeFile(score, '{');
    assert.equal((await get(item.replace('questionId=37', 'questionId=1'))).status, 422);
    assert.equal((await catalog()).unavailable, true);
  } finally { release.resolve(); }
  await old;
  assert.equal((await catalog()).unavailable, true, 'stale catalog did not re-enable completion');
  await writeFile(score, good);
  assert.ok((await catalog()).completedAt);
  await writeFile(score, '{');
  assert.equal((await get(report)).status, 422);
  assert.equal((await catalog()).unavailable, true, 'report 422 withdrew the warmed completion');
  await writeFile(score, good);
  assert.ok((await catalog()).completedAt);
});

test('managed queries reject unbound identifiers, paths, duplicate parameters and links', async t => {
  const { reader, options, report, item, batchId } = await registered(t);
  const get = (q) => reader.fetch(new Request(url + q));
  assert.equal((await get(report)).status, 200);
  for (const query of [report + '&view=batches', 'view=overview&batchId=../' + batchId,
    'view=round-overview&resultId=../' + batchId, 'view=round-overview&resultId=' + batchId + '&resultId=' + batchId,
    'view=round-overview&resultId=' + batchId + '&path=' + encodeURIComponent(options.run),
    'view=overview&batchId=' + batchId + '&path=' + encodeURIComponent(options.run),
    'view=report&batchId=' + batchId, item.replace('questionId=37', 'questionId=01')]) {
    assert.equal((await get(query)).status, 400);
  }
  assert.equal((await get(item.replace('questionId=37', 'questionId=99'))).status, 404);
  const held = options.run + '.held';
  await rename(options.run, held);
  await symlink(held, options.run, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await get(report)).status, 422);
  assert.equal((await get(item)).status, 422);
});

test('views follow atomic publishing and project only owner-facing fields, including missing usage', async (t) => {
  const { options, reader, report, item } = await registered(t);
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
    const round = await get('view=round-overview&resultId=' + pending.batch.batchId);
    assert.deepEqual(round.batches[0].entries[0].report.rows, pending.rows);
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
  await rename(join(options.directory, 'snapshots'), join(options.directory, 'offline-snapshot'));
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
  assert.equal((await reader.fetch(new Request(url + item))).status, 422);
  await writeFile(answerPath, JSON.stringify(answer));
  await writeFile(scorePath, 'null');
  const malformed = await reader.fetch(new Request(url + item));
  assert.equal(malformed.status, 422);
  assert.doesNotMatch(await malformed.text(), /results\.json|SENTINEL/u);
});

test('question details link each archived DSH session without serving its events', async (t) => {
  const { options, reader, report, item } = await registered(t);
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

  const details = await (await get(item)).json();
  assert.equal(details.answer.sessionId, second);
  assert.equal(details.attempts[0].evidence.sessionId, first);
  assert.equal(details.result.ex, 1);
  assert.doesNotMatch(JSON.stringify(await (await get(report)).json()), /session-/u);
  assert.equal(get(item + '&attempt=2').status, 400);
});
