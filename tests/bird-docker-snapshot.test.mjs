import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { identifyAnswerContainer, localAnswerImage } from '../packages/semantic-eval/src/container.ts';
import { birdDatabases, fingerprintSnapshot, snapshotVersion } from '../packages/semantic-eval/src/snapshot.ts';
import { birdFixture } from './support/bird-evaluation-fixture.mjs';

test('Docker accepts one complete copy per BIRD snapshot version', {
  skip: process.env.BIRD_TEST_CONTAINER !== '1', timeout: 120_000,
}, async (t) => {
  const { prepareDockerSnapshot, dockerSnapshotMount, dockerSnapshotSubpath, dockerSnapshotVolumeName } =
    await import('../packages/semantic-eval/src/docker-snapshot.ts');
  const { dbRoot } = await birdFixture(t);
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
