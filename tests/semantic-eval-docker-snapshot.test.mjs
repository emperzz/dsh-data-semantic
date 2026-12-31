import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { runSnapshotCheck } from '../packages/semantic-eval/src/docker-snapshot.ts';
import { answerInContainer, identifyAnswerContainer, localAnswerImage, retireAnswerContainer, semanticAnswerImage } from '../packages/semantic-eval/src/container.ts';
import { captureAnswer } from '../packages/semantic-eval/src/single.ts';
import { inspectDescriptions } from '../packages/semantic-eval/src/descriptions.ts';
import { strategyPrompt } from '../packages/semantic-eval/src/model-gateway.ts';
import { candidateDatabases, fingerprintSnapshot, snapshotVersion } from '../packages/semantic-eval/src/snapshot.ts';
import { KnowledgeStore } from 'dsh-semantic-core';
import { temporaryMaterial } from '../packages/semantic-eval/src/material.ts';
import { inspectSemantic } from '../packages/semantic-eval/src/semantic.ts';
import { readDataset } from '../packages/semantic-eval/src/dataset.ts';
import { installKaggle } from './support/kaggle-fixture.mjs';
import { seedDocument } from './support/seed-document.mjs';
import { birdFixture } from './support/evaluation-fixture.mjs';

test('snapshot preflight retries only the timed-out command and reports the final failure', async (t) => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => {
    assert.equal(ms, 8000);
    return timeout(10);
  });
  for (const command of ['info', 'version']) {
    let calls = 0;
    const run = async signal => {
      if (++calls === 1) await delay(1000, undefined, { signal });
      return 'ready';
    };
    const { signal } = new AbortController();
    assert.equal(await runSnapshotCheck(command, signal, run), 'ready');
    assert.equal(calls, 2);
    await assert.rejects(runSnapshotCheck(command, signal, s => delay(1000, '', { signal: s })), e => {
      assert.equal(e.code, 'snapshot_' + command + '_timeout');
      assert.equal(e.detail.attempts, 2);
      assert.equal(e.detail.timed_out, true);
      assert.equal(e.detail.command, command);
      assert.ok(e.detail.elapsed_ms > 0);
      return true;
    });
    calls = 0;
    await assert.rejects(runSnapshotCheck(command, signal, async () => {
      calls++;
      throw Object.assign(new Error('private stderr'), { code: 17 });
    }), e => e.code === 'snapshot_' + command + '_failed' && e.detail.exit_code === 17 && !e.detail.timed_out);
    assert.equal(calls, 1);
  }
});

test('cancelling during the snapshot retry delay prevents the next check', async (t) => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', () => timeout(10));
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(runSnapshotCheck('info', controller.signal, async signal => {
    calls++;
    try { await delay(1000, undefined, { signal }); }
    finally { setImmediate(() => controller.abort()); }
  }), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('Docker accepts one complete copy per evaluation snapshot version', {
  skip: process.env.EVAL_TEST_CONTAINER !== '1', timeout: 120_000,
}, async (t) => {
  const { prepareDockerSnapshot, dockerSnapshotMount, dockerSnapshotSubpath, dockerSnapshotVolumeName } =
    await import('../packages/semantic-eval/src/docker-snapshot.ts');
  const { dbRoot, dataset, run, model, directory } = await birdFixture(t);
  const database = join(dbRoot, 'db0', 'db0.sqlite');
  function setValue(value) {
    const db = new DatabaseSync(database);
    db.prepare('UPDATE sample SET value = ?').run(value);
    db.close();
  }
  setValue(randomUUID());
  const grading = await candidateDatabases(dbRoot, ['db0']);
  const { manifest } = await fingerprintSnapshot(grading);
  const image = await localAnswerImage();
  const identity = await identifyAnswerContainer(image.id);
  const volumes = new Set();
  const docker = (...args) => promisify(execFile)('docker', [...identity.target.args, ...args], { timeout: 10_000 });
  t.after(async () => {
    for (const volume of volumes) await docker('volume', 'rm', volume).catch(error => {
      if (!error.stderr?.includes('no such volume')) throw error;
    });
  });
  function prepare(files) {
    volumes.add(dockerSnapshotVolumeName(snapshotVersion(files)));
    return prepareDockerSnapshot(dbRoot, files, identity, new AbortController().signal);
  }

  const api = process.env.DOCKER_API_VERSION;
  process.env.DOCKER_API_VERSION = '1.44';
  try {
    await assert.rejects(prepare(manifest), /API 1\.45/);
  } finally {
    if (api === undefined) delete process.env.DOCKER_API_VERSION;
    else process.env.DOCKER_API_VERSION = api;
  }

  const late = join(dbRoot, 'db9', 'db9.sqlite');
  const original = await readFile(late);
  const corrupted = Buffer.from(original);
  corrupted[corrupted.length - 1] ^= 1;
  await writeFile(late, corrupted);
  await assert.rejects(prepare(manifest));
  await writeFile(late, original);

  const [first, second] = await Promise.allSettled([prepare(manifest), prepare(manifest)]);
  assert.equal(first.status, 'fulfilled', first.reason?.message);
  assert.equal(second.status, 'fulfilled', second.reason?.message);
  assert.equal(first.value.name, second.value.name);
  assert.deepEqual([first.value.reused, second.value.reused].sort(), [false, true]);
  await t.test('transient preflight timeout reuses the volume and starts one DSH model request', async t => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    let checks = 0;
    t.mock.method(AbortSignal, 'timeout', ms => timeout(ms === 8000 && ++checks === 1 ? 1 : ms));
    t.after(() => retireAnswerContainer(identity));
    let requests = 0;
    async function* stream() {
      requests++;
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: 'done' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
    const captured = await captureAnswer('List the candidate databases.', grading, { dataset, source: dbRoot, score: run },
      input => answerInContainer(input, model, stream, identity, new AbortController().signal), manifest);
    assert.equal(checks, 3);
    assert.equal(requests, 1, JSON.stringify(captured));
    assert.equal(captured.evidence.snapshot_volume.reused, true);
    assert.equal(captured.text, 'done');
  });
  await docker('volume', 'rm', first.value.name);
  // A volume removed between preparation and answer create can be recreated empty by Docker.
  const placeholder = await docker('create', '--mount',
    `${dockerSnapshotMount(first.value, '/databases')},volume-subpath=${dockerSnapshotSubpath},readonly`,
    image.id);
  await docker('container', 'rm', placeholder.stdout.trim());
  assert.equal((await prepare(manifest)).reused, false);

  setValue(randomUUID());
  const updated = await fingerprintSnapshot(grading);
  const changed = await prepare(updated.manifest);
  assert.notEqual(changed.name, first.value.name);
  assert.equal(changed.reused, false);
  assert.equal((await prepare(manifest)).reused, true);
});

for (const strategy of ['A', 'C']) test(strategy + ' DSH can continue past 24 calls with native reminders, compaction and a verified submission', {
  skip: process.env.EVAL_TEST_CONTAINER !== '1', timeout: 120_000,
}, async t => {
  const { dbRoot, dataset, run, model, directory } = await birdFixture(t);
  const grading = await candidateDatabases(dbRoot, ['db0']);
  const { manifest } = await fingerprintSnapshot(grading);
  let material;
  if (strategy === 'C') {
    const { catalogRoot } = new KnowledgeStore(join(directory, 'knowledge'));
    seedDocument(catalogRoot, 'domain', { id: '01K00000000000000000000002', title: '单位', summary: '按样本统计',
      status: 'active', body: 'DOMAIN_DETAIL' });
    const staged = temporaryMaterial(directory, inspectSemantic({ catalogRoot }).material);
    t.after(staged.close);
    material = { semantic: { ...staged.checked(), domains: staged.material.domains } };
  }
  const identity = await identifyAnswerContainer((await localAnswerImage(material && semanticAnswerImage)).id);
  t.after(() => retireAnswerContainer(identity));
  const question = 'List sample values.';
  let steps = 0, summaries = 0, reminded = false, resumed = false, archive;
  let dbId;
  async function* stream({ messages, purpose }) {
    assert.equal(messages[1].content[0].text, question);
    if (strategy === 'C' && !purpose) assert.equal(messages.filter(m => m.source?.kind === 'runtime-context' &&
      m.content[0].text.includes('按样本统计')).length, 1);
    if (purpose === 'compaction') {
      summaries++;
      const text = 'The sample table is in db0.';
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text };
      yield { type: 'block-end', index: 0, block: { type: 'text', text } };
      yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 10 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    reminded ||= messages.some(m => m.source?.kind === 'repeat-tool-reminder');
    resumed ||= messages.some(m => m.source?.kind === 'compact-checkpoint');
    steps++;
    if (steps === 2) dbId = JSON.parse(messages.at(-1).content[0].text).databases.find(d => d.path.startsWith('db0/')).id;
    const name = steps < 24 ? 'list_sqlite_databases' : steps === 24 ? 'query_sqlite' : 'submit_answer';
    const data = JSON.stringify(steps < 24 ? {} : steps === 24 ? { database_id: dbId, sql: 'SELECT value FROM sample' } :
      { query_ref: JSON.parse(messages.at(-1).content[0].text).query_ref });
    const call = { name, id: 'test-' + steps };
    // Enough history for DSH to retain a recent tail and compact the older prefix.
    const index = steps === 10 || steps === 14 ? 1 : 0;
    if (index) {
      const text = 'sample data '.repeat(9000);
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text };
      yield { type: 'block-end', index: 0, block: { type: 'text', text } };
    }
    yield { type: 'block-start', index, blockType: 'tool-call' };
    yield { type: 'tool-call-delta', index, ...call, argumentsDelta: data };
    yield { type: 'block-end', index, block: { type: 'tool-call', ...call, arguments: data } };
    yield { type: 'usage', usage: { inputTokens: steps === 14 ? 98_000 : 200, outputTokens: 10 } };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }
  const captured = await captureAnswer(question, grading, { dataset, source: dbRoot, score: run },
    input => answerInContainer(input, { ...model, contextWindow: 100_000 }, stream, identity,
      new AbortController().signal, async s => { archive = s; }), manifest, strategyPrompt(strategy).version, material);
  assert.equal(captured.status, 'scored', JSON.stringify({ code: captured.code, steps, summaries, reminded, resumed }));
  assert.equal(captured.submission.sql, 'SELECT value FROM sample');
  assert.ok(reminded && resumed && summaries > 0, JSON.stringify({ steps, summaries, reminded, resumed }));
  assert.equal(captured.evidence.model_requests, 25 + summaries);
  assert.equal(captured.evidence.usage.requests_with_usage, 25 + summaries);
  assert.ok(archive.events.some(event => event.type === 'compaction/start'));
});

test('large DSH stream and archive survive the former cap, only the next buffered request is rejected', {
  skip: process.env.EVAL_TEST_CONTAINER !== '1', timeout: 120_000,
}, async t => {
  const { dbRoot, dataset, run, model } = await birdFixture(t);
  const grading = await candidateDatabases(dbRoot, ['db0']);
  const { manifest } = await fingerprintSnapshot(grading);
  const identity = await identifyAnswerContainer((await localAnswerImage()).id);
  t.after(() => retireAnswerContainer(identity));
  let archive;
  async function* stream() {
    const text = 'x'.repeat(17 * 1024 * 1024);
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text };
    yield { type: 'block-end', index: 0, block: { type: 'text', text } };
    const call = { name: 'list_sqlite_databases', id: 'list' };
    yield { type: 'block-start', index: 1, blockType: 'tool-call' };
    yield { type: 'tool-call-delta', index: 1, ...call, argumentsDelta: '{}' };
    yield { type: 'block-end', index: 1, block: { type: 'tool-call', ...call, arguments: '{}' } };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }
  const captured = await captureAnswer('Find the sample table.', grading, { dataset, source: dbRoot, score: run },
    input => answerInContainer(input, model, stream, identity, new AbortController().signal, async s => { archive = s; }), manifest);
  assert.equal(captured.code, 'model_request_too_large');
  assert.equal(captured.evidence.model_requests, 1);
  assert.equal(archive.events.find(e => e.type === 'assistant/message').data.message.content[0].text.length, 17 * 1024 * 1024);
  assert.match(archive.events.find(e => e.type === 'turn/end').data.reason.error.message, /model_request_too_large/);
});

test('KaggleDBQA runs isolated A/B/C sessions with eight candidates, no demonstrations and no target hint', {
  skip: process.env.EVAL_TEST_CONTAINER !== '1', timeout: 240_000,
}, async t => {
  const { directory, run, model } = await birdFixture(t);
  const { dbRoot, dataset } = await installKaggle(join(directory, 'kaggledbqa'));
  const { prompts } = readDataset(dataset);
  const question = prompts[24].question;
  const grading = await candidateDatabases(dbRoot, [], 'kaggledbqa');
  const { manifest } = await fingerprintSnapshot(grading);
  const source = { catalogRoot: join(directory, 'knowledge') };
  new KnowledgeStore(source.catalogRoot);
  seedDocument(source.catalogRoot, 'field', { id: '01K00000000000000000000001', name: 'sample_value', semantic_type: 'identifier' });
  const card = { id: '01K00000000000000000000002', title: '统计单位', summary: '按 {{样本}} 统计',
    status: 'active', body: 'DOMAIN_DETAIL\n## 依据\ndev.json PRIVATE_SOURCE' };
  seedDocument(source.catalogRoot, 'domain', card);
  const other = { ...card, id: '01K00000000000000000000001', title: '日期', summary: '按自然日' };
  seedDocument(source.catalogRoot, 'domain', other);
  const c = temporaryMaterial(directory, inspectSemantic(source).material);
  t.after(c.close);
  const semantic = { ...c.checked(), domains: c.material.domains };
  const b = temporaryMaterial(directory, (await inspectDescriptions(dbRoot, manifest, 'kaggledbqa')).material);
  t.after(b.close);
  const descriptions = b.checked();
  const sessions = new Set();
  for (const strategy of ['A', 'B', 'C']) {
    const image = await localAnswerImage(strategy === 'C' ? semanticAnswerImage : undefined);
    const identity = await identifyAnswerContainer(image.id);
    const observations = [];
    async function* stream({ messages, tools, sessionId }) {
      const step = observations.length;
      observations.push({ messages, names: tools.map(tool => tool.name) });
      sessions.add(sessionId);
      const latest = () => JSON.parse(messages.at(-1).content[0].text);
      const queryStep = { A: 1, B: 3, C: 5 }[strategy];
      let name, args;
      if (step === 0) { name = 'list_sqlite_databases'; args = {}; }
      else {
        const list = messages.find(message => message.role === 'tool');
        const db = JSON.parse(list.content[0].text).databases.find(d => d.path.startsWith('TheHistoryofBaseball/'));
        if (step === 1 && strategy === 'B') {
          name = 'read'; args = { file_path: '/runtime/package.json' };
        } else if (step === 2 && strategy === 'B') {
          assert.doesNotMatch(messages.at(-1).content[0].text, /"dependencies"/);
          name = 'read'; args = { file_path: '/state/work/documents/index.md' };
        } else if (step === 1 && strategy === 'C') {
          name = 'search_knowledge'; args = { kind: 'field', query: 'sample_value' };
        } else if (step === 2 && strategy === 'C') {
          name = 'list_knowledge'; args = { kind: 'domain', limit: 1 };
        } else if (step === 3 && strategy === 'C') {
          const page = latest();
          assert.equal(page.items[0].id, other.id);
          assert.ok(page.truncated && page.next_cursor);
          name = 'list_knowledge'; args = { kind: 'domain', limit: 1, cursor: page.next_cursor };
        } else if (step === 4 && strategy === 'C') {
          const page = latest();
          assert.equal(page.truncated, false);
          assert.equal(page.items[0].id, card.id);
          assert.doesNotMatch(JSON.stringify(messages), /DOMAIN_DETAIL/u);
          name = 'get_knowledge'; args = { kind: 'domain', id: page.items[0].id };
        } else if (step === queryStep) {
          name = 'query_sqlite'; args = { database_id: db.id, sql: 'SELECT value FROM sample' };
        } else {
          name = 'submit_answer'; args = { query_ref: latest().query_ref };
        }
      }
      const call = { id: 'test-' + step, name };
      const data = JSON.stringify(args);
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, ...call, argumentsDelta: data };
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', ...call, arguments: data } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }
    try {
      const captured = await captureAnswer(question, grading, { dataset, source: dbRoot, score: run },
        input => answerInContainer(input, model, stream, identity, new AbortController().signal),
        manifest, strategyPrompt(strategy).version, strategy === 'B' ? descriptions : strategy === 'C' ? { semantic } : undefined,
        strategy === 'B' ? '' : undefined, true);
      assert.equal(captured.status, 'scored', JSON.stringify(captured));
      assert.equal(captured.evidence.question_only_verified, true);
      const [first, listed, consulted] = observations;
      assert.equal(first.messages[1].content[0].text, question);
      assert.equal(first.messages.length, strategy === 'C' ? 3 : 2);
      assert.doesNotMatch(JSON.stringify(first), /DOMAIN_DETAIL|PRIVATE_SOURCE/u);
      for (const { messages } of observations) {
        const contexts = messages.filter(message => message.source?.kind === 'runtime-context');
        assert.equal(contexts.length, Number(strategy === 'C'));
        if (strategy === 'C') {
          for (const term of [card.id, card.title, card.summary]) assert.ok(contexts[0].content[0].text.includes(term));
        } else assert.ok(!JSON.stringify(messages).includes(card.id));
      }
      assert.doesNotMatch(JSON.stringify(first), /TheHistoryofBaseball|fewshot|SELECT value|question_id|examples\//u);
      assert.equal(first.names.includes('read'), strategy === 'B');
      assert.equal(first.names.includes('get_knowledge'), strategy === 'C');
      assert.equal(first.names.includes('list_knowledge'), strategy === 'C');
      assert.equal(JSON.parse(listed.messages.at(-1).content[0].text).databases.length, 8);
      if (strategy === 'B') assert.match(observations[3].messages.at(-1).content[0].text, /Overview TheHistoryofBaseball/u);
      if (strategy === 'C') {
        assert.match(consulted.messages.at(-1).content[0].text, /sample_value/u);
        assert.match(observations[5].messages.at(-1).content[0].text, /DOMAIN_DETAIL/u);
        assert.doesNotMatch(JSON.stringify(observations), /PRIVATE_SOURCE/u);
      }
    } finally { await retireAnswerContainer(identity); }
  }
  assert.equal(sessions.size, 3);
});
