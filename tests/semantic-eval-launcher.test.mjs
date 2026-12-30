import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile, readdir, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { EvaluationControl } from '../packages/semantic-plugin/src/evaluation-control.ts';
import { birdFixture, reportFixture } from './support/evaluation-fixture.mjs';
import { hostFixture, launcherFixture } from './support/dev-host.mjs';
import { EvaluationWrites } from '../packages/semantic-plugin/src/evaluation-launcher.ts';
import { KnowledgeStore } from 'dsh-semantic-core';
import { proposalBatchTool } from '../packages/semantic-plugin/src/proposal-batch-tool.ts';

test('a batch worker refuses missing directories and preserves scoped decisions on replay', async t => {
  const { home } = await hostFixture(t);
  const store = new KnowledgeStore(join(home, 'knowledge'));
  const root = store.catalogRoot;
  const worker = new URL('../packages/semantic-plugin/lib/proposal-batch-worker.js', import.meta.url);
  const exec = { name: 'submit_proposal_batch', agent: { session: { id: 'builder', header: { origin: 'subagent' } } },
    signal: new AbortController().signal };
  const field = { id: '01K00000000000000000000001', name: 'sample_id', semantic_type: 'identifier' };
  const input = { batch_key: 'offline', entries: [
    { kind: 'field', key: 'create', operation: 'create', field, rationale: 'Offline' },
    { kind: 'field', key: 'update', operation: 'update', field_id: field.id, rationale: 'Verify target',
      before: { description: null }, proposal: { description: 'Sample identifier' } },
    { kind: 'field', key: 'other', operation: 'create', rationale: 'Second field',
      field: { ...field, id: '01K00000000000000000000002', name: 'other_id' } },
  ] };
  let denied = true;
  const tool = proposalBatchTool(store, { guard: () => denied && store.get('field', field.id) ? 'Scope revoked' : undefined }, worker);
  const submit = () => tool.execute(input, exec);
  for (const path of [join(root, 'changes'), root]) {
    await rename(path, path + '-moved');
    await assert.rejects(submit(), /STORAGE_DIRECTORY|STORAGE_ROOT/u);
    assert.ok(!existsSync(path));
    if (path === root) {
      await symlink(path + '-moved', path, 'junction');
      await assert.rejects(submit(), /STORAGE_ROOT/u);
      await unlink(path);
    }
    await rename(path + '-moved', path);
  }
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const result = await submit();
  assert.equal(result.items[0].verification.verified, true);
  for (const item of result.items.slice(1)) assert.equal(item.diagnostics[0].code, 'CANDIDATE_SCOPE');
  assert.deepEqual(store.get('field', field.id), field);
  denied = false;
  const replay = await submit();
  assert.equal(replay.items[0].changeId, result.items[0].changeId);
  assert.deepEqual(replay.items.slice(1), result.items.slice(1));
  const dependent = { kind: 'asset', operation: 'create', key: 'table', rationale: 'Reference published field',
    asset: { id: 'db.sample', table_name: 'sample', source_system: 'sqlite', database: 'db', kind: 'table',
      columns: [{ name: 'other_id', data_type: 'INTEGER', field_id: input.entries[2].field.id }] } };
  const corrected = await tool.execute({ batch_key: 'new', entries: [...input.entries.slice(1), dependent] }, exec);
  for (const item of corrected.items) assert.equal(item.verification?.verified, true, JSON.stringify(item));
  assert.deepEqual(store.get('asset', dependent.asset.id), dependent.asset);
});

test('evaluation shutdown excludes admitted tool writes through cleanup and releases failed calls', async () => {
  const writes = new EvaluationWrites();
  const finish = Promise.withResolvers();
  const tool = writes.tool({ execute: async () => { await finish.promise; throw new Error('failed'); } });
  const active = tool.execute();
  assert.equal(writes.beginStop(), false);
  const second = writes.run(async () => 42);
  assert.equal(await second, 42);
  assert.equal(writes.beginStop(), false);
  finish.resolve();
  await assert.rejects(active, /failed/u);
  assert.equal(writes.beginStop(), true);
  await assert.rejects(tool.execute(), /正在停止/u);
  assert.equal((await writes.request(new Request('http://localhost', { method: 'POST' }), assert.fail)).status, 503);
});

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
    // Reconnecting to the host already consumes part of the ticket's 30 s lifetime.
    const expiresBy = performance.now() + 30_000;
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
    const remaining = expiresBy - performance.now();
    if (remaining > 0) await delay(Math.ceil(remaining));
    assert.equal((await fetch(origin + '/semantic-evaluation?ticket=' + second.ticket, { redirect: 'manual' })).status, 403);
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

test('control errors distinguish timeout, disconnection and identity, with no replay or late authority',
  { timeout: 60_000 }, async t => {
    const { cli, home, start } = await launcherFixture(t);
    cli.createEvaluationHome();
    const lock = cli.acquireHost(home);
    const id = crypto.randomUUID();
    const stop = { ...enter, action: 'stop', revision: id };
    const calls = [];
    const delayed = [];
    let mode = 'timeout';
    const server = createServer(async (req, res) => {
      const action = req.headers['x-evaluation-action'];
      const proof = join(home, '.' + action + '-' + id + '-' + req.headers['x-evaluation-challenge']);
      calls.push(action);
      if (mode === 'timeout') { delayed.push(res); return; }
      if (action !== 'status' && mode !== 'unused') await unlink(proof);
      res.writeHead(mode === 'busy' || mode === 'wrong' ? 409 : 204, {
        'x-evaluation-instance': mode === 'wrong' ? crypto.randomUUID() : id,
        'x-evaluation-ticket': mode === 'ticket' ? 'invalid' : crypto.randomUUID(),
      }).end();
    });
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const port = server.address().port;
      const marker = join(home, '.running');
      await writeFile(marker, JSON.stringify({ id, port }));
      const { status, request } = await owner(start());
      const timeout = /响应超时.*刷新/u;
      const identity = /核对实例/u;
      const failure = async (body, reason) => {
        const response = await request(body);
        assert.equal(response.status, 409);
        const result = await response.json();
        assert.match(result.message, reason);
        assert.doesNotMatch(result.message, /退出|旧版|强退/u);
        assert.ok(!JSON.stringify(result).includes(id) && !JSON.stringify(result).includes(home));
        if (reason === timeout) assert.equal(result.code, 'CONTROL_TIMEOUT');
      };
      const [failed] = await Promise.all([status(), failure(enter, timeout), assert.rejects(cli.stopEvaluation(home, id), timeout)]);
      assert.equal(failed.state, 'failed');
      assert.match(failed.message, timeout);
      assert.deepEqual(calls.sort(), ['enter', 'status', 'stop']);
      assert.ok(!(await readdir(home)).some(file => /^\.(stop|enter)-/u.test(file)));
      mode = 'ok';
      assert.equal((await status()).state, 'running');
      for (const res of delayed) res.writeHead(204, { 'x-evaluation-instance': id }).end();
      assert.deepEqual(calls.slice(3), ['status']);
      mode = 'wrong';
      await failure(stop, identity);
      mode = 'unused';
      await failure(enter, identity);
      mode = 'ticket';
      await failure(enter, identity);
      mode = 'busy';
      await failure(stop, /正在处理/u);
      mode = 'timeout';
      const stale = request(enter);
      await t.waitFor(() => assert.equal(delayed.length, 4));
      await writeFile(marker, JSON.stringify({ id: crypto.randomUUID(), port }));
      const proof = (await readdir(home)).find(file => file.startsWith('.enter-' + id));
      await unlink(join(home, proof));
      delayed.at(-1).writeHead(204, { 'x-evaluation-instance': id, 'x-evaluation-ticket': crypto.randomUUID() }).end();
      assert.match((await (await stale).json()).message, identity);
      await writeFile(marker, '{');
      assert.match((await status()).message, identity);
      await writeFile(marker, JSON.stringify({ id, port }));
      await new Promise(resolve => server.close(resolve));
      assert.match((await status()).message, /无法连接/u);
    } finally {
      server.closeAllConnections();
      server.close();
      lock.close();
    }
  });
