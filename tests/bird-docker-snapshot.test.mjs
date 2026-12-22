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
import { answerInContainer, identifyAnswerContainer, localAnswerImage, retireAnswerContainer } from '../packages/semantic-eval/src/container.ts';
import { captureAnswer } from '../packages/semantic-eval/src/single.ts';
import { DshModelBindingError } from '../packages/semantic-eval/src/dsh-model.ts';
import { inspectDescriptions, publishDescriptions } from '../packages/semantic-eval/src/descriptions.ts';
import { strategyPrompt } from '../packages/semantic-eval/src/model-gateway.ts';
import { birdDatabases, fingerprintSnapshot, snapshotVersion } from '../packages/semantic-eval/src/snapshot.ts';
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
  const grading = await birdDatabases(dbRoot, ['db0']);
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
