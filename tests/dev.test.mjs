import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { hostFixture } from './support/dev-host.mjs';

test('the launcher resolves the pinned CLI and composes the workspace bundle in an isolated profile', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'semantic-dev-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const unrelatedHome = join(root, 'cordis.patch.yml');
  writeFileSync(unrelatedHome, '[] # outside the project profile\n');
  const home = join(root, 'project home');
  const catalogRoot = join(root, 'catalog');
  const env = { ...process.env, DSH_HOME: root, SEMANTIC_DSH_HOME: home, SEMANTIC_CATALOG_ROOT: catalogRoot };

  const version = spawnSync(process.execPath, ['scripts/dev.mjs', '--version'], { encoding: 'utf8', env });
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), '0.2.2-rc.5');

  const dump = spawnSync(process.execPath, ['scripts/dev.mjs', '--dump-config'], { encoding: 'utf8', env });
  assert.equal(dump.status, 0, dump.stderr);
  const rows = [...dump.stdout.matchAll(/^- id: semantic-workbench\r?\n {2}name: (\S+)\r?$/gmu)];
  assert.deepEqual(rows.map((entry) => entry[1]), ['dsh-semantic-plugin']);
  const config = dump.stdout.split(/^- id: semantic-workbench\r?$/mu)[1].split(/^- id: /mu)[0];
  assert.match(config, /catalogRoot: !!js process\.env\.SEMANTIC_CATALOG_ROOT/u);
  const profile = JSON.parse(readFileSync(join(home, 'profiles', 'semantic-workbench', 'package.json'), 'utf8'));
  assert.equal(profile.dsh.profile.bundles.at(-1), 'dsh-semantic-plugin');
  assert.equal(readFileSync(unrelatedHome, 'utf8'), '[] # outside the project profile\n');
});

test('an occupied port is reported and a stopped instance can restart on the same port', { timeout: 150_000 }, async (t) => {
  const fixture = await hostFixture(t);
  const blocker = createServer((_request, response) => response.end('original listener'));
  const stopBlocker = async () => {
    if (blocker.listening) await new Promise((resolve) => blocker.close(resolve));
  };
  t.after(stopBlocker);
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const { port } = blocker.address();
  const occupied = fixture.start(port);
  const failure = await occupied.exited;
  assert.equal(failure.code, 1, failure.output);
  assert.match(failure.output, /EADDRINUSE/u);
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'original listener');
  await stopBlocker();

  for (let attempt = 0; attempt < 2; attempt++) {
    const running = fixture.start(port);
    const url = await running.ready;
    assert.equal(url.port, String(port));
    const endpoint = new URL('/api/semantic-workbench.status', url);
    assert.equal((await fetch(endpoint)).status, 401);
    const login = await fetch(url, { redirect: 'manual' });
    const cookie = login.headers.getSetCookie().map((entry) => entry.split(';', 1)[0]).join('; ');
    assert.ok(cookie, 'DSH should issue a browser session cookie');
    const status = await fetch(endpoint, { headers: { cookie } });
    assert.equal(status.status, 200);
    assert.deepEqual(await status.json(), { ready: true });
    assert.equal((await running.stop()).code, 130);
  }
});
