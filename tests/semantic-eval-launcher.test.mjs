import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { EvaluationControl } from '../packages/semantic-plugin/src/evaluation-control.ts';
import { birdFixture, reportFixture } from './support/evaluation-fixture.mjs';
import { launcherFixture } from './support/dev-host.mjs';

const path = '/api/semantic-workbench.evaluation-environments';
const enter = { id: 'bird-dev', action: 'enter' };

async function owner(instance) {
  const url = await instance.ready;
  const auth = await fetch(url, { redirect: 'manual' });
  const cookie = auth.headers.getSetCookie()[0].split(';')[0];
  const endpoint = new URL(path, url);
  const request = (body, origin = url.origin, target = endpoint) => fetch(target, {
    headers: { cookie, origin, 'content-type': 'application/json' },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  });
  return { endpoint, request, async status() {
    const response = await request();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return (await response.json())[0];
  } };
}

test('owner enters one evaluation host concurrently, reconnects after formal shutdown and stops only that generation',
  { timeout: 240_000 }, async t => {
    const { start, home, cli } = await launcherFixture(t);
    const formal = start({ DEEPSEEK_API_KEY: 'DO_NOT_COPY_THIS', SEMANTIC_EVAL_CONFIG: 'ignored' });
    const { request, status, endpoint } = await owner(formal);
    const datasets = new URL('/api/semantic-workbench.evaluation-datasets', endpoint);
    assert.equal((await fetch(datasets)).status, 401);
    const items = await (await request(undefined, undefined, datasets)).json();
    assert.deepEqual(items.map(item => [item.id, item.state]),
      [['bird-dev', 'missing'], ['kaggledbqa', 'missing']]);
    const download = { action: 'download', id: 'bird-dev' };
    assert.equal((await request(download, 'https://example.org', datasets)).status, 403);
    for (const extras of [{ id: '../bird' }, { path: home }, { url: 'https://example.org' }, { id: 'constructor' }]) {
      assert.equal((await request({ ...download, ...extras }, undefined, datasets)).status, 400);
    }
    assert.equal(existsSync(cli.launcher.datasets), false);
    assert.equal((await fetch(endpoint)).status, 401);
    assert.equal((await request(enter, 'https://example.org')).status, 403);
    assert.equal((await request({ ...enter, port: 3080 })).status, 400);
    assert.equal((await request({ ...enter, id: '../other' })).status, 400);
    const preview = { action: 'reset-preview', id: enter.id, scope: 'results' };
    assert.equal((await request(preview, 'https://example.org')).status, 403);
    for (const extras of [{ path: home }, { roundId: '1' }, { scope: 'D' }, { scope: ['A', 'B'] }]) {
      assert.equal((await request({ ...preview, ...extras })).status, 400);
    }
    assert.equal((await request(preview)).status, 409);
    assert.deepEqual(await status(), { id: 'bird-dev', label: 'BIRD Dev', state: 'stopped' });
    assert.ok(!existsSync(home));
    const replies = await Promise.all([request(enter), request(enter)]);
    for (const reply of replies) {
      if (reply.status !== 200) assert.fail(await reply.text());
      assert.equal(reply.headers.get('cache-control'), 'no-store');
    }
    const [first, second] = await Promise.all(replies.map(reply => reply.json()));
    assert.equal(first.port, second.port);
    assert.ok(first.ticket !== second.ticket);
    const running = await status();
    assert.equal(running.state, 'running');
    assert.equal((await request(preview)).status, 409);
    assert.deepEqual(Object.keys(running).sort(), ['id', 'label', 'revision', 'state']);
    assert.deepEqual(JSON.parse(await readFile(join(home, '.running'))), { id: running.revision, port: first.port });
    const origin = 'http://127.0.0.1:' + first.port;
    const authURL = origin + '/semantic-evaluation?ticket=' + first.ticket;
    const auth = await fetch(authURL, { redirect: 'manual' });
    assert.equal(auth.status, 303);
    assert.equal(auth.headers.get('location'), './');
    const cookie = auth.headers.getSetCookie()[0].split(';')[0];
    assert.equal((await fetch(authURL, { redirect: 'manual' })).status, 403);
    assert.equal((await fetch(origin + '/semantic-evaluation', { method: 'POST', headers: {
      'x-evaluation-instance': running.revision, 'x-evaluation-action': 'stop', 'x-evaluation-challenge': crypto.randomUUID(),
    } })).status, 403);
    const bird = suffix => fetch(origin + '/api/semantic-workbench.' + suffix, { headers: { cookie } });
    assert.equal((await bird('evaluation-environments')).status, 404);
    assert.equal((await bird('evaluation-datasets')).status, 404);
    assert.deepEqual(await (await bird('environment')).json(), { environment: 'bird-dev' });
    assert.doesNotMatch(await readFile(join(home, '.credentials.yaml'), 'utf8'), /DO_NOT_COPY_THIS/u);
    const stopped = await formal.stop();
    assert.equal(stopped.code, 130);
    assert.ok(!stopped.output.includes(first.ticket));
    const next = await owner(start());
    assert.deepEqual(await next.status(), running);
    const stop = { id: 'bird-dev', action: 'stop', revision: running.revision };
    assert.equal((await next.request({ ...stop, revision: crypto.randomUUID() })).status, 409);
    assert.ok((await bird('assets')).ok);
    await cli.stopEvaluation();
    assert.equal((await next.status()).state, 'stopped');
  });

test('a CLI launch recovers from port conflict, rejects stale controls and protects unfinished jobs',
  { timeout: 240_000 }, async t => {
    const { home, cli, start } = await launcherFixture(t);
    const listener = createServer((_req, res) => res.end('original listener'));
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    t.after(() => listener.close());
    const { port } = listener.address();
    const occupied = cli.startEvaluation(String(port), 'ignore');
    assert.notEqual((await once(occupied, 'exit'))[0], 0);
    const { status, request } = await owner(start());
    assert.equal((await status()).state, 'stopped');
    const profile = join(home, 'profiles/semantic-workbench-fullpage/package.json');
    const manifest = await readFile(profile);
    await writeFile(profile, '{"private":"NOT_FOR_BROWSER"}');
    const failed = await request(enter);
    assert.equal(failed.status, 409);
    const reason = (await failed.json()).message;
    assert.match(reason, /启动失败/u);
    assert.ok(!reason.includes(home) && !reason.includes('NOT_FOR_BROWSER'));
    await writeFile(profile, manifest);
    assert.equal((await status()).state, 'stopped');
    const f = await birdFixture(t, join(home, 'semantic-eval'));
    const { executionId } = await reportFixture(f, join(home, 'semantic-evaluation.json'));
    const child = cli.startEvaluation('0', 'ignore');
    const exited = once(child, 'exit');
    await t.waitFor(async () => assert.equal((await status()).state, 'running'), { timeout: 75_000, interval: 300 });
    const marker = join(home, '.running');
    const saved = JSON.parse(await readFile(marker));
    const stop = { id: 'bird-dev', action: 'stop', revision: saved.id };
    try {
      for (const value of [{ ...saved, port }, { id: '../invalid', port }]) {
        await writeFile(marker, JSON.stringify(value));
        assert.equal((await status()).state, 'failed');
        assert.equal((await request(enter)).status, 409);
        assert.equal((await request(stop)).status, 409);
      }
    } finally { await writeFile(marker, JSON.stringify(saved)); }
    assert.equal(await (await fetch('http://127.0.0.1:' + port)).text(), 'original listener');
    const response = await request(enter);
    assert.equal((await response.json()).port, saved.port);
    const control = new EvaluationControl(f.directory);
    const job = control.insertJob(executionId, 'start', {}, undefined, 'running');
    try {
      const refusal = await request(stop);
      assert.equal(refusal.status, 409);
      assert.match((await refusal.json()).message, /暂停/u);
      await assert.rejects(cli.stopEvaluation(), /暂停/u);
      assert.equal((await status()).state, 'running');
    } finally {
      control.updateJob(job.id, 'paused');
      control.close();
    }
    assert.ok((await request(stop)).ok);
    assert.equal((await exited)[0], 130);
    assert.equal((await status()).state, 'stopped');
  });
