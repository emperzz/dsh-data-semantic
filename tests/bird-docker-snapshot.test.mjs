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
import { DshModelBindingError } from '../packages/semantic-eval/src/dsh-model.ts';
import { inspectDescriptions, publishDescriptions } from '../packages/semantic-eval/src/descriptions.ts';
import { strategyPrompt } from '../packages/semantic-eval/src/model-gateway.ts';
import { candidateDatabases, fingerprintSnapshot, snapshotVersion } from '../packages/semantic-eval/src/snapshot.ts';
import { KnowledgeStore } from 'dsh-semantic-core';
import { inspectSemantic, publishSemantic } from '../packages/semantic-eval/src/semantic.ts';
import { readDataset } from '../packages/semantic-eval/src/dataset.ts';
import { installKaggle } from './support/kaggle-fixture.mjs';
import { seedDocument } from './support/seed-document.mjs';
import { birdFixture } from './support/bird-evaluation-fixture.mjs';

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

test('Docker accepts one complete copy per BIRD snapshot version', {
  skip: process.env.BIRD_TEST_CONTAINER !== '1', timeout: 120_000,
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
  await t.test('a successful document lookup stays undelivered if the next DSH route fails before sending', async t => {
    const source = join(dbRoot, 'db0', 'database_description');
    await mkdir(source);
    await writeFile(join(source, 'sample.csv'),
      'original_column_name,column_name,column_description,data_format,value_description\nvalue,,color,,');
    const { preview, material } = await inspectDescriptions(dbRoot, manifest);
    const binding = await publishDescriptions(directory, dbRoot, manifest, preview.version);
    const args = JSON.stringify({ database_id: material.databases[0].id, table: 'sample' });
    async function* stream({ messages }) {
      if (messages.some(m => m.role === 'tool')) throw new DshModelBindingError('model_unavailable');
      const call = { id: 'read-1', name: 'read_database_description' };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, ...call, argumentsDelta: args };
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', ...call, arguments: args } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }
    const target = await identifyAnswerContainer(image.id);
    t.after(() => retireAnswerContainer(target));
    const result = await captureAnswer('Read the sample description.', grading, { dataset, source: dbRoot, score: run },
      input => answerInContainer(input, model, stream, target, new AbortController().signal), manifest, strategyPrompt('B').version, binding, '');
    assert.equal(result.code, 'model_unavailable');
    const [call] = result.evidence.tool_calls;
    assert.equal(JSON.parse(call.description).status, 'ok');
    assert.equal(call.delivered, false);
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

test('KaggleDBQA runs isolated A/B/C sessions with eight candidates, no demonstrations and no target hint', {
  skip: process.env.BIRD_TEST_CONTAINER !== '1', timeout: 240_000,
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
  const c = inspectSemantic(source, manifest);
  const semantic = publishSemantic(directory, source, manifest, c.preview.version);
  const b = await inspectDescriptions(dbRoot, manifest, 'kaggledbqa');
  const descriptions = await publishDescriptions(directory, dbRoot, manifest, b.preview.version, 'kaggledbqa');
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
      const extra = strategy !== 'A';
      const queryStep = extra ? 2 : 1;
      let name, args;
      if (step === 0) { name = 'list_sqlite_databases'; args = {}; }
      else {
        const db = JSON.parse(messages[3].content[0].text).databases.find(d => d.path.startsWith('TheHistoryofBaseball/'));
        if (step === 1 && strategy === 'B') {
          name = 'read_database_description'; args = { database_id: db.id, table: 'sample' };
        } else if (step === 1 && strategy === 'C') {
          name = 'search_knowledge'; args = { kind: 'field', query: 'sample_value' };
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
      assert.doesNotMatch(JSON.stringify(first), /TheHistoryofBaseball|fewshot|SELECT value|question_id|examples\//u);
      assert.equal(first.names.includes('read_database_description'), strategy === 'B');
      assert.equal(first.names.includes('get_knowledge'), strategy === 'C');
      assert.equal(JSON.parse(listed.messages.at(-1).content[0].text).databases.length, 8);
      if (strategy === 'B') assert.match(consulted.messages.at(-1).content[0].text, /Overview TheHistoryofBaseball/u);
      if (strategy === 'C') assert.match(consulted.messages.at(-1).content[0].text, /sample_value/u);
    } finally { await retireAnswerContainer(identity); }
  }
  assert.equal(sessions.size, 3);
});
