import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { HostConnectionService } from '@deepseek-ai/dsh-client-connection';
import LlmRuntime, { LlmAdapter } from '@deepseek-ai/dsh-llm';
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt';
import { bindScopeParent, createScope } from '@deepseek-ai/dsh-scope';
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session';
import * as jsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import * as reviewer from 'dsh-semantic-fullpage/semantic-reviewer';
import { KnowledgeStore } from 'dsh-semantic-core';
import { ordersFixture } from './support/orders-fixture.mjs';
import { assetFileName } from '../packages/semantic-core/src/fs/file-names.ts';
import { stringify } from 'yaml';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import * as workbench from '../packages/semantic-plugin/lib/host.js';
import { atomic, branded, brand, city, combined, condition, derived, group, id, ratio, resultAsset, seedMetrics, urban } from './support/metric-discovery.mjs';
import { birdFixture, installFixture, publishFixture } from './support/evaluation-fixture.mjs';
import { createEvaluationHome } from '../scripts/evaluation.mjs';
import { seedDocument } from './support/seed-document.mjs';
import { isAssetEdit } from '../packages/semantic-core/src/changes/asset-update.ts';

test('only the owner can add evaluation settings while preserving an existing registry', async (t) => {
  const { connection, shared, mount, root, home } = await setup(t, true);
  const fixture = await birdFixture(t);
  const previous = await birdFixture(t);
  const retained = { id: 'retained', label: 'Earlier registration', datasetFile: previous.dataset, dbRoot: previous.dbRoot };
  const file = join(home, 'semantic-evaluation.json');
  const registry = { version: 1, runRoot: join(home, 'semantic-eval'),
    legacyBatches: [],
    datasets: [retained, { id: 'bird-dev-web', label: 'Existing', datasetFile: fixture.dataset, dbRoot: fixture.dbRoot }],
    models: [{ id: 'registered', label: 'Registered', ...fixture.model }],
  };
  await root.plugin((ctx) => {
    const llm = new LlmRuntime(ctx);
    class FixtureAdapter extends LlmAdapter {
      async listModels(provider) { return [{ provider, id: fixture.model.name, name: fixture.model.name }]; }
      async *stream() { assert.fail('Saving evaluation settings must not call the model'); }
    }
    llm.registerAdapter([fixture.model.provider], new FixtureAdapter());
  }).await();
  await mount().await();
  // An existing registry starts the worker at mount. Keep the run root unopened until save.
  await writeFile(file, JSON.stringify(registry));
  const path = 'http://127.0.0.1/api/semantic-workbench.evaluation-settings';
  const request = (body, peer = connection.browserPeer) => shared.fetch(new Request(path, body && {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), peer);
  const guest = connection.createPeer({ principal: { kind: 'guest' } });
  const get = await request();
  assert.equal(get.status, 200);
  const original = await get.json();
  assert.equal((await request(undefined, guest)).status, 403);
  const [model] = original.models;
  assert.match(model.id, /^dsh-/u);
  assert.equal(original.concurrency, 1);
  const input = { revision: original.revision, modelId: model.id, concurrency: 3 };
  for (const concurrency of [0, 1.5, 9, '3', null]) {
    assert.equal((await request({ ...input, concurrency })).status, 400);
  }
  assert.equal((await request(input, guest)).status, 403);
  assert.equal(original.available, undefined);
  assert.equal((await request(input)).status, 422);
  await installFixture(home, fixture);
  assert.equal((await request({ ...input, modelId: 'unregistered' })).status, 422);
  assert.equal((await request({ ...input, dbRoot: fixture.dbRoot })).status, 400);
  const unsafe = join(home, 'deepseek-harness', 'default-workspace', 'dev.json');
  await writeFile(unsafe, await readFile(fixture.dataset));
  const overlap = await request({ ...input, datasetFile: unsafe });
  assert.equal(overlap.status, 400);
  assert.equal(await readFile(file, 'utf8'), JSON.stringify(registry));
  await unlink(unsafe);
  const invalidDb = join(fixture.dbRoot, 'db10', 'db10.sqlite');
  const originalDb = await readFile(invalidDb);
  await writeFile(invalidDb, Buffer.concat([originalDb.subarray(0, 16), Buffer.alloc(112)]));
  assert.equal((await request(input)).status, 422);
  await writeFile(invalidDb, originalDb);
  await publishFixture(fixture.dbRoot);
  await writeFile(registry.runRoot, 'blocked run directory', { flag: 'wx' });
  const blocked = await request(input);
  assert.equal(blocked.status, 503);
  assert.match((await blocked.json()).message, /评测运行目录不可用/u);
  assert.equal(await readFile(file, 'utf8'), JSON.stringify(registry));
  await unlink(registry.runRoot);
  await mkdir(registry.runRoot);
  const { EvaluationControl } = await import('../packages/semantic-plugin/src/evaluation-control.ts');
  const { db: control } = new EvaluationControl(registry.runRoot);
  control.exec("INSERT INTO sample_settings VALUES ('dev', 'registered', 10, 1)");
  control.close();
  const attempts = await Promise.all([request(input), request(input)]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 409]);
  const result = attempts.find(({ status }) => status === 200);
  const saved = await result.text();
  assert.deepEqual(JSON.parse(saved).counts, { questions: 2, databases: 11 });
  const updated = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(updated.runRoot, registry.runRoot);
  assert.deepEqual(updated.legacyBatches, registry.legacyBatches);
  assert.deepEqual(updated.models, registry.models);
  assert.deepEqual(updated.webSettings, { modelId: 'registered', concurrency: 3 });
  assert.equal(updated.datasets, undefined);
  const configure = (selection, peer = connection.browserPeer) => shared.fetch(new Request('http://127.0.0.1/api/semantic-workbench.sqlite', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ operation: 'configure', ...selection }),
  }), peer);
  assert.equal((await configure({ source: { kind: 'directory', path: previous.dbRoot } })).status, 400);
  assert.equal((await configure({ candidate: '*', percent: 100 }, guest)).status, 403);
  assert.equal((await configure({ candidate: 'db0' })).status, 400);
  assert.equal((await configure({ candidate: '../outside', percent: 70 })).status, 422);
  assert.equal((await configure({ candidate: 'db0', percent: 70 })).status, 200);
  assert.equal((await configure({ candidate: '*', percent: 70 })).status, 200);
  assert.equal((await (await request()).json()).modelId, model.id);
  const sampling = await shared.fetch(new Request(
    'http://127.0.0.1/api/semantic-workbench.evaluation?view=sampling&datasetId=dev&modelId=registered'), connection.browserPeer);
  assert.equal(sampling.status, 200);
  assert.equal((await sampling.json()).batchSize, 10);
  assert.equal((await request(input)).status, 409);
});

test('metric discovery shares scope matches and projects names only in the DSH session', async (t) => {
  const { catalogRoot, connection, shared, tools, mount } = await setup(t);
  await mount().await();
  const store = new KnowledgeStore(catalogRoot);
  seedMetrics(catalogRoot);
  const session = { agent: { session: { id: 'metric-discovery-session' } }, signal: new AbortController().signal };
  const run = (body) => tools.get('match_metric').execute(body, session);
  const request = (body, peer = connection.browserPeer) => shared.fetch(new Request('http://127.0.0.1/api/semantic-workbench.metric-match', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), peer);
  const scope = { draft: { parent_metric_ids: [atomic.id], where: branded.where } };
  const guest = connection.createPeer({ principal: { kind: 'guest' } });
  assert.equal((await request(scope, guest)).status, 403);
  const response = await request(scope);
  assert.equal(response.status, 200);
  const receipt = await response.json();
  const named = { draft: { parent_metric_ids: [atomic.name], where: group(condition({ id: brand.name }, '星河')) } };
  const projected = await run(named);
  assert.deepEqual(await run(scope), projected);
  assert.deepEqual(projected.identical, receipt.identical);
  assert.equal(projected.effective.atomic_metric_id, atomic.name);
  assert.equal(receipt.effective.atomic_metric_id, atomic.id);
  assert.deepEqual((await run({ ...named, editing_id: branded.name })).identical, []);
  assert.deepEqual(receipt.identical, [{ id: branded.id, name: branded.name }]);
  assert.deepEqual((await run({ ...scope, editing_id: branded.id })).identical, []);
  assert.deepEqual((await run({ draft: { parent_metric_ids: [atomic.id], where: group(condition(brand, '银河')) } })).identical, []);
  assert.equal((await (await request({ draft: { parent_metric_ids: [] } })).json()).status, 'unresolved');
  await writeFile(join(catalogRoot, 'metrics', `${id(40)}.yaml`), '{ broken');
  const degraded = await (await request(scope)).json();
  assert.deepEqual((await run(scope)).diagnostics, degraded.diagnostics);
  assert.equal(degraded.diagnostics[0].source, `${id(40)}.yaml`);
  assert.deepEqual(degraded.identical, receipt.identical);
  const check = await shared.fetch(new Request(
    'http://127.0.0.1/api/semantic-workbench.knowledge-objects?kind=metric&exists=1&id=' + branded.id), connection.browserPeer);
  assert.equal(check.status, 200, 'a different broken metric must not hide a readable metric');
  const list = await shared.fetch(new Request('http://127.0.0.1/api/semantic-workbench.knowledge-objects?kind=metric'), connection.browserPeer);
  assert.equal((await list.json()).length, 3);
  assert.deepEqual(store.listWorkbenchChanges(), []);
});

test('the owner previews and confirms a lineage attachment with a host-bound actor', async (t) => {
  const { catalogRoot, connection, shared, mount } = await setup(t);
  await mount().await();
  const store = new KnowledgeStore(catalogRoot);
  const field = { id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
  seedDocument(catalogRoot, 'field', field);
  const orders = { id: 'analytics.orders', database: 'analytics', table_name: 'orders',
    kind: 'table', source_system: 'mysql', columns: [{ name: 'id', data_type: 'bigint', field_id: field.id }] };
  const returns = { ...orders, id: 'analytics.returns', table_name: 'returns', upstream: [{ locator: orders.id }] };
  seedDocument(catalogRoot, 'asset', orders);
  await writeFile(join(catalogRoot, 'assets', assetFileName(returns.kind, returns.id)), stringify(returns));

  const guest = connection.createPeer({ principal: { kind: 'guest' } });
  const path = 'http://127.0.0.1/api/semantic-workbench.lineage-attachments';
  const read = (query, peer = connection.browserPeer) => shared.fetch(new Request(path + query), peer);
  const write = (body, peer = connection.browserPeer) => shared.fetch(new Request(path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), peer);
  const candidatesPath = '?candidates=1&id=' + orders.id;
  assert.equal((await read(candidatesPath, guest)).status, 403);
  const { id, upstreamRevision, members } = await (await read(candidatesPath)).json();
  const request = { id, upstreamRevision, upstreamId: orders.id,
    selected: members.map(({ id, path, revision }) => ({ id, path, revision })) };
  const preview = await write({ action: 'preview', request });
  assert.equal(preview.status, 200);
  assert.equal((await preview.json()).members[0].path, '/upstream/0/locator');
  assert.equal(store.get('change', id), undefined);
  assert.equal((await write({ action: 'confirm', request }, guest)).status, 403);
  const confirmation = await write({ action: 'confirm', request });
  assert.equal(confirmation.status, 200);
  const saved = await confirmation.json();
  assert.equal(saved.proposer, 'dsh-owner');
  assert.deepEqual(saved.lineage_attachment.members[0].before, returns);
  assert.equal((await write({ action: 'resume', id }, guest)).status, 403);
  assert.deepEqual(await (await write({ action: 'resume', id })).json(), saved);
  const changeScans = countChangeScans(t, catalogRoot);
  const history = await shared.fetch(new Request('http://127.0.0.1/api/semantic-workbench.assets?id=' + returns.id),
    connection.browserPeer);
  assert.deepEqual((await history.json()).map(({ id, kind }) => ({ id, kind })), [{ id, kind: 'lineage-attachment' }]);
  assert.equal(changeScans(), 1, 'change-directory scans for asset history');
});

test('the owner can preview and settle document maintenance through the DSH connection', async (t) => {
  const { catalogRoot, connection, shared, mount } = await setup(t);
  await mount().await();
  const field = { id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
  seedDocument(catalogRoot, 'field', field);
  const guest = connection.createPeer({ principal: { kind: 'guest' } });
  const base = 'http://127.0.0.1/api/semantic-workbench.';
  const read = (path, peer = connection.browserPeer) => shared.fetch(new Request(base + path), peer);
  const write = (body, peer = connection.browserPeer) => shared.fetch(new Request(base + 'document-maintenance', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), peer);
  const path = `document-maintenance?kind=field&documentId=${field.id}`;
  assert.equal((await read(path, guest)).status, 403);
  const { id, revision, blockers } = await (await read(path)).json();
  assert.deepEqual(blockers, []);
  const body = { kind: 'field', documentId: field.id, id, revision, reason: 'Unused field' };
  assert.equal((await write(body, guest)).status, 403);
  assert.equal((await write({ ...body, by: 'forged' })).status, 400);
  assert.equal((await write(body)).status, 200);
  const audit = await (await read(`changes?id=${id}`)).json();
  assert.equal(audit.proposer, 'dsh-owner');
  assert.deepEqual(audit.apply.before, field);
  assert.equal(audit.operation, 'delete');
  assert.equal((await write({ id }, guest)).status, 403);
  assert.deepEqual(await (await write({ id })).json(), audit);
});

async function setup(t, isEvaluation = false) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'semantic-plugin-')));
  const home = isEvaluation ? createEvaluationHome(join(base, 'bird-dev')) : base;
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const catalogRoot = join(home, 'knowledge');
  const root = new Context();
  t.after(async () => {
    await root.fiber.dispose();
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await rm(base, { recursive: true, force: true });
  });
  const provider = root.plugin((ctx) => { new HostConnectionService(ctx, [], {}); });
  await provider.await();
  await root.plugin(SystemPrompt).await();
  await root.plugin(ToolsService).await();
  const connection = root.get('connection');
  const shared = connection.createSharedFetchHandler('/api');
  return {
    catalogRoot, home, connection, root, shared, tools: root.get('tools'),
    mount: (options = {}) => root.plugin(workbench, { catalogRoot, ...(isEvaluation && { environment: 'bird-dev' }), ...options }),
  };
}

test('reviewer excludes proposals even when the workbench registers after the preset', async (t) => {
  const { root, mount, tools } = await setup(t);
  const preset = {}, agent = {};
  bindScopeParent(agent, preset);
  const scope = createScope(root, preset);
  await scope.ctx.plugin(reviewer).await();
  await mount().await();
  assert.ok(tools.executable('get_knowledge', agent));
  assert.ok(tools.executable('list_knowledge', agent));
  assert.ok(tools.executable('submit_field_proposal'));
  assert.equal(tools.executable('submit_field_proposal', agent), undefined);
  assert.ok(tools.checkGuards({ name: 'submit_field_proposal', agent }));
  assert.equal(tools.checkGuards({ name: 'get_knowledge', agent }), undefined);
  await scope.dispose();
});

function countChangeScans(t, catalogRoot) {
  const root = fs.realpathSync.native(catalogRoot);
  const readdirSync = t.mock.method(fs, 'readdirSync');
  syncBuiltinESMExports();
  t.after(() => {
    readdirSync.mock.restore();
    syncBuiltinESMExports();
  });
  return (directory = 'changes') => readdirSync.mock.calls.filter(({ arguments: [path] }) => path === join(root, directory)).length;
}

test('only a local DSH owner can reach the project environment launcher', async t => {
  const { root, shared, mount, connection, home } = await setup(t);
  const origin = 'http://127.0.0.1:3080';
  const endpoint = origin + '/api/semantic-workbench.evaluation-environments';
  root.provide('webServer', { getOrigin: () => origin });
  globalThis.semanticLauncher = {
    datasets: join(home, '..', 'isolated-test-datasets'),
    status: async () => ({ state: 'stopped' }),
    enter: async () => assert.fail('rejected request reached launcher'),
  };
  try { await mount().await(); } finally { delete globalThis.semanticLauncher; }
  const guest = connection.createPeer({ principal: { kind: 'guest' } });
  const headers = { host: new URL(origin).host, origin, 'content-type': 'application/json' };
  const post = { method: 'POST', body: JSON.stringify({ action: 'enter', id: 'bird-dev' }) };
  for (const options of [{}, post]) {
    assert.equal((await shared.fetch(new Request(endpoint, { headers, ...options }), guest)).status, 403);
    assert.equal((await shared.fetch(new Request(endpoint.replace('environments', 'datasets'), { headers, ...options }), guest)).status, 403);
    const remote = { ...headers, host: 'outside.example', origin: 'http://outside.example' };
    assert.equal((await shared.fetch(new Request(endpoint, { headers: remote, ...options }), connection.browserPeer)).status, 403);
  }
  assert.equal((await shared.fetch(new Request(endpoint, { headers }), connection.browserPeer)).status, 200);
});

test('the exact evaluation route requires an owner before reading a registry', async (t) => {
  const { connection, shared, mount } = await setup(t, true);
  await mount().await();
  const guest = connection.createPeer({ principal: { kind: 'guest' } });
  const endpoint = 'http://127.0.0.1/api/semantic-workbench.evaluation';
  for (const query of ['?view=batches', '?view=report&batchId=legacy-test', '?view=question&batchId=legacy-test&questionId=37',
    '?view=options', '?view=job&jobId=00000000-0000-4000-8000-000000000000']) {
    const denied = await shared.fetch(new Request(endpoint + query), guest);
    assert.equal(denied.status, 403);
    assert.equal(await denied.text(), 'forbidden');
  }
  const allowed = await shared.fetch(new Request(endpoint + '?view=batches'), connection.browserPeer);
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json()).configured, false);
  const post = (body, peer = connection.browserPeer) => shared.fetch(new Request(endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), peer);
  assert.equal((await post({ action: 'preview', datasetId: 'dev', modelId: 'model', questionIds: [37] }, guest)).status, 403);
  assert.equal((await post({ action: 'preview', datasetId: 'dev', modelId: 'model', questionIds: [37], path: '/private' })).status, 400);
  assert.equal((await post({ action: 'preview', datasetId: 'dev', modelId: 'model', questionIds: [37] })).status, 503);
});

const discoveryField = { id: '01K00000000000000000000001',
  name: 'order_id', semantic_type: 'identifier', aliases: ['订单编号', 'lookup', 'shared'] };
const discoveryAsset = { id: 'analytics.orders', database: 'analytics', table_name: 'orders',
  kind: 'table', source_system: 'mysql', display_name: '采购订单',
  columns: [{ name: 'physical_order_key', data_type: 'bigint', field_id: discoveryField.id }] };
const namedAsset = (asset, field = discoveryField) => ({
  ...asset, columns: asset.columns.map(column => ({ ...column, field_id: field.name })),
});
const discoveryDomain = { id: '01K00000000000000000000002', title: '订单结算',
  summary: '交易术语', status: 'active', body: '订单结算定义' };
const discoveryMetric = { id: '01K00000000000000000000003', name: '订单数量', type: 'atomic',
  calculation: { type: 'aggregate', expression: { function_id: 'count_rows', operands: [] } } };

test('asking about a published object checks only its definition with owner permissions', async (t) => {
  const { catalogRoot, connection, shared, mount } = await setup(t);
  await mount().await();
  const guest = connection.createPeer({ principal: { kind: 'guest' } });
  const read = (path, peer = connection.browserPeer) => shared.fetch(
    new Request('http://127.0.0.1/api/semantic-workbench.' + path + '&exists=1'), peer);
  for (const [kind, document] of [['field', discoveryField], ['asset', discoveryAsset],
    ['domain', discoveryDomain], ['metric', discoveryMetric]]) seedDocument(catalogRoot, kind, document);
  await writeFile(join(catalogRoot, 'changes', 'broken.yaml'), '{ broken');
  const changeScans = countChangeScans(t, catalogRoot);
  const asset = 'asset-edits?id=' + discoveryAsset.id;
  for (const path of [asset, 'knowledge-objects?kind=field&id=' + discoveryField.id,
    'knowledge-objects?kind=domain&id=' + discoveryDomain.id, 'knowledge-objects?kind=metric&id=' + discoveryMetric.id]) {
    assert.equal((await read(path, guest)).status, 403);
    const response = await read(path);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { exists: true });
  }
  const file = join(catalogRoot, 'assets', assetFileName(discoveryAsset.kind, discoveryAsset.id));
  await writeFile(file, '{ broken');
  assert.equal((await read(asset)).status, 500);
  await unlink(file);
  assert.equal((await read(asset)).status, 404);
  assert.equal(changeScans(), 0);
});

test('DSH tools find only published knowledge, explain binding matches and read existing changes', async (t) => {
  const { catalogRoot, tools, mount } = await setup(t);
  const plugin = mount();
  await plugin.await();
  const store = new KnowledgeStore(catalogRoot);
  const exec = { agent: { session: { id: 'discovery-session' } }, signal: new AbortController().signal };
  const run = (name, args) => tools.get(name).execute(args, exec);
  const other = { ...discoveryField, id: '01K00000000000000000000004', name: 'other_order_id', aliases: ['shared'] };
  const notes = '字'.repeat(119) + '📦保留原订单的文本编码。';
  const second = { ...discoveryAsset, id: 'analytics.returns', table_name: 'returns', columns: [
    { ...discoveryAsset.columns[0], name: 'return_order_key', notes },
  ], display_name: '退货订单' };
  for (const [kind, document] of [['field', discoveryField], ['field', other], ['asset', discoveryAsset], ['asset', second],
    ['domain', discoveryDomain], ['metric', discoveryMetric]]) seedDocument(catalogRoot, kind, document);
  const pending = { ...discoveryField, id: '01K00000000000000000000005', name: 'pending_field' };
  const receipt = await run('submit_field_proposal', { operation: 'create', field: pending, rationale: 'Synthetic proposal' });
  const changeScans = countChangeScans(t, catalogRoot);

  for (const [kind, query, document] of [['asset', 'orders', discoveryAsset], ['field', 'lookup', discoveryField],
    ['domain', '交易术语', discoveryDomain], ['metric', '订单数量', discoveryMetric]]) {
    assert.equal((await run('search_knowledge', { kind, query })).matches[0].id, document.id);
    assert.deepEqual((await run('get_knowledge', { kind, id: document.id })).document, kind === 'asset' ? namedAsset(document) : document);
  }
  assert.equal(changeScans(), 8, 'one change scan per published search or lookup');
  assert.equal((await run('search_knowledge', { kind: 'asset', query: '采购订单' })).matches[0].id, discoveryAsset.id);
  const table = 'x'.repeat(513);
  const longAsset = { ...discoveryAsset, id: `analytics.${table}`, table_name: table, display_name: 'Long object',
    columns: [{ ...discoveryAsset.columns[0], field_id: other.id }] };
  seedDocument(catalogRoot, 'asset', longAsset);
  assert.equal((await run('search_knowledge', { kind: 'asset', query: longAsset.id })).matches[0].id, longAsset.id);
  assert.deepEqual((await run('get_knowledge', { kind: 'asset', id: longAsset.id })).document, namedAsset(longAsset, other));
  const beforeSearch = changeScans();
  const { matches } = await run('search_knowledge', { kind: 'asset', query: '订单编号' });
  assert.equal(changeScans() - beforeSearch, 1);
  assert.deepEqual(matches.map(({ id, bindings }) => [id, bindings[0].column]), [
    [discoveryAsset.id, 'physical_order_key'], [second.id, 'return_order_key'],
  ]);
  assert.deepEqual((await run('search_knowledge', { kind: 'field', query: 'pending_field' })).matches, []);
  const limited = await run('search_knowledge', { kind: 'asset', query: '订单编号', limit: 1 });
  assert.equal(limited.matches.length, 1);
  assert.equal(limited.truncated, true);
  const [binding] = matches[1].bindings;
  assert.equal(binding.fieldName, discoveryField.name);
  assert.ok(binding.notes.length < notes.length && notes.startsWith(binding.notes) && binding.notes.isWellFormed());
  assert.equal(binding.notes_truncated, true);
  assert.equal((await run('get_knowledge', { kind: 'asset', id: second.id })).document.columns[0].notes, notes);
  await assert.rejects(run('search_knowledge', { kind: 'asset', query: '', limit: 51 }), /limit/u);
  const queries = [{ key: 'status', query: 'status' }];
  for (const args of [{ kind: 'asset', queries }, { kind: 'field', queries, query: 'status' },
    { kind: 'field', queries, limit: 1 }, { kind: 'field' }]) {
    await assert.rejects(run('search_knowledge', args), /queries/u);
  }
  await assert.rejects(run('list_knowledge_changes', { status: 'all', kind: 'asset' }), /document_id/u);
  const beforeBatch = changeScans();
  const { items } = await run('search_knowledge', { kind: 'field', queries: [
    { key: 'normalized', query: '  ＬＯＯＫＵＰ  ' }, { key: 'duplicate', query: 'shared' },
    { key: 'missing', query: 'absent' }, { key: 'physical', query: 'return_order_key' },
    { key: 'limited', query: 'shared', limit: 1 },
  ] });
  assert.equal(changeScans() - beforeBatch, 1);
  assert.deepEqual(items.map(({ key, status }) => [key, status]), [
    ['normalized', 'exact'], ['duplicate', 'candidates'], ['missing', 'no_match'], ['physical', 'exact'], ['limited', 'candidates'],
  ]);
  assert.deepEqual(items[1].candidates.map(({ id }) => id), [discoveryField.id, other.id]);
  assert.deepEqual(items[3].candidates[0].bindings, [binding]);
  assert.equal(items[3].candidates[0].bindings_truncated, true);
  assert.equal(items[4].candidates.length, 1);
  assert.equal(items[4].truncated, true);
  assert.deepEqual((await run('list_knowledge_changes', { kind: 'field', document_id: pending.id })).changes.map(({ id }) => id), [receipt.id]);
  assert.deepEqual((await run('list_knowledge_changes', { kind: 'asset', document_id: pending.id })).changes, []);
  const { change } = await run('get_knowledge_change', { id: receipt.id });
  assert.deepEqual(change.proposal, pending);
  assert.equal(change.status, 'pending');
  assert.equal(store.list('change').length, 1);
  const update = await run('submit_asset_proposal', { asset_id: discoveryAsset.id, before: { description: discoveryAsset.description ?? null }, proposal: { description: 'Candidate description' }, rationale: 'Review first' });
  const review = ids => run('get_knowledge_change', { view: 'review', ids });
  const beforeReview = changeScans();
  const preview = await review([receipt.id, 'absent', update.id]);
  assert.equal(changeScans() - beforeReview, 1);
  assert.deepEqual(preview.items.map(row => row.read), ['ok', 'not_found', 'ok']);
  assert.deepEqual(preview.items[0].diff, [{ path: '', after: pending }]);
  assert.equal(preview.items[2].basis, 'proposal');
  assert.equal(preview.items[2].diff[0].after, 'Candidate description');
  await assert.rejects(review([receipt.id, receipt.id]), /distinct/u);
  await assert.rejects(review(Array.from({ length: 51 }, (_, i) => String(i))), /50/u);
  await assert.rejects(run('get_knowledge_change', { id: receipt.id, view: 'review' }), /id alone/u);
  await assert.rejects(run('get_knowledge_change', { id: receipt.id, ids: [receipt.id], view: 'review' }), /id alone/u);
  await writeFile(join(catalogRoot, 'assets', assetFileName(discoveryAsset.kind, discoveryAsset.id)),
    stringify({ ...discoveryAsset, description: 'Later catalog edit' }));
  const lock = join(catalogRoot, '.write-lock');
  await mkdir(lock);
  const detail = await run('get_knowledge_change', { id: update.id });
  const busy = await review([receipt.id, update.id]);
  assert.deepEqual(busy.items.map(row => row.diagnostics[0].code), ['CATALOG_BUSY', 'CATALOG_BUSY']);
  assert.equal(detail.candidate.description, 'Candidate description');
  assert.ok(detail.diagnostics.some(({ code }) => code === 'ASSET_UPDATE_BASE_CONFLICT'));
  assert.deepEqual(await readdir(lock), []);
  await rmdir(lock);
  await writeFile(join(catalogRoot, 'assets', assetFileName(second.kind, second.id)), 'id: [\n');
  await assert.rejects(run('search_knowledge', { kind: 'field', queries: [{ key: 'unreadable', query: 'return_order_key' }] }), /CATALOG_YAML/u);
  await assert.rejects(run('get_knowledge', { kind: 'field', id: pending.id }), /KNOWLEDGE_NOT_FOUND/u);
  await assert.rejects(run('get_knowledge', { kind: 'field', id: other.id, path: '../outside.yaml' }), /path/u);
  await writeFile(join(catalogRoot, 'fields', `${other.id}.yaml`), stringify({ ...other, name: discoveryField.name }));
  await assert.rejects(run('get_knowledge', { kind: 'field', id: other.id }), /FIELD_DUPLICATE_NAME/u);
  await writeFile(join(catalogRoot, 'fields', `${other.id}.yaml`), 'id: [\n');
  await assert.rejects(run('get_knowledge', { kind: 'field', id: other.id }), /CATALOG_YAML/u);
  assert.deepEqual((await run('get_knowledge', { kind: 'field', id: discoveryField.id })).document, discoveryField);
  await writeFile(join(catalogRoot, 'fields', `${other.id}.yaml`), stringify(discoveryField));
  await assert.rejects(run('get_knowledge', { kind: 'field', id: discoveryField.id }), /FIELD_DUPLICATE_ID/u);
  await plugin.dispose();
  assert.equal(tools.get('search_knowledge'), undefined);
});

test('DSH reads known IDs once per directory and distinguishes missing, invalid and changed definitions', async (t) => {
  const { catalogRoot, tools, mount } = await setup(t);
  await mount().await();
  const exec = { agent: { session: { id: 'batch-session' } }, signal: new AbortController().signal };
  const read = args => tools.get('get_knowledge').execute(args, exec);
  const field = discoveryField.id, missing = discoveryDomain.id, broken = discoveryMetric.id;
  seedDocument(catalogRoot, 'field', discoveryField);
  seedDocument(catalogRoot, 'asset', discoveryAsset);
  await writeFile(join(catalogRoot, 'fields', broken + '.YAML'), 'id: [\n');
  const scans = countChangeScans(t, catalogRoot);
  const args = { kind: 'field', ids: [missing, field, broken] };
  const result = await read(args);
  assert.deepEqual(result.items.map(({ id, status }) => [id, status]), [[missing, 'not_found'], [field, 'ok'], [broken, 'error']]);
  assert.match(tools.get('get_knowledge').output.render(args, result)[0].text, /not_found.*缺失.*error.*无新线索.*历史/u);
  assert.deepEqual(result.items[1].document, discoveryField);
  assert.equal(result.items[2].diagnostics[0].code, 'CATALOG_YAML');
  assert.equal(result.items[2].diagnostics[0].source, broken + '.YAML');
  assert.deepEqual(['fields', 'assets', 'metrics', 'domain', 'changes'].map(scans), [1, 0, 0, 0, 1]);
  const assets = { kind: 'asset', ids: ['analytics.unknown', discoveryAsset.id] };
  assert.deepEqual((await read(assets)).items[1].document, namedAsset(discoveryAsset));
  assert.deepEqual(['fields', 'assets', 'metrics', 'domain', 'changes'].map(scans), [2, 1, 1, 0, 2]);
  await assert.rejects(read({ kind: 'field', id: broken }), /CATALOG_YAML/u);
  await unlink(join(catalogRoot, 'fields', field + '.yaml'));
  assert.equal((await read(assets)).items[1].diagnostics[0].code, 'CATALOG_MISSING_FIELD');
  const edited = { ...discoveryField, description: '外部确认的定义' };
  seedDocument(catalogRoot, 'field', edited);
  assert.deepEqual((await read({ kind: 'field', ids: [field] })).items[0].document, edited);
  await writeFile(join(catalogRoot, 'changes', broken + '.yaml'), 'id: [\n');
  await assert.rejects(read(assets), /CATALOG_YAML/u);
});

test('DSH rejects invalid ID batches and never returns partial documents when the byte budget is exhausted', async (t) => {
  const { catalogRoot, tools, mount } = await setup(t);
  await mount().await();
  const exec = { agent: { session: { id: 'bounded-session' } }, signal: new AbortController().signal };
  const read = args => tools.get('get_knowledge').execute({ kind: 'domain', ...args }, exec);
  const { id } = discoveryDomain;
  for (const args of [{}, { id, ids: [id] }, { ids: [] }, { ids: [id, id] }, { ids: [' '] },
    { ids: ['../private'] }, { ids: Array.from({ length: 21 }, (_, i) => String(i)) }]) {
    await assert.rejects(read(args), /id/iu);
  }
  const cards = [discoveryField.id, id, discoveryMetric.id].map((id, i) =>
    ({ ...discoveryDomain, id, title: '规则' + i, body: i === 2 ? '短文' : '字'.repeat(6000) }));
  for (const card of cards) seedDocument(catalogRoot, 'domain', card);
  const { items } = await read({ ids: cards.map(card => card.id) });
  assert.deepEqual(items.map(item => item.status), ['ok', 'too_large', 'ok']);
  assert.deepEqual(items[1], { id, status: 'too_large' });
  assert.deepEqual((await read({ id })).document, cards[1]);
  await assert.rejects(read({ ids: ['x'.repeat(65536)] }), /smaller|single/u);
});

test('DSH inventories a complete typed scope, paginates by content and never silently omits damaged entries', async t => {
  const { catalogRoot, tools, mount } = await setup(t);
  await mount().await();
  const directory = tools.get('list_knowledge');
  const exec = session => ({ agent: { session: { id: session } }, signal: new AbortController().signal });
  const list = (args, session = 'main') => directory.execute(args, exec(session));
  await assert.rejects(directory.execute({ kind: 'field' }, {}), /session/u);
  for (const args of [{ kind: 'field', database: 'sales' }, { kind: 'asset', database: ' ' },
    { kind: 'field', limit: 51 }, { kind: 'metric', path: 'metrics' }]) await assert.rejects(list(args));
  seedDocument(catalogRoot, 'domain', discoveryDomain);
  seedDocument(catalogRoot, 'field', discoveryField);
  seedDocument(catalogRoot, 'metric', atomic);
  for (const database of ['sales', 'sales.eu', undefined]) seedDocument(catalogRoot, 'asset', {
    ...discoveryAsset, database, id: database ? database + '.orders' : 'orders',
  });
  const scans = countChangeScans(t, catalogRoot);
  const args = { kind: 'asset', database: 'sales' };
  const scoped = await list(args);
  assert.deepEqual(scoped.scope, args);
  assert.equal(scoped.items[0].kind, undefined, 'scope supplies the inventory kind');
  assert.equal(scoped.total, 1);
  assert.equal(scoped.items[0].id, 'sales.orders');
  assert.equal(scoped.items[0].column_count, 1);
  assert.equal(scoped.items[0].columns, undefined);
  assert.deepEqual(['assets', 'fields', 'metrics', 'domain', 'changes'].map(scans), [1, 1, 1, 0, 1]);
  const all = await list({ kind: 'asset' });
  assert.deepEqual(all.items.map(item => item.id), ['orders', 'sales.eu.orders', 'sales.orders']);
  const empty = await list({ ...args, database: 'unknown' });
  assert.deepEqual([empty.items, empty.total, empty.truncated, empty.next_cursor], [[], 0, false, null]);
  assert.equal((await list({ kind: 'metric' })).items[0].type, 'atomic');
  const [card] = (await list({ kind: 'domain' })).items;
  assert.equal(card.name, discoveryDomain.title);
  assert.equal(card.body, undefined);
  const broken = { ...discoveryAsset, columns: [{ ...discoveryAsset.columns[0], field_id: id(99) }] };
  seedDocument(catalogRoot, 'asset', broken);
  const partial = await list({ kind: 'asset' });
  assert.equal(partial.total, 4);
  assert.equal(partial.unresolved, 1);
  assert.equal(partial.items[0].diagnostics[0].code, 'CATALOG_MISSING_FIELD');
  assert.equal(partial.items[0].diagnostics[0].source, assetFileName(broken.kind, broken.id));
  assert.deepEqual(await list(args), scoped);
  for (let i = 2; i <= 53; i++) seedDocument(catalogRoot, 'field',
    { ...brand, id: id(i), name: 'item_' + i, description: '长'.repeat(121) });
  const before = scans('assets');
  const first = await list({ kind: 'field' });
  assert.equal(first.total, 53);
  assert.equal(first.items.length, 20);
  assert.equal(first.truncated, true);
  assert.ok(first.items.at(-1).summary_truncated);
  const next = { kind: 'field', cursor: first.next_cursor, limit: 50 };
  const last = await list(next);
  assert.equal(last.next_cursor, null);
  assert.deepEqual([...first.items, ...last.items].map(item => item.id),
    Array.from({ length: 53 }, (_, i) => id(i + 1)));
  assert.equal(scans('assets'), before);
  await assert.rejects(list(next, 'reviewer'), /cursor/u);
  await assert.rejects(list({ ...next, kind: 'asset' }), /cursor/u);
  await writeFile(join(catalogRoot, 'fields', id(52) + '.yaml'), stringify({ ...brand, id: id(52), name: 'item_52',
    description: '长'.repeat(121) + 'changed after the excerpt' }));
  await assert.rejects(list(next), /cursor/u);
  await writeFile(join(catalogRoot, 'fields', id(52) + '.yaml'), 'bad: [');
  await assert.rejects(list({ kind: 'field' }), /CATALOG_YAML/u);
});

test('DSH expands actual bindings once across assets and follows each metric input path only on request', async t => {
  const { catalogRoot, tools, mount } = await setup(t);
  await mount().await();
  const exec = { agent: { session: { id: 'build' } }, signal: new AbortController().signal };
  const read = args => tools.get('get_knowledge').execute(args, exec);
  const window = { ...atomic, calculation: { type: 'window', expression: { function_id: 'lag', operands: [{ field_id: brand.id }] },
    window: { partition_by: [brand.id], order_by: { field_id: city.id, direction: 'ASC' } } } };
  const row = { ...atomic, id: brand.id, name: '差值', calculation: { type: 'row', expression: {
    function_id: 'abs', operands: [{ function_id: 'subtract', operands: [{ field_id: city.id }, { field_id: brand.id }] }] } } };
  const nested = derived(11, branded.name, [window], group(branded.where));
  const composite = { ...ratio, formula: { ...ratio.formula, left: { ...ratio.formula,
    left: { kind: 'metric', metric_id: combined.id }, right: { kind: 'metric', metric_id: row.id } },
    right: { kind: 'metric', metric_id: row.id } } };
  seedMetrics(catalogRoot, [window, row, urban, nested, combined, composite]);
  const col = { name: 'brand', data_type: 'TEXT', field_id: brand.id };
  const a = { ...resultAsset, columns: [...resultAsset.columns, col, { ...col, name: 'alias' }] };
  const b = { ...discoveryAsset, columns: [col] };
  for (const asset of [a, b]) seedDocument(catalogRoot, 'asset', asset);
  const args = { kind: 'asset', ids: [a.id, b.id], expand: 'references', view: 'full' };
  const scans = countChangeScans(t, catalogRoot);
  const direct = await read(args);
  assert.deepEqual(direct.items.map(item => item.id), [a.id, b.id, composite.id, brand.id]);
  assert.deepEqual(direct.items[0].document.columns.map(c => c.metric_id ?? c.field_id), [composite.name, brand.name, brand.name]);
  assert.equal(direct.items[2].document.formula.left.right.metric_id, row.name);
  const binding = (asset, index) => ({ from: { kind: 'asset', id: asset.id },
    path: '/columns/' + index + '/field_id', column: asset.columns[index].name });
  assert.deepEqual(direct.items[3].via, [binding(a, 1), binding(a, 2), binding(b, 0)]);
  assert.deepEqual(['assets', 'fields', 'metrics', 'domain', 'changes'].map(scans), [1, 1, 1, 0, 1]);
  const expanded = { ...args, recursive: true, limit: 3 };
  const first = await read(expanded);
  assert.equal(first.total, 10);
  assert.equal(first.unresolved, 0);
  const cursor = first.next_cursor;
  await assert.rejects(read({ ...args, cursor }), /cursor/u);
  await assert.rejects(read({ ...expanded, cursor, view: 'summary' }), /cursor/u);
  await assert.rejects(read({ ...expanded, cursor, expand: 'referenced_by' }), /cursor/u);
  await assert.rejects(read({ ...expanded, ids: [b.id, a.id], cursor }), /cursor/u);
  const last = await read({ ...expanded, cursor, limit: 50 });
  assert.equal(last.truncated, false);
  const items = [...first.items, ...last.items];
  const ids = { ...expanded, view: 'ids' };
  const compact = await read(ids);
  const tail = await read({ ...ids, limit: 50, cursor: compact.next_cursor });
  assert.deepEqual(compact.scope, { ...first.scope, view: 'ids' });
  assert.deepEqual([...compact.items, ...tail.items], items.map(item => item.kind + ':' + item.id));
  assert.equal(tail.next_cursor, null);
  assert.equal(compact.total, items.length);
  assert.equal(compact.exceptions, undefined);
  assert.equal(tools.get('get_knowledge').output.presentationMeta(ids, compact), null);
  await assert.rejects(read({ ...ids, cursor }), /cursor/u);
  await assert.rejects(read({ kind: 'asset', id: a.id, view: 'ids' }), /expand/u);
  const shown = id => items.find(item => item.kind === 'metric' && item.id === id).document;
  assert.deepEqual(shown(window.id).calculation.window, { partition_by: [brand.name], order_by: { field_id: city.name, direction: 'ASC' } });
  assert.equal(shown(nested.id).where.conditions[0].conditions[0].field_id, brand.name);
  assert.deepEqual(shown(combined.id).parent_metric_ids, [nested.name, urban.name]);
  assert.equal(new Set(items.map(item => item.kind + ':' + item.id)).size, 10);
  const paths = (document, from) => items.find(item => item.id === document.id &&
    item.kind === (document.type ? 'metric' : 'field')).via.filter(v => v.from.kind === 'metric' && v.from.id === from.id).map(v => v.path);
  assert.deepEqual(paths(row, composite), ['/formula/left/right/metric_id', '/formula/right/metric_id']);
  assert.deepEqual(paths(urban, combined), ['/parent_metric_ids/1']);
  assert.deepEqual(paths(brand, nested), ['/where/conditions/0/conditions/0/field_id']);
  assert.deepEqual(paths(brand, window), ['/calculation/expression/operands/0/field_id', '/calculation/window/partition_by/0']);
  assert.deepEqual(paths(city, window), ['/calculation/window/order_by/field_id']);
  assert.deepEqual(paths(city, row), ['/calculation/expression/operands/0/operands/0/field_id']);
  const metric = { kind: 'metric', id: composite.id, expand: 'references', recursive: true, view: 'full' };
  assert.equal((await read(metric)).total, 8);
  const uses = await read({ kind: 'metric', id: row.id, expand: 'referenced_by' });
  assert.deepEqual(uses.items.map(item => item.id), [row.id, composite.id], 'same-ID field bindings are unrelated');
  assert.deepEqual(uses.items[1].via.map(v => v.path), paths(row, composite));
  for (const invalid of [{ ...metric, expand: 'bindings' }, { ...metric, expand: 'dependencies' },
    { ...args, view: 'example' }, { ...args, recursive: 'true' }, { kind: 'field', id: brand.id, recursive: false }, { ...args, id: a.id },
    { ...args, ids: [] }, { ...args, ids: [a.id, a.id] }, { ...args, limit: 0 }, { kind: 'asset', id: a.id, cursor }]) {
    await assert.rejects(read(invalid));
  }
  await writeFile(join(catalogRoot, 'fields', brand.id + '.yaml'), stringify({ ...brand, description: 'Changed brand code' }));
  await assert.rejects(read({ ...expanded, cursor }), /cursor/u);
  await assert.rejects(read({ ...ids, cursor: compact.next_cursor }), /cursor/u);
  const conflict = { ...b, id: 'other.orders' };
  seedDocument(catalogRoot, 'asset', conflict);
  const mixed = await read({ ...args, ids: [conflict.id, b.id] });
  assert.equal(mixed.items[0].diagnostics[0].code, 'CATALOG_ID_MISMATCH');
  assert.equal(mixed.items[0].column_count, undefined);
  assert.deepEqual(mixed.items[2].via, [binding(b, 0)]);
});

test('reverse reads page every use across roots and follow only incoming links with one scan per directory', async t => {
  const { catalogRoot, tools, mount } = await setup(t);
  await mount().await();
  const exec = { agent: { session: { id: 'impact' } }, signal: new AbortController().signal };
  const read = args => tools.get('get_knowledge').execute(args, exec);
  seedMetrics(catalogRoot, [atomic, branded, urban, combined, ratio]);
  const assets = Array.from({ length: 12 }, (_, i) => ({ ...discoveryAsset, id: 'analytics.orders' + i,
    table_name: 'orders' + i, columns: [
      { name: 'brand', data_type: 'TEXT', field_id: brand.id }, { name: 'city', data_type: 'TEXT', field_id: city.id },
    ] }));
  for (const asset of [...assets, resultAsset]) seedDocument(catalogRoot, 'asset', asset);
  const args = { kind: 'field', ids: [city.name, brand.id], expand: 'referenced_by' };
  const scans = countChangeScans(t, catalogRoot);
  const first = await read({ ...args, limit: 3 });
  assert.deepEqual(['assets', 'metrics', 'fields', 'domain', 'changes'].map(scans), [1, 1, 1, 0, 1]);
  assert.deepEqual(first.scope, { ...args, ids: [city.id, brand.id], recursive: false, view: 'summary' });
  assert.equal(first.total, 16);
  const rest = await read({ ...args, cursor: first.next_cursor, view: 'summary', recursive: false });
  const direct = [...first.items, ...rest.items];
  assert.deepEqual(direct.slice(0, 2).map(row => row.name), [city.name, brand.name]);
  assert.ok(direct.every(row => row.status === 'ok' && !row.document && !row.read_ref));
  assert.equal(direct.length, first.total);
  for (const asset of assets) {
    const hit = direct.find(item => item.id === asset.id);
    assert.deepEqual(hit.via, [1, 0].map(i => ({ to: { kind: 'field', id: asset.columns[i].field_id },
      column: asset.columns[i].name, path: '/columns/' + i + '/field_id' })));
  }
  const all = await read({ ...args, recursive: true, view: 'full' });
  assert.equal(all.unresolved, 0);
  assert.equal(all.total, first.total + 3);
  const ids = await read({ ...args, recursive: true, view: 'ids' });
  assert.deepEqual(ids.items, all.items.map(item => item.kind + ':' + item.id));
  assert.ok(all.items.every(item => item.document && item.read_ref && item.id !== atomic.id));
  assert.deepEqual(all.items.find(item => item.id === combined.id).via.map(v => v.to.id).sort(), [branded.id, urban.id]);
  assert.deepEqual(all.items.find(item => item.id === resultAsset.id).via,
    [{ to: { kind: 'metric', id: ratio.id }, column: 'brand_share', path: '/columns/0/metric_id' }]);
  const file = join(catalogRoot, 'assets', assetFileName('table', assets[0].id));
  await writeFile(file, stringify({ ...assets[0], description: 'Invisible in summary' }));
  await assert.rejects(read({ ...args, cursor: first.next_cursor }), /cursor/u);
  await writeFile(file, 'bad: [');
  await assert.rejects(read(args), /CATALOG_YAML/u);
  const leaf = await read({ kind: 'field', id: brand.name, expand: 'references' });
  assert.deepEqual(leaf.items, [{ kind: 'field', id: brand.id, name: brand.name, semantic_type: brand.semantic_type,
    via: [], status: 'ok' }]);
});

test('asset lineage, replacements and cyclic domain links keep direction without inferring text or locator edges', async t => {
  const { catalogRoot, tools, mount } = await setup(t);
  await mount().await();
  const exec = { agent: { session: { id: 'links' } }, signal: new AbortController().signal };
  const read = args => tools.get('get_knowledge').execute(args, exec);
  seedDocument(catalogRoot, 'field', discoveryField);
  const source = { ...discoveryAsset, upstream: [{ locator: 'external.raw' }] };
  const next = { ...discoveryAsset, table_name: 'current', id: 'analytics.current' };
  const old = { ...discoveryAsset, table_name: 'old', id: 'analytics.old', status: 'deprecated',
    replaced_by: next.id, upstream: [{ asset_id: source.id }] };
  for (const asset of [source, next, old]) seedDocument(catalogRoot, 'asset', asset);
  const refs = await read({ kind: 'asset', id: old.id, expand: 'references', recursive: true });
  assert.equal(refs.unresolved, 0);
  assert.equal(refs.total, 4);
  assert.equal(refs.items.find(row => row.id === source.id).via[0].path, '/upstream/0/asset_id');
  assert.equal(refs.items.find(row => row.id === next.id).via[0].path, '/replaced_by');
  assert.equal(refs.items.find(row => row.kind === 'field').via.length, 3);
  const back = await read({ kind: 'asset', ids: [source.id, next.id], expand: 'referenced_by' });
  assert.deepEqual(back.items[2].via.map(v => v.path), ['/upstream/0/asset_id', '/replaced_by']);
  const cards = [1, 2, 3].map((n, i) => ({ ...discoveryDomain, id: id(n), title: '同名卡',
    body: '仅文本提及 ' + id(4), related_cards: [id((i + 1) % 3 + 1)] }));
  for (const card of cards) seedDocument(catalogRoot, 'domain', card);
  const args = { kind: 'domain', id: cards[0].id, recursive: true };
  const forward = await read({ ...args, expand: 'references' });
  const reverse = await read({ ...args, expand: 'referenced_by' });
  assert.deepEqual(forward.items.map(r => r.id), [id(1), id(2), id(3)]);
  assert.deepEqual(reverse.items.map(r => r.id), [id(1), id(3), id(2)]);
  assert.deepEqual(reverse.items[0].via, [{ to: { kind: 'domain', id: id(2) }, path: '/related_cards/0' }]);
});

test('expanded reads stop cycles and distinguish missing, damaged and independently readable targets', async t => {
  const { catalogRoot, tools, mount } = await setup(t);
  await mount().await();
  const exec = { agent: { session: { id: 'diagnostics' } }, signal: new AbortController().signal };
  const read = () => tools.get('get_knowledge').execute({
    kind: 'metric', ids: [id(21), atomic.id, id(99)], expand: 'references', recursive: true, view: 'full',
  }, exec);
  const cycle = [derived(21, '第一层', [{ id: id(22) }], group(condition(brand, 'A'))),
    derived(22, '第二层', [{ id: id(21) }, { id: id(23) }], group(condition(city, 'B')))];
  seedMetrics(catalogRoot, [atomic, ...cycle]);
  await writeFile(join(catalogRoot, 'fields', city.id + '.yaml'), 'broken: [');
  const page = await read();
  assert.equal(page.total, 7);
  assert.equal(page.unresolved, 5);
  const item = key => page.items.find(row => row.id === key);
  assert.equal(item(id(99)).status, 'not_found');
  assert.equal(item(id(23)).status, 'not_found');
  assert.deepEqual(item(atomic.id).document, atomic);
  assert.deepEqual(item(brand.id).document, brand);
  assert.equal(item(city.id).diagnostics[0].code, 'CATALOG_YAML');
  assert.equal(item(city.id).diagnostics[0].source, city.id + '.yaml');
  const ids = await tools.get('get_knowledge').execute({ ...page.scope, view: 'ids' }, exec);
  assert.equal(ids.unresolved, 5);
  assert.deepEqual(ids.items, ['metric:' + atomic.id, 'field:' + brand.id]);
  assert.deepEqual(ids.exceptions.map(item => item.id), page.items.filter(item => item.status !== 'ok').map(item => item.id));
  assert.equal(ids.exceptions.find(row => row.id === city.id).diagnostics[0].code, 'CATALOG_YAML');
  assert.doesNotMatch(JSON.stringify(ids), /"via"|"document"|"read_ref"/u);
  for (const member of cycle) {
    assert.equal(item(member.id).status, 'error');
    assert.ok(item(member.id).diagnostics.some(d => d.code === 'METRIC_DEPENDENCY_CYCLE'));
    assert.equal(item(member.id).via[0].from.id, member.parent_metric_ids[0]);
  }
  const missing = await tools.get('get_knowledge').execute({
    kind: 'metric', id: id(23), expand: 'referenced_by', recursive: true, view: 'full',
  }, exec);
  assert.equal(missing.unresolved, 3);
  assert.deepEqual(missing.items.map(row => [row.id, row.status]), [[id(23), 'not_found'], [id(22), 'error'], [id(21), 'error']]);
  assert.ok(missing.items.every(row => !row.read_ref));
  assert.deepEqual(missing.items[1].via.map(v => v.to.id), [id(23), id(21)]);
  await writeFile(join(catalogRoot, 'changes', id(90) + '.yaml'), 'bad: [');
  await assert.rejects(read(), /CATALOG_YAML/u);
  await assert.rejects(tools.get('list_knowledge').execute({ kind: 'domain' }, exec), /CATALOG_YAML/u);
});

test('expanded pages defer whole documents, keep oversized references, and count unsettled inputs across pages', async t => {
  const { catalogRoot, tools, mount } = await setup(t);
  await mount().await();
  const store = new KnowledgeStore(catalogRoot);
  const exec = { agent: { session: { id: 'budget' } }, signal: new AbortController().signal };
  const args = { kind: 'asset', id: discoveryAsset.id, expand: 'references', view: 'full' };
  const read = cursor => tools.get('get_knowledge').execute({ ...args, ...(cursor && { cursor }) }, exec);
  const long = '字'.repeat(6000);
  const fields = [brand, city].map(field => ({ ...field, description: long }));
  for (const field of fields) seedDocument(catalogRoot, 'field', field);
  const asset = { ...discoveryAsset, description: long.repeat(2), columns: fields.map(field =>
    ({ name: field.name, data_type: 'TEXT', field_id: field.id })) };
  seedDocument(catalogRoot, 'asset', asset);
  const change = store.editKnowledgeObject({ kind: 'field', id: id(41), documentId: brand.id,
    before: fields[0], after: { ...fields[0], description: long + '变更' }, by: 'owner' });
  const settled = await read();
  assert.equal(settled.unresolved, 1);
  const audit = join(catalogRoot, 'changes', change.id + '.yaml');
  const interrupted = stringify({ ...change, status: 'applying' });
  await writeFile(audit, interrupted);
  await assert.rejects(read(settled.next_cursor), /cursor/u);
  const first = await read();
  assert.deepEqual(first.items.map(item => item.status), ['too_large', 'ok']);
  assert.equal(first.items[0].document, undefined);
  assert.equal(first.items[0].read_ref, undefined);
  assert.equal(first.items[1].read_ref, undefined);
  assert.deepEqual(first.items[1].document, change.apply.after);
  assert.equal(first.applying_changes[0].id, change.id);
  assert.equal(first.unresolved, 2);
  const last = await read(first.next_cursor);
  assert.equal(last.truncated, false);
  assert.equal(last.unresolved, 2);
  assert.equal(last.applying_changes, undefined);
  assert.deepEqual(last.items.map(item => item.document), [fields[1]]);
  assert.match(last.items[0].read_ref, /^r_/u);
  const summary = await tools.get('get_knowledge').execute({ ...args, view: 'summary' }, exec);
  assert.deepEqual(summary.items.map(item => item.status), ['ok', 'ok', 'ok']);
  assert.equal(summary.unresolved, 1);
  assert.deepEqual(summary.applying_changes, first.applying_changes);
  const ids = await tools.get('get_knowledge').execute({ ...args, view: 'ids', limit: 2 }, exec);
  assert.deepEqual(ids.items, ['asset:' + asset.id]);
  assert.deepEqual(ids.applying_changes, first.applying_changes);
  const tail = await tools.get('get_knowledge').execute({ ...args, view: 'ids', cursor: ids.next_cursor }, exec);
  assert.deepEqual(tail.items, ['field:' + city.id]);
  assert.equal(tail.unresolved, 1);
  assert.ok(summary.items.every(item => !item.document && !item.read_ref));
  assert.deepEqual((await tools.get('get_knowledge').execute({ kind: 'asset', id: asset.id }, exec)).document,
    { ...asset, columns: asset.columns.map(c => ({ ...c, field_id: c.name })) });
  assert.equal(await readFile(audit, 'utf8'), interrupted);
  assert.equal(store.listWorkbenchChanges()[0].status, 'applying');
  const file = join(catalogRoot, 'fields', brand.id + '.yaml');
  const saved = await readFile(file);
  await unlink(file);
  const missing = await read();
  assert.equal(missing.items[0].column_count, 2);
  assert.equal(missing.items[1].status, 'not_found');
  assert.deepEqual(missing.applying_changes, first.applying_changes);
  assert.equal(missing.unresolved, 2, 'broken asset and missing unsettled field each count once');
  await writeFile(file, saved);
  store.resumeKnowledgeEdit('field', change.id);
  assert.equal((await read()).unresolved, 1);
});

test('expanded pages budget reference locations as well as definition bytes', async t => {
  const { catalogRoot, tools, mount } = await setup(t);
  await mount().await();
  const exec = { agent: { session: { id: 'wide' } }, signal: new AbortController().signal };
  const fields = [brand, city];
  for (const field of fields) seedDocument(catalogRoot, 'field', field);
  const columns = fields.map(field => ({ name: field.name + '列'.repeat(11000), data_type: 'TEXT', field_id: field.id }));
  seedDocument(catalogRoot, 'asset', { ...discoveryAsset, columns });
  const args = { kind: 'asset', id: discoveryAsset.id, expand: 'references', view: 'full' };
  const items = [];
  do {
    const page = await tools.get('get_knowledge').execute(args, exec);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 64 * 1024);
    assert.ok(page.items.length && items.length < 3);
    items.push(...page.items);
    args.cursor = page.next_cursor;
  } while (args.cursor);
  assert.deepEqual(items.map(item => item.status), ['too_large', 'ok', 'ok']);
  assert.deepEqual(items.slice(1).map(item => item.via[0].column), columns.map(col => col.name));
  // Even a single summary row can exceed the receipt budget through its locations alone.
  const file = join(catalogRoot, 'assets', assetFileName('table', discoveryAsset.id));
  await writeFile(file, stringify({ ...discoveryAsset, columns: columns.map(col => ({ ...col, field_id: brand.id })) }));
  const reverse = { kind: 'field', id: brand.id, expand: 'referenced_by' };
  const page = await tools.get('get_knowledge').execute(reverse, exec);
  assert.ok(page.truncated && page.next_cursor);
  await assert.rejects(tools.get('get_knowledge').execute({ ...reverse, cursor: page.next_cursor }, exec), /64 KiB/u);
  const compact = await tools.get('get_knowledge').execute({ ...reverse, view: 'ids' }, exec);
  assert.deepEqual(compact.items, ['field:' + brand.id, 'asset:' + discoveryAsset.id]);
  assert.equal(compact.truncated, false);
});

test('DSH contract views derive modeling rules, local constraints and examples from the full contract', async (t) => {
  const { catalogRoot, tools, mount } = await setup(t);
  await mount().await();
  const store = new KnowledgeStore(catalogRoot);
  const tool = tools.get('get_knowledge_schema');
  const exec = { agent: { session: { id: 'schema-session' } }, signal: new AbortController().signal };
  const read = (kind, options) => tool.execute({ kind, ...options }, exec);
  for (const kind of ['field', 'asset', 'domain', 'metric']) {
    const brief = await read(kind);
    assert.equal(brief.view, 'summary');
    assert.equal(brief.id_optional_on_create, kind !== 'asset');
    const full = await read(kind, { view: 'full' });
    assert.deepEqual(full, store.getKnowledgeSchema(kind));
    assert.ok(!('version' in full));
    const { schema, references, model, examples } = full;
    assert.equal(!!model, kind === 'field' || kind === 'asset');
    assert.deepEqual(brief.schema.required, schema.required);
    assert.deepEqual(Object.keys(brief.schema.properties), Object.keys(schema.properties));
    assert.deepEqual(brief.schema.allOf, schema.allOf);
    assert.ok(!('model' in brief || 'references' in brief || 'examples' in brief || 'version' in brief));
    assert.ok(JSON.stringify(brief).length < JSON.stringify(full).length);
    assert.deepEqual((await read(kind, { view: 'example' })).examples, examples);
    const ajv = new Ajv2020({ strict: false });
    addFormats(ajv);
    for (const reference of references) ajv.addSchema(reference);
    const check = ajv.compile(schema);
    assert.ok(examples.length > 0 && examples.every((example) => check(example)));
  }
  const asset = await read('asset', { view: 'summary' });
  assert.match(asset.help.id, /database\.table_name/u);
  assert.deepEqual(asset.schema.properties.columns.items.oneOf, [{ required: ['field_id'] }, { required: ['metric_id'] }]);
  assert.equal(asset.schema.properties.grain_columns.items.type, 'array');
  assert.equal(asset.schema.properties.tags, 'array<string>');
  assert.ok((await read('asset', { path: '/tags/0' })).schema.pattern);
  assert.equal((await read('domain')).schema.properties.summary.maxLength, 120);
  const field = await read('field');
  assert.equal(field.schema.properties.name.pattern, '^[a-z][a-z0-9_]*$');
  assert.ok(field.schema.properties.semantic_type.enum.includes('enum'));
  const column = await read('asset', { path: '/columns/0' });
  assert.deepEqual(column.schema.required, ['name', 'data_type']);
  assert.ok(column.definitions[column.schema.properties.name.$ref].pattern);
  const filter = await read('metric', { path: '/where' });
  assert.ok(filter.definitions['#/$defs/FilterCondition'].properties.operator.enum.includes('IN'));
  assert.ok(!JSON.stringify(filter).includes('Calculation'));
  const calculation = await read('metric', { path: '/calculation' });
  assert.equal(calculation.definitions['#/$defs/NumberLiteral'].properties.value.type, 'string');
  assert.match(calculation.definitions['#/$defs/Operand'].description, /Aggregate and window.*fields only/u);
  await assert.rejects(read('metric', { path: '/where/conditions/0/operator' }), /parent.*full/u);
  await assert.rejects(read('field', { path: '/unknown' }), /path/u);
  await assert.rejects(read('asset', { path: '/id', view: 'full' }), /path/u);
});

test('DSH advertises field codes, alias lists and metric calculations and formulas in proposal parameters', async t => {
  const { tools, mount } = await setup(t);
  await mount().await();
  const ajv = new Ajv2020({ strict: false });
  const params = name => tools.get(name).parameters.properties;
  const preflight = params('validate_knowledge_candidate');
  const single = params('submit_field_proposal');
  const metric = params('submit_metric_proposal');
  for (const name of ['validate_knowledge_candidate', 'submit_metric_proposal', 'submit_asset_proposal', 'submit_proposal_batch']) {
    const description = tools.get(name).description;
    assert.match(description, /two distinct.*Row.*\{"kind":"number","value":"\+100"\}.*Aggregate and window.*fields only/u);
    assert.equal(description.split('"value":"+100"').length, 2);
  }
  assert.ok(ajv.compile(metric.proposal)({ formula: null, calculation: null }));
  assert.equal(single.proposal.properties.formula, undefined);
  assert.equal(single.proposal.properties.calculation, undefined);
  const patch = { read_ref: 'r_123456789012', proposal: { aliases: ['付款'] } };
  for (const type of ['field', 'domain', 'metric', 'asset']) {
    const validate = ajv.compile(tools.get('submit_' + type + '_proposal').parameters);
    assert.ok(validate({ ...patch, rationale: '补充' }));
    assert.ok(validate({ candidate_ref: 'c_' + '1'.repeat(24), rationale: '创建' }));
  }
  // Compile exactly the standalone declaration the adapter receives. A fragment
  // cannot resolve references to shared definitions in its enclosing tool.
  for (const submit of [false, true]) {
    const schema = tools.get(submit ? 'submit_proposal_batch' : 'validate_knowledge_candidate').parameters;
    const validate = ajv.compile(schema);
    const valid = entry => validate(submit ? { batch_key: 'b', entries: [entry] } : { entries: [entry] });
    const keys = submit ? { rationale: '原因' } : { key: 'status' };
    const explicit = { ...keys, key: 'f', kind: 'field', operation: 'update', field_id: 'status' };
    const column = { name: 'a', property: 'notes', after: null };
    const read = { ...keys, read_ref: patch.read_ref };
    assert.ok(valid({ ...keys, ...patch }));
    assert.ok(valid({ ...read, column_patch: [column] }));
    assert.equal(valid({ ...keys, candidate_ref: 'c_1' }), submit);
    const remove = { ...read, operation: 'delete', evidence: [{ source: 'user', detail: '确认失效' }] };
    assert.equal(valid(remove), submit);
    assert.equal(valid({ ...remove, evidence: [] }), false);
    assert.equal(valid({ ...remove, proposal: {} }), false);
    for (const invalid of [
      patch, { ...read, kind: 'field', proposal: {} }, { ...read, before: {}, proposal: {} }, read,
      { ...read, column_patch: [column], proposal: {} }, { ...read, column_patch: [{ ...column, before: null }] },
      { ...read, column_patch: [{ ...column, after: 1 }] }, { ...read, column_patch: [{ name: 'a', property: 'notes' }] },
      { ...keys, candidate_ref: 'c_1', operation: 'create' }, { ...read, candidate_ref: 'c_1' },
      { ...explicit, key: undefined }, { ...explicit, operation: undefined }, { ...explicit, kind: 'unknown' },
      { ...explicit, field_id: 42 }, { ...explicit, before: { aliases: 'ETA' } },
    ]) assert.equal(valid(invalid), false, JSON.stringify(invalid));
    for (const target of [read, explicit]) {
      assert.ok(valid({ ...target, proposal: { aliases: null, enum_values: null, calculation: null, formula: null } }));
      assert.ok(valid({ ...target, proposal: { aliases: ['ETA'], enum_values: [{ value: '01' }] } }));
      for (const proposal of [{ aliases: { item: ['ETA'] } }, { enum_values: [{ value: 1 }] },
        { enum_values: [{}] }, { calculation: 1 }, { formula: 'sum' }]) {
        assert.equal(valid({ ...target, proposal }), false, JSON.stringify(proposal));
      }
    }
    const create = { ...keys, key: 'f', operation: 'create', kind: 'field' };
    assert.ok(valid({ ...create, field: { enum_values: [{ value: '01' }] } }));
    assert.equal(valid({ ...create, field: { enum_values: [{ value: 1 }] } }), false);
    assert.equal(valid({ ...create, kind: 'metric', metric: { calculation: 1 } }), false);
    assert.equal(valid({ ...create, kind: 'metric', metric: { formula: [] } }), false);
  }
  for (const input of [single.field, preflight.field, preflight.fields.items, params('submit_asset_proposal').fields.items]) {
    const check = ajv.compile(input);
    const field = { ...discoveryField, semantic_type: 'enum', enum_values: [{ value: '01' }] };
    assert.ok(check(field));
    assert.equal(check({ ...field, enum_values: [{ value: 1 }] }), false);
    assert.equal(check({ ...field, enum_values: null }), false);
  }
  for (const tool of [single, metric, params('submit_domain_proposal'), preflight]) {
    for (const input of [tool.proposal, tool.before]) {
      const check = ajv.compile(input);
      assert.ok(check({ aliases: ['预计到达时间', 'ETA'] }));
      assert.ok(check({ aliases: null }));
      assert.equal(check({ aliases: { item: ['ETA'] } }), false);
    }
  }
  assert.equal(params('submit_asset_proposal').proposal.properties?.aliases, undefined);
});

test('DSH contract and candidate tools reuse proposal rules without writing even under automatic approval', async (t) => {
  const { catalogRoot, tools, mount } = await setup(t);
  await mount().await();
  const store = new KnowledgeStore(catalogRoot);
  const exec = { agent: { session: { id: 'preflight-session' } }, signal: new AbortController().signal };
  const run = (name, args) => tools.get(name).execute(args, exec);
  const validate = (args) => run('validate_knowledge_candidate', args);
  const existing = { asset: discoveryAsset, field: discoveryField, domain: discoveryDomain, metric: discoveryMetric };
  for (const kind of ['field', 'asset', 'domain', 'metric']) {
    seedDocument(catalogRoot, kind, existing[kind]);
  }
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const snapshot = async () => {
    const files = (await readdir(catalogRoot, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
    return Object.fromEntries(await Promise.all(files.map(async ({ parentPath, name }) => {
      const path = join(parentPath, name);
      return [path, await readFile(path, 'utf8')];
    })));
  };
  const before = await snapshot();
  const field = { ...discoveryField, id: '01K00000000000000000000004', name: 'future_order_key' };
  const invalid = await validate({ kind: 'field', operation: 'create', field: { ...field, name: 12 } });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.diagnostics.some(({ code, path }) => code === 'type' && path === '/name'));
  const asset = { ...discoveryAsset, id: 'analytics.future_orders', table_name: 'future_orders' };
  const domain = { ...discoveryDomain, id: '01K00000000000000000000005', title: '新领域卡' };
  const metric = { ...discoveryMetric, id: '01K00000000000000000000006', name: '新指标' };
  const column = { ...asset.columns[0], notes: '列说明' };
  const inputs = [
    { key: 'dependent', kind: 'asset', operation: 'create', asset: { ...asset, columns: [{ ...column, field_id: field.id }] } },
    { key: 'field-create', kind: 'field', operation: 'create', field },
    { key: 'asset-create', kind: 'asset', operation: 'create', asset },
    { key: 'domain-create', kind: 'domain', operation: 'create', domain },
    { key: 'metric-create', kind: 'metric', operation: 'create', metric },
    { key: 'asset-update', kind: 'asset', operation: 'update', asset_id: discoveryAsset.id, proposal: { columns: [column] },
      column_patch: [{ name: column.name, property: 'notes', before: null, after: column.notes }] },
    { key: 'field-update', kind: 'field', operation: 'update', field_id: discoveryField.id, before: { aliases: discoveryField.aliases }, proposal: { aliases: null } },
    { key: 'domain-update', kind: 'domain', operation: 'update', domain_id: discoveryDomain.id, before: { summary: discoveryDomain.summary }, proposal: { summary: '补充摘要' } },
    { key: 'metric-update', kind: 'metric', operation: 'update', metric_id: discoveryMetric.id, before: { description: discoveryMetric.description ?? null }, proposal: { description: '补充指标说明' } },
    { key: 'immutable', kind: 'asset', operation: 'update', asset_id: discoveryAsset.id, before: { id: discoveryAsset.id }, proposal: { id: asset.id } },
    { key: 'bad-column', kind: 'asset', operation: 'update', asset_id: discoveryAsset.id, proposal: { columns: [column] },
      column_patch: [{ name: column.name, property: 'notes', before: 'stale', after: column.notes }] },
  ];
  const lock = join(catalogRoot, '.write-lock');
  await mkdir(lock);
  const checked = await validate({ entries: inputs, include_candidate: true });
  assert.deepEqual(checked.items.map(({ key, ok }) => [key, ok]), inputs.map(({ key }) =>
    [key, !['dependent', 'immutable', 'bad-column'].includes(key)]));
  const [missing, , , , , patched, fieldUpdated, , , immutable, badColumn] = checked.items;
  assert.ok(missing.diagnostics.some(({ code, path, relatedId }) => code === 'CATALOG_MISSING_FIELD' &&
    path === '/columns/0/field_id' && relatedId === field.id));
  assert.equal(patched.candidate.columns[0].notes, '列说明');
  assert.equal('aliases' in fieldUpdated.candidate, false);
  assert.ok(immutable.diagnostics.some(({ path }) => path === '/proposal/id'), JSON.stringify(immutable));
  assert.ok(badColumn.diagnostics.some(({ path }) => path === '/column_patch/0/before'));
  const diagnosticOnly = await validate({ kind: 'asset', operation: 'create', asset });
  assert.equal(diagnosticOnly.ok, true);
  assert.equal('candidate' in diagnosticOnly, false);
  for (const kind of ['field', 'domain']) {
    const { id, ...document } = kind === 'field' ? field : domain;
    const item = await validate({ kind, operation: 'create', [kind]: document, include_candidate: true });
    assert.ok(item.ok, JSON.stringify(item));
    assert.match(item.candidate.id, /^[0-9A-HJKMNP-TV-Z]{26}$/u);
  }
  assert.deepEqual(await snapshot(), before);
  await rmdir(lock);

  // Simulate a later catalog write by an external publisher, then submit via the ordinary tool.
  await unlink(join(catalogRoot, 'fields', `${discoveryField.id}.yaml`));
  await assert.rejects(run('submit_asset_proposal', { asset, rationale: 'Live recheck' }), /field_id/u);
  assert.equal(store.list('change').length, 0);
});

test('the DSH Connection exposes the read-only asset list only while the plugin is mounted', async (t) => {
  const { connection, shared, mount } = await setup(t);
  const query = (method = 'GET') => shared.fetch(
    new Request('http://127.0.0.1/api/semantic-workbench.assets', { method }), connection.browserPeer,
  );

  assert.equal((await query()).status, 404);
  const plugin = mount();
  await plugin.await();
  const response = await query();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), []);
  assert.equal((await query('POST')).status, 404);
  await plugin.dispose();
  assert.equal((await query()).status, 404);
});

test('DSH tool and owner review route use the same catalog and bind trusted actors', async (t) => {
  const { catalogRoot, connection, shared, tools, mount } = await setup(t);
  const base = 'http://127.0.0.1/api/semantic-workbench.';
  const api = base + 'asset-creations';
  const query = id => shared.fetch(new Request(api + '?id=' + id), connection.browserPeer);
  const decision = (body, peer = connection.browserPeer) => shared.fetch(new Request(api, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), peer);
  const plugin = mount();
  await plugin.await();
  const tool = tools.get('submit_asset_proposal');
  assert.ok(tool, 'the host registered the proposal tool');
  const store = new KnowledgeStore(catalogRoot);
  const field = { id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
  seedDocument(catalogRoot, 'field', field);
  const asset = {
    id: 'analytics.orders', kind: 'table', database: 'analytics',
    table_name: 'orders', source_system: 'mysql', columns: [{ name: 'id', data_type: 'bigint', field_id: field.id }],
  };
  const args = { asset, rationale: 'Register orders', evidence: [{ source: 'ddl', locator: 'orders.sql:1' }] };
  const sessionId = 'session-ff4bbb03-c5b1-4ecd-bb48-7f421aa8a21e';
  const exec = { agent: { session: { id: sessionId } }, signal: new AbortController().signal };
  await assert.rejects(tool.execute(args, { ...exec, agent: undefined }), /session/iu);
  await assert.rejects(tool.execute({ ...args, dsh_session_id: 'session-forged' }, exec), /dsh_session_id/u);
  await assert.rejects(tool.execute({ ...args, evidence: [{ source: 'made_up' }] }, exec), /evidence/u);
  await assert.rejects(tool.execute({ ...args, asset: { ...asset, columns: [] } }, exec), /columns/u);
  assert.deepEqual(store.list('change'), []);
  assert.deepEqual(store.list('asset'), []);

  await assert.rejects(tool.execute({ ...args, operation: 'update' }, exec), /asset_id/u);
  await assert.rejects(tool.execute({ ...args, asset_id: asset.id }, exec), /资产更新/u);
  await assert.rejects(tool.execute({ ...args, metrics: [] }, exec), /fields/u);
  assert.deepEqual(store.list('change'), []);
  const changeScans = countChangeScans(t, catalogRoot);
  const receipt = await tool.execute({ ...args, operation: 'create' }, exec);
  assert.equal(changeScans(), 1, 'single pending submission reads one change baseline');
  const { id } = receipt;
  const assetQuery = (id, peer = connection.browserPeer) => shared.fetch(new Request(`http://127.0.0.1/api/semantic-workbench.assets${id ? `?id=${id}` : ''}`), peer);
  assert.deepEqual(await (await assetQuery()).json(), []);
  assert.equal((await assetQuery('analytics.missing')).status, 404);
  assert.match(id, /^[0-9A-HJKMNP-TV-Z]{26}$/u);
  assert.equal(receipt.status, 'pending');
  assert.equal((await query('does-not-exist')).status, 404);
  const guest = connection.createPeer({ principal: { kind: 'guest' } });
  for (const route of ['asset-creations', 'asset-updates', 'metric-proposals', 'field-proposals', 'domain-proposals']) {
    const path = base + route;
    assert.equal((await shared.fetch(new Request(path), guest)).status, 403, route);
    assert.equal((await shared.fetch(new Request(path), connection.browserPeer)).status, 400, route);
  }
  const list = await (await shared.fetch(new Request(base + 'changes'), connection.browserPeer)).json();
  assert.equal(list[0].kind, 'asset');
  assert.deepEqual(list.map(({ id, document, status }) => ({ id, document, status })), [
    { id, document: { type: 'asset', id: asset.id }, status: 'pending' },
  ]);
  assert.ok(!('proposal' in list[0]));
  const detail = await (await query(id)).json();
  assert.equal(detail.dsh_session_id, sessionId);
  assert.equal(detail.proposer, 'dsh-assistant');
  assert.equal(detail.rationale, args.rationale);
  assert.deepEqual(detail.evidence, args.evidence);
  assert.deepEqual(detail.proposal, asset);
  assert.equal(store.get('asset', asset.id), undefined);

  const approve = { id, decision: 'approve', note: 'Verified against DDL' };
  assert.equal((await decision(approve, guest)).status, 403);
  assert.equal((await assetQuery(undefined, guest)).status, 403);
  assert.equal((await decision({ ...approve, by: 'forged' })).status, 400);
  assert.equal((await decision({ ...approve, decision: 'delete' })).status, 400);
  assert.equal(store.getAssetCreation(id).status, 'pending');
  const approved = await decision(approve);
  assert.equal(approved.status, 200);
  const settled = await approved.json();
  assert.equal(settled.review.by, 'dsh-owner');
  assert.equal(settled.review.note, approve.note);
  assert.deepEqual(settled.apply.after, asset);
  assert.deepEqual(await (await decision({ ...approve, note: 'Retry' })).json(), settled);
  assert.equal((await decision({ id, decision: 'reject' })).status, 409);
  assert.deepEqual(store.getAssetCreation(id), settled);
  assert.deepEqual(store.get('asset', asset.id), asset);
  const [assetFile] = await readdir(join(catalogRoot, 'assets'));
  const updated_at = (await stat(join(catalogRoot, 'assets', assetFile))).mtime.toISOString();
  assert.deepEqual(await (await assetQuery()).json(), [{
    id: asset.id, table_name: asset.table_name, database: asset.database, kind: 'table',
    updated_at,
  }]);
  const history = await (await assetQuery(asset.id)).json();
  assert.deepEqual(history, [{
    id, kind: 'asset', status: 'applied', created_at: settled.created_at, proposer: 'dsh-assistant',
    rationale: args.rationale, review: settled.review,
  }]);

  await plugin.dispose();
  assert.equal((await query(id)).status, 404);
  assert.equal(tools.get('submit_asset_proposal'), undefined);
});

test('owner approval resumes an applying record with the original review', async (t) => {
  const { catalogRoot, connection, shared, mount } = await setup(t);
  await mount().await();
  const store = new KnowledgeStore(catalogRoot);
  const field = { id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
  seedDocument(catalogRoot, 'field', field);
  const asset = {
    id: 'orders', kind: 'table', table_name: 'orders',
    source_system: 'mysql', columns: [{ name: 'id', data_type: 'bigint', field_id: field.id }],
  };
  const record = store.submitAssetCreation({ asset, proposer: 'dsh-assistant', dshSessionId: 'orders-session', rationale: 'Register orders' });
  const review = { by: 'dsh-owner', outcome: 'approved', at: record.created_at, note: 'First review' };
  const applying = { ...record, status: 'applying', review, apply: { at: review.at, after: asset } };
  // Crash fixture at the persisted-intent boundary. The lock is already released.
  await writeFile(join(catalogRoot, 'changes', `${record.id}.yaml`), stringify(applying, { aliasDuplicateObjects: false }));
  const call = (request) => shared.fetch(request, connection.browserPeer);
  const api = 'http://127.0.0.1/api/semantic-workbench.asset-creations';
  assert.equal((await (await call(new Request(`${api}?id=${record.id}`))).json()).status, 'applying');
  const response = await call(new Request(api, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: record.id, decision: 'approve', note: 'Retry should preserve the first review' }),
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ...applying, status: 'applied' });
  assert.deepEqual(store.get('asset', asset.id), asset);
});

test('metric tool only proposes in a session and metric review requires the owner', async (t) => {
  const { catalogRoot, connection, shared, tools, mount } = await setup(t);
  const plugin = mount();
  await plugin.await();
  const tool = tools.get('submit_metric_proposal');
  assert.ok(tool, 'the host registered the metric proposal tool');
  const store = new KnowledgeStore(catalogRoot);
  const metric = {
    id: '01K00000000000000000000001', name: 'Order count',
    type: 'atomic', calculation: { type: 'aggregate', expression: { function_id: 'count_rows', operands: [] } },
  };
  const args = { operation: 'create', metric, rationale: 'Register order counts' };
  const sessionId = 'dsh-metric-session';
  const exec = { agent: { session: { id: sessionId } }, signal: new AbortController().signal };
  await assert.rejects(tool.execute(args, { ...exec, agent: undefined }), /session/iu);
  await assert.rejects(tool.execute({ ...args, dsh_session_id: 'forged' }, exec), /dsh_session_id/u);
  await assert.rejects(tool.execute({ ...args, review: { outcome: 'approved' } }, exec), /review/u);
  await assert.rejects(tool.execute({ ...args, operation: 'delete' }, exec), /operation/u);
  await assert.rejects(tool.execute({ ...args, operation: 'update', metric_id: metric.id }, exec), /update/u);
  assert.deepEqual(store.list('change'), []);

  const receipt = await tool.execute(args, exec);
  const { id } = receipt;
  assert.equal(receipt.status, 'pending');
  assert.equal(store.get('metric', metric.id), undefined);
  const url = 'http://127.0.0.1/api/semantic-workbench.metric-proposals';
  const decision = (body, peer = connection.browserPeer) => shared.fetch(new Request(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), peer);
  const detail = await (await shared.fetch(new Request(`${url}?id=${id}`), connection.browserPeer)).json();
  assert.equal(detail.dsh_session_id, sessionId);
  assert.deepEqual(detail.candidate, metric);
  const guest = connection.createPeer({ principal: { kind: 'guest' } });
  assert.equal((await decision({ id, decision: 'approve' }, guest)).status, 403);
  assert.equal((await decision({ id, decision: 'approve', by: 'forged' })).status, 400);
  assert.equal(store.getMetricProposal(id).status, 'pending');
  assert.equal((await decision({ id, decision: 'approve' })).status, 200);
  assert.equal(store.getMetricProposal(id).review.by, 'dsh-owner');
  assert.deepEqual(store.get('metric', metric.id), metric);
});

test('web retries check the original DSH header for unmarked user evidence before accepting a new change', async t => {
  const { catalogRoot, root, home, connection, shared, mount } = await setup(t);
  await root.plugin(jsonl, { root: join(home, 'sessions') }).await();
  await mount().await();
  const store = new KnowledgeStore(catalogRoot);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const evidence = [{ source: 'user', detail: '订单按明细行计数' }];
  const key = 'orders';
  seedDocument(catalogRoot, 'field', brand);
  for (const [i, agentPreset] of ['semantic-builder', undefined, 'semantic'].entries()) {
    const session = crypto.randomUUID();
    if (agentPreset) {
      const handle = await root.sessionPersistence.create({ id: session, version: SESSION_FORMAT_VERSION,
        isSeeded: false, createdAt: Date.now(), agentPreset,
        ...(agentPreset === 'semantic-builder' && { origin: 'subagent', parentSession: 'parent' }) });
      await handle.flush();
      await handle.close();
    }
    const asset = { id: 'sales.orders' + i, table_name: 'orders' + i, database: 'sales', kind: 'table', source_system: 'sqlite',
      columns: [{ name: 'brand', data_type: 'TEXT', field_id: brand.id }] };
    const batch = store.submitProposalBatch(session, 'earlier', [{ key, kind: 'asset', operation: 'update',
      asset_id: asset.id, before: { description: null }, proposal: { description: '每条记录对应一行订单明细' }, rationale: '确认粒度', evidence }]);
    assert.ok(batch.items[0].retryable);
    const path = join(catalogRoot, '.proposal-batches', batch.id + '.json');
    const saved = JSON.parse(await readFile(path, 'utf8'));
    delete saved.entries[0].requiresSession;
    await writeFile(path, JSON.stringify(saved));
    seedDocument(catalogRoot, 'asset', asset);
    const response = await shared.fetch(new Request('http://127.0.0.1/api/semantic-workbench.proposal-batches', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: batch.id, key }),
    }), connection.browserPeer);
    const [item] = (await response.json()).items;
    if (agentPreset === 'semantic') {
      assert.equal(item.status, 'automatic-applied');
      assert.deepEqual(store.get('change', item.changeId).evidence, evidence);
      // Lose the acceptance receipt, then reconcile without any session lookup.
      await writeFile(path, JSON.stringify(saved));
      assert.equal(store.retryProposalBatchItem(batch.id, key).items[0].changeId, item.changeId);
      assert.equal(store.list('change').length, 1);
    } else {
      assert.equal(item.status, 'failed');
      assert.equal(item.diagnostics[0].code, 'CANDIDATE_SESSION_UNAVAILABLE');
      assert.ok(item.retryable);
      assert.deepEqual(store.get('asset', asset.id), asset);
      assert.deepEqual(store.list('change'), []);
    }
  }
});

test('the DSH owner controls global auto-review for both single and batch proposals', async (t) => {
  const { catalogRoot, connection, shared, tools, mount } = await setup(t);
  await mount().await();
  const store = new KnowledgeStore(catalogRoot);
  const guest = connection.createPeer({ principal: { kind: 'guest' } });
  const api = 'http://127.0.0.1/api/semantic-workbench.';
  const get = (path, peer = connection.browserPeer) => shared.fetch(new Request(api + path), peer);
  const post = (path, body, peer = connection.browserPeer) => shared.fetch(new Request(api + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), peer);
  const policyPath = 'auto-review-policy';
  const batchPath = 'proposal-batches';
  const field = { id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
  const asset = { id: 'analytics.orders', table_name: 'orders', kind: 'table', database: 'analytics',
    source_system: 'mysql', columns: [{ name: 'id', data_type: 'bigint', field_id: field.id }] };
  seedDocument(catalogRoot, 'field', field);
  seedDocument(catalogRoot, 'asset', asset);
  const { version, enabled } = await (await get(policyPath)).json();
  assert.equal(enabled, false);
  const body = { version, scope: { enabled: true } };
  assert.equal((await get(policyPath, guest)).status, 403);
  assert.equal((await post(policyPath, body, guest)).status, 403);
  assert.equal((await post(policyPath, { ...body, by: 'forged' })).status, 400);
  assert.equal((await post(policyPath, { ...body, scope: { ...body.scope, operation: 'create' } })).status, 422);
  assert.equal((await post(policyPath, { ...body, scope: { ...body.scope, dimensions: ['id'] } })).status, 422);
  const policy = await (await post(policyPath, body)).json();
  assert.equal(policy.configuredBy, 'dsh-owner');
  assert.equal((await post(policyPath, body)).status, 409);
  const exec = { agent: { session: { id: 'dsh-auto-review-session' } }, signal: new AbortController().signal };
  const batch = tools.get('submit_proposal_batch');
  const single = tools.get('submit_asset_proposal');
  const metricTool = tools.get('submit_metric_proposal');
  const metric = { id: '01K00000000000000000000002', name: 'Order count',
    type: 'atomic', calculation: { type: 'aggregate', expression: { function_id: 'count_rows', operands: [] } } };
  const metricArgs = { operation: 'create', metric, rationale: 'Register metric' };
  const assetArgs = { asset_id: asset.id, before: { description: asset.description ?? null }, proposal: { description: 'Verified source facts' }, rationale: 'Verified source' };
  await assert.rejects(single.execute({ ...assetArgs, automatic: true }, exec), /automatic/u);
  const result = await single.execute({ ...assetArgs, request_id: 'standalone' }, exec);
  assert.equal(result.status, 'automatic-applied');
  assert.deepEqual(await single.execute({ ...assetArgs, request_id: 'standalone' }, exec), result);
  assert.equal(store.getAssetUpdate(result.id).review.policy.version, policy.version);
  const receipt = await batch.execute({ batch_key: 'c4', entries: [
    { key: 'metric', kind: 'metric', ...metricArgs },
    { key: 'forged', kind: 'asset', operation: 'update', ...assetArgs, review: { by: 'dsh-owner' } },
  ] }, exec);
  assert.deepEqual(receipt.items.map(({ status }) => status), ['automatic-applied', 'failed']);
  assert.equal((await get(batchPath, guest)).status, 403);
  assert.equal((await post(batchPath, { id: receipt.id, key: 'metric' }, guest)).status, 403);
  const storedBatch = await (await get(`${batchPath}?id=${receipt.id}`)).json();
  assert.deepEqual(storedBatch, { ...receipt, items: receipt.items.map(({ verification, ...item }) => item) });
  assert.equal(receipt.items[0].verification.verified, true);
  assert.equal(receipt.items[1].verification, undefined);
  const standalone = await metricTool.execute({ ...metricArgs, metric: { ...metric,
    id: '01K00000000000000000000003', name: 'Return count' } }, exec);
  assert.equal(standalone.status, 'automatic-applied');
  assert.equal(store.list('metric').length, 2);
  const assetCreation = tools.get('submit_asset_proposal');
  const created = await assetCreation.execute({ asset: { ...asset, id: 'analytics.returns', table_name: 'returns' },
    rationale: 'Register return source' }, exec);
  assert.equal(created.status, 'automatic-applied');
  assert.equal(store.getAssetCreation(created.id).review.policy.version, policy.version);
  const domainTool = tools.get('submit_domain_proposal');
  const domain = { id: '01K00000000000000000000004', title: 'Orders domain',
    summary: 'Order context', status: 'active', body: 'Order definitions' };
  const card = await domainTool.execute({ operation: 'create', domain, rationale: 'Document order definitions' }, exec);
  assert.equal(card.status, 'automatic-applied');
  const edited = await domainTool.execute({ operation: 'update', domain_id: domain.id,
    before: { summary: domain.summary }, proposal: { summary: 'Order and return context' }, rationale: 'Include returns' }, exec);
  assert.equal(edited.status, 'automatic-applied');
  for (const item of [result, standalone, created, card, edited]) {
    assert.equal(item.verification.verified, true);
    assert.equal(item.verification.id, item.id);
  }
  assert.equal(store.get('domain', domain.id).summary, 'Order and return context');
  const count = store.list('change').length;
  await assert.rejects(domainTool.execute({ operation: 'update', domain_id: domain.id,
    before: { summary: 'Order and return context' }, proposal: { summary: 'Order and return context' }, rationale: 'Confirm current scope' }, exec), /DOMAIN_UPDATE_NO_CHANGE/u);
  const unchanged = await batch.execute({ batch_key: 'no-op-metric', entries: [
    { key: 'same', kind: 'metric', operation: 'update', metric_id: metric.id,
      before: { name: metric.name }, proposal: { name: metric.name }, rationale: 'Confirm metric name' },
  ] }, exec);
  assert.equal(unchanged.items[0].status, 'failed');
  assert.equal(unchanged.items[0].diagnostics[0].code, 'METRIC_UPDATE_NO_CHANGE');
  assert.equal(store.list('change').length, count);

  for (const [type, base] of [['domain', store.get('domain', domain.id)], ['metric', metric]]) {
    const pending = { id: id(type === 'domain' ? 81 : 82), document: { type, id: base.id },
      operation: 'update', status: 'pending', origin: 'agent', proposer: 'dsh-assistant', dsh_session_id: exec.agent.session.id,
      rationale: 'Previously accepted', proposal_base: base, created_at: new Date().toISOString(),
      ...(type === 'domain' ? { workflow: 'knowledge-proposal', proposal: { summary: base.summary } } : { proposal: { name: base.name } }) };
    seedDocument(catalogRoot, 'change', pending);
    const path = join(catalogRoot, 'changes', pending.id + '.yaml');
    const original = await readFile(path);
    const review = { ...store.getAssetUpdate(result.id).review, at: pending.created_at };
    const applying = stringify({ ...pending, status: 'applying', review,
      apply: { at: review.at, before: pending.proposal_base, after: pending.proposal_base } }, { aliasDuplicateObjects: false });
    await writeFile(path, applying);
    const reopened = new KnowledgeStore(catalogRoot);
    const approve = () => pending.document.type === 'metric'
      ? reopened.approveMetricProposal(pending.id, { by: 'owner' })
      : reopened.reviewKnowledgeProposal('domain', pending.id, { by: 'owner' }, 'approved');
    assert.throws(approve, error => error.diagnostics.some(({ code }) => code === 'AUTO_REVIEW_NO_CHANGE'));
    assert.equal(await readFile(path, 'utf8'), applying);
    await writeFile(path, original);
    assert.throws(approve, error => error.diagnostics.some(({ code }) => code === type.toUpperCase() + '_UPDATE_NO_CHANGE'));
    assert.deepEqual(await readFile(path), original);
  }
});

test('the owner can query binding availability and validate an asset draft without writing', async (t) => {
  const { catalogRoot, connection, shared, mount } = await setup(t);
  await mount().await();
  const store = new KnowledgeStore(catalogRoot);
  const field = { id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
  const metric = {
    id: '01K00000000000000000000002', name: 'Order count', type: 'atomic',
    calculation: { type: 'aggregate', expression: { function_id: 'count_rows', operands: [] } },
  };
  seedDocument(catalogRoot, 'field', field);
  seedDocument(catalogRoot, 'metric', metric);
  const asset = {
    id: 'orders', kind: 'table', table_name: 'orders', source_system: 'mysql',
    columns: [{ name: 'id', data_type: 'bigint', field_id: field.id }],
  };
  seedDocument(catalogRoot, 'asset', asset);
  const guest = connection.createPeer({ principal: { kind: 'guest' } });
  const call = (path, init, peer = connection.browserPeer) =>
    shared.fetch(new Request(`http://127.0.0.1/api/semantic-workbench.${path}`, init), peer);
  const validate = (after, peer) => call('asset-validation', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ assetId: asset.id, after }),
  }, peer);
  assert.equal((await call('asset-bindings', undefined, guest)).status, 403);
  assert.equal((await validate(asset, guest)).status, 403);
  assert.deepEqual(await (await call('asset-bindings')).json(), {
    fields: [{ id: field.id, name: field.name, usable: true }],
    metrics: [{ id: metric.id, name: metric.name, usable: true }],
  });
  assert.equal((await validate(asset)).status, 200);
  const dualBinding = { ...asset, columns: [{ ...asset.columns[0], metric_id: metric.id }] };
  const invalid = await validate(dualBinding);
  assert.equal(invalid.status, 422);
  assert.ok((await invalid.json()).diagnostics.some(({ path }) => path.startsWith('/columns/0')));

  // Two otherwise valid files claiming the same metric ID make that metric unusable.
  await writeFile(join(catalogRoot, 'metrics', 'duplicate.yaml'), stringify(metric));
  assert.deepEqual((await (await call('asset-bindings')).json()).metrics, [{
    id: metric.id, name: metric.name, usable: false,
  }]);
  const missing = { ...asset, columns: [{ name: 'total', data_type: 'bigint', metric_id: metric.id }] };
  await writeFile(join(catalogRoot, 'assets', 'other.yaml'),
    stringify({ ...missing, id: 'other', table_name: 'other' }));
  const rejected = await validate(missing);
  assert.equal(rejected.status, 422);
  const errors = (await rejected.json()).diagnostics.filter(({ code, path }) =>
    code === 'CATALOG_MISSING_METRIC' && path === '/columns/0/metric_id');
  assert.equal(errors.length, 2);
  assert.equal(errors.find(({ source }) => source === 'other.yaml').candidate, undefined);
  assert.equal(errors.find(({ source }) => source !== 'other.yaml').candidate, true);
  assert.deepEqual(store.get('asset', asset.id), asset);
  assert.deepEqual(store.listDocumentHistory('asset', asset.id).filter(isAssetEdit), []);
});

test('field and domain tools use trusted sessions and the owner can edit and review knowledge objects', async (t) => {
  const { catalogRoot, connection, shared, tools, mount } = await setup(t);
  await mount().await();
  const guest = connection.createPeer({ principal: { kind: 'guest' } });
  function fetch(path, body, peer = connection.browserPeer) {
    return shared.fetch(new Request('http://127.0.0.1/api/semantic-workbench.' + path, body === undefined ? undefined : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), peer);
  }
  const exec = { agent: { session: { id: 'source-session' } }, signal: new AbortController().signal };
  for (const [kind, shape] of [
    ['field', { name: 'order_id', semantic_type: 'identifier' }],
    ['domain', { title: 'Order guide', summary: 'Order rules', status: 'active', body: 'Guide' }],
  ]) {
    const draft = await fetch(`knowledge-objects?kind=${kind}&draft=1`);
    assert.equal(draft.status, 200);
    const { editId, documentId } = await draft.json();
    const candidate = { ...shape, id: documentId };
    const tool = tools.get(`submit_${kind}_proposal`);
    assert.ok(tool);
    const args = { operation: 'create', [kind]: candidate, rationale: 'Verified documentation',
      evidence: [{ source: 'documentation', locator: 'guide.md' }] };
    await assert.rejects(tool.execute(args, { ...exec, agent: undefined }), /session/iu);
    await assert.rejects(tool.execute({ ...args, dsh_session_id: 'forged' }, exec), /dsh_session_id/u);
    const receipt = await tool.execute(args, exec);
    const api = `${kind}-proposals`;
    const detail = await (await fetch(`${api}?id=${receipt.id}`)).json();
    assert.equal(detail.dsh_session_id, 'source-session');
    assert.deepEqual(detail.candidate, candidate);
    assert.equal((await fetch(api, { id: receipt.id, decision: 'approve' }, guest)).status, 403);
    assert.equal((await fetch(api, { id: receipt.id, decision: 'approve', by: 'forged' })).status, 400);
    assert.equal((await fetch(api, { id: receipt.id, decision: 'approve' })).status, 200);
    if (kind === 'field') {
      seedDocument(catalogRoot, 'asset', { id: 'commerce.orders', database: 'commerce',
        kind: 'table', table_name: 'orders', source_system: 'mysql',
        columns: [{ name: 'order_id', data_type: 'bigint', field_id: documentId }] });
      const list = await (await fetch('knowledge-objects?kind=field')).json();
      assert.equal(list[0].usage_count, 1);
    }
    const after = { ...candidate, aliases: ['Orders'] };
    const edit = { kind, id: editId, documentId, before: candidate, after };
    assert.equal((await fetch('knowledge-objects', edit, guest)).status, 403);
    assert.equal((await fetch('knowledge-objects', { ...edit, by: 'forged' })).status, 400);
    assert.equal((await fetch('knowledge-object-validation', { kind, documentId, after, before: candidate })).status, 200);
    const response = await fetch('knowledge-objects', edit);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).proposer, 'dsh-owner');
    const doc = await (await fetch(`knowledge-objects?kind=${kind}&id=${documentId}`)).json();
    assert.deepEqual(doc.document, after);
    assert.deepEqual(doc.usage, kind === 'field' ? [{ assetId: 'commerce.orders', assetName: 'orders', column: 'order_id' }] : []);
    assert.deepEqual(doc.history.map(({ kind }) => kind).sort(), [kind, 'knowledge-edit'].sort());
    const record = await (await fetch(`changes?id=${editId}`)).json();
    assert.deepEqual(record.apply, { at: record.created_at, before: candidate, after });
  }
});

test('standalone metrics are maintained over HTTP and an interrupted edit resumes by its change id', async (t) => {
  const { catalogRoot, connection, shared, mount } = await setup(t);
  await mount().await();
  function fetch(path, body, peer = connection.browserPeer) {
    return shared.fetch(new Request('http://127.0.0.1/api/semantic-workbench.' + path, body === undefined ? undefined : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), peer);
  }
  const draft = await fetch('knowledge-objects?kind=metric&draft=1');
  assert.equal(draft.status, 200);
  const { editId, documentId } = await draft.json();
  const metric = { id: documentId, name: '订单总数', type: 'atomic',
    calculation: { type: 'aggregate', expression: { function_id: 'count_rows', operands: [] } } };
  assert.deepEqual(await (await fetch('knowledge-objects?kind=metric')).json(), []);
  assert.equal((await fetch('knowledge-object-validation', { kind: 'metric', documentId, after: metric })).status, 200);
  const response = await fetch('knowledge-objects', { kind: 'metric', id: editId, documentId, after: metric });
  assert.equal(response.status, 200);
  const detail = await (await fetch(`knowledge-objects?kind=metric&id=${documentId}`)).json();
  assert.deepEqual(detail.document, metric);
  assert.deepEqual(detail.history.map(({ kind }) => kind), ['knowledge-edit']);
  const record = await (await fetch(`changes?id=${editId}`)).json();
  assert.equal(record.workflow, 'knowledge-edit');
  assert.equal(record.origin, 'human');
  assert.deepEqual(record.apply, { at: record.created_at, after: metric });

  // An edit interrupted after the document was published is resumed by its change id.
  const resumedId = '01K00000000000000000000021';
  const resumedDocumentId = '01K00000000000000000000022';
  const at = '2026-12-03T04:00:00.000Z';
  const before = { id: resumedDocumentId, name: '留存指标', type: 'atomic',
    calculation: { type: 'aggregate', expression: { function_id: 'count_rows', operands: [] } } };
  const after = { ...before, description: '中断后续做的口径' };
  seedDocument(catalogRoot, 'metric', after);
  await writeFile(join(catalogRoot, 'changes', resumedId + '.yaml'), stringify({
    id: resumedId, document: { type: 'metric', id: resumedDocumentId },
    operation: 'update', origin: 'human', workflow: 'knowledge-edit', status: 'applying',
    proposer: 'dsh-owner', rationale: '中断后续做', created_at: at, apply: { at, before, after },
  }));
  const resumed = await fetch('knowledge-objects', { kind: 'metric', id: resumedId });
  assert.equal(resumed.status, 200);
  assert.equal((await resumed.json()).status, 'applied');
  assert.deepEqual((await (await fetch(`knowledge-objects?kind=metric&id=${resumedDocumentId}`)).json()).document, after);
});

test('a knowledge proposal without an object ID is given one by the host', async (t) => {
  const { catalogRoot, tools, mount } = await setup(t);
  await mount().await();
  const exec = { agent: { session: { id: 'source-session' } }, signal: new AbortController().signal };
  const tool = tools.get('submit_field_proposal');
  assert.ok(tool);
  const receipt = await tool.execute({
    operation: 'create',
    field: { name: 'order_id', semantic_type: 'identifier' },
    rationale: 'Verified documentation',
  }, exec);
  assert.match(receipt.document_id, /^[0-9A-HJKMNP-TV-Z]{26}$/u);
  const store = new KnowledgeStore(catalogRoot);
  const record = store.getKnowledgeProposal('field', receipt.id);
  assert.equal(record.document.id, receipt.document_id);
  assert.equal(record.status, 'pending');
  assert.equal(store.get('field', receipt.document_id), undefined);
});

test('metric history links to the original asset package without exposing it as a standalone metric proposal', async (t) => {
  const { catalogRoot, connection, shared, mount } = await setup(t);
  await mount().await();
  const store = new KnowledgeStore(catalogRoot);
  const metric = { id: '01K00000000000000000000001', name: 'Orders',
    type: 'atomic', calculation: { type: 'aggregate', expression: { function_id: 'count_rows', operands: [] } } };
  const field = { id: '01K00000000000000000000002', name: 'order_id', semantic_type: 'identifier' };
  const asset = { id: 'orders', kind: 'table', table_name: 'orders', source_system: 'warehouse',
    columns: [{ name: 'id', data_type: 'bigint', field_id: field.id }, { name: 'total', data_type: 'bigint', metric_id: metric.id }] };
  const pending = store.submitAssetImport({ asset, fields: [field], metrics: [metric],
    rationale: 'Package registration', dshSessionId: 'package-session' });
  const bundle = store.reviewAssetImport(pending.id, 'approve', { by: 'owner' });
  const changes = join(catalogRoot, 'changes');
  const file = join(changes, bundle.id + '.yaml');
  const at = bundle.created_at;
  const auditId = '01K00000000000000000000004';
  await writeFile(join(changes, auditId + '.yaml'), stringify({
    id: auditId, document: { type: 'metric', id: metric.id },
    operation: 'create', origin: 'human', status: 'applied', proposer: 'owner',
    created_at: at, apply: { at, after: metric },
  }));
  const read = (path) => shared.fetch(new Request('http://127.0.0.1/api/semantic-workbench.' + path), connection.browserPeer);
  const changeScans = countChangeScans(t, catalogRoot);
  const scans = {};
  const readCounted = async (label, path) => {
    const before = changeScans();
    const response = await read(path);
    scans[label] = changeScans() - before;
    return { status: response.status, body: await response.json() };
  };
  const historyPath = `knowledge-objects?kind=metric&id=${metric.id}`;
  const bundlePath = `changes?id=${bundle.id}`;
  const missingPath = 'changes?id=01K00000000000000000000003';
  const notFound = { status: 404, body: { message: '找不到变更记录。' } };
  const detail = await readCounted('metric history', historyPath);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.deepEqual(detail.body.history.map(({ id, kind }) => ({ id, kind })), [{ id: bundle.id, kind: 'asset-import' }]);
  assert.deepEqual(await readCounted('import detail', bundlePath), { status: 200, body: bundle });
  assert.deepEqual(await readCounted('missing detail', missingPath), notFound);
  assert.deepEqual(await readCounted('unsupported detail', `changes?id=${auditId}`), notFound);
  assert.equal((await read(`metric-proposals?id=${bundle.id}`)).status, 404);
  assert.deepEqual((await (await read(`asset-imports?id=${bundle.id}`)).json()).record, bundle);

  const edited = { ...bundle, rationale: 'Updated directly on disk' };
  await writeFile(file, stringify(edited));
  assert.deepEqual(await readCounted('external edit', bundlePath), { status: 200, body: edited });

  const invalidFile = join(changes, 'invalid.yaml');
  await writeFile(invalidFile, '{ broken');
  const invalid = await readCounted('malformed YAML', missingPath);
  assert.equal(invalid.status, 500);
  assert.deepEqual(invalid.body.diagnostics.map(({ code, source }) => ({ code, source })),
    [{ code: 'CATALOG_YAML', source: 'invalid.yaml' }]);
  await unlink(invalidFile);

  const duplicate = join(changes, bundle.id + '.yml');
  await writeFile(duplicate, stringify(edited));
  const expectedDiagnostics = ['.yaml', '.yml'].map((extension) => ({
    code: 'STORAGE_DUPLICATE_ID', source: bundle.id + extension, path: '/id',
  }));
  for (const [label, path] of [['duplicate ID in detail', missingPath], ['duplicate ID in history', historyPath]]) {
    const result = await readCounted(label, path);
    assert.equal(result.status, 500);
    assert.deepEqual(result.body.diagnostics.map(({ code, source, path }) => ({ code, source, path })), expectedDiagnostics);
  }
  await unlink(duplicate);
  await unlink(file);
  await unlink(join(changes, auditId + '.yaml'));
  await rmdir(changes);
  await writeFile(changes, 'expected a directory');
  const blocked = await readCounted('invalid directory', missingPath);
  assert.equal(blocked.status, 500);
  assert.deepEqual(blocked.body.diagnostics.map(({ code, source }) => ({ code, source })),
    [{ code: 'STORAGE_DIRECTORY', source: 'changes' }]);

  assert.deepEqual(scans, {
    'metric history': 1, 'import detail': 1, 'missing detail': 1, 'unsupported detail': 1, 'external edit': 1,
    'malformed YAML': 1, 'duplicate ID in detail': 1, 'duplicate ID in history': 1, 'invalid directory': 0,
  });
});

test('the asset proposal tool binds joint creation to the source DSH session and only the owner can review', async (t) => {
  const { catalogRoot, connection, shared, tools, mount } = await setup(t);
  await mount().await();
  const field = { id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
  const asset = { id: 'orders', kind: 'table', table_name: 'orders', source_system: 'warehouse',
    columns: [{ name: 'id', data_type: 'bigint', field_id: field.id }] };
  const tool = tools.get('submit_asset_proposal');
  const exec = { signal: new AbortController().signal };
  const input = { asset, fields: [{ ...field, aliases: { item: '0012' } }], metrics: [], rationale: 'Register orders and the identifier together' };
  await assert.rejects(() => tool.execute(input, exec), /requires a DSH agent session/);
  const session = { agent: { session: { id: 'actual-import-session' } }, ...exec };
  await assert.rejects(() => tool.execute({ ...input, dshSessionId: 'forged' }, session), /\/dshSessionId/u);
  await assert.rejects(() => tool.execute({ ...input, fields: [{ ...field, name: 12 }] }, session),
    /name.*string/u);
  const { metrics, ...fieldOnly } = input;
  const receipt = await tool.execute(fieldOnly, session);
  const guest = connection.createPeer({ principal: { kind: 'guest' } });
  const call = (path, body, peer = connection.browserPeer) => shared.fetch(
    new Request('http://127.0.0.1/api/semantic-workbench.' + path, body === undefined ? undefined : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), peer);
  const path = `asset-imports?id=${receipt.id}`;
  const review = { id: receipt.id, decision: 'approve' };
  assert.equal((await call('asset-imports', review, guest)).status, 403);
  assert.equal((await call('asset-imports', { ...review, by: 'forged' })).status, 400);
  assert.equal((await call('asset-creations', review)).status, 404);
  const pending = await (await call(path)).json();
  assert.equal(pending.record.dsh_session_id, 'actual-import-session');
  assert.deepEqual(pending.record.import_fields, [{ ...field, aliases: ['0012'] }]);
  assert.equal(pending.record.status, 'pending');
  const candidate = { asset: { ...asset, display_name: 'Reviewed orders' }, fields: [field], metrics: [] };
  const previewRequest = { action: 'preview', id: receipt.id, candidate };
  assert.equal((await call('asset-imports', previewRequest, guest)).status, 403);
  assert.equal((await call('asset-imports', { ...review, candidate }, guest)).status, 403);
  await assert.rejects(() => tool.execute({ ...input, candidate }, session), /\/candidate/u);
  await assert.rejects(() => tool.execute({ ...input, confirmation: 'forged' }, session), /\/confirmation/u);
  const preview = await (await call('asset-imports', previewRequest)).json();
  assert.deepEqual(preview.diagnostics, []);
  assert.deepEqual(preview.plan.asset, candidate.asset);
  assert.deepEqual(await (await call(path)).json(), pending);
  assert.equal((await call('asset-imports', { ...review, candidate })).status, 409);
  assert.equal((await call('asset-imports', { ...review, candidate, by: 'forged' })).status, 400);
  const response = await call('asset-imports', { ...review, candidate, confirmation: preview.confirmation });
  assert.equal(response.status, 200);
  const applied = await response.json();
  assert.equal(applied.review.by, 'dsh-owner');
  assert.equal(applied.review.outcome, 'approved_with_edits');
  const store = new KnowledgeStore(catalogRoot);
  assert.deepEqual(store.get('field', field.id), field);
  assert.deepEqual(store.get('asset', asset.id), candidate.asset);
  assert.equal((await (await call('assets?id=orders')).json())[0].kind, 'asset-import');
});

test('only the DSH owner can validate and publish a manual asset creation', async (t) => {
  const { catalogRoot, connection, shared, mount } = await setup(t);
  await mount().await();
  const store = new KnowledgeStore(catalogRoot);
  const field = { id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
  seedDocument(catalogRoot, 'field', field);
  const asset = {
    id: 'raw.orders', kind: 'table', table_name: 'orders', database: 'raw', source_system: 'mysql',
    columns: [{ name: 'id', data_type: 'bigint', field_id: field.id }],
  };
  const guest = connection.createPeer({ principal: { kind: 'guest' } });
  function call(path, body, peer = connection.browserPeer) {
    return shared.fetch(new Request('http://127.0.0.1/api/semantic-workbench.' + path, body === undefined ? undefined : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), peer);
  }
  assert.equal((await call('asset-edits?draft=1', undefined, guest)).status, 403);
  const { editId } = await (await call('asset-edits?draft=1')).json();
  const body = { id: editId, operation: 'create', after: asset };
  assert.equal((await call('asset-validation', { after: asset }, guest)).status, 403);
  assert.equal((await call('asset-validation', { after: asset })).status, 200);
  assert.equal((await call('asset-edits', body, guest)).status, 403);
  assert.equal((await call('asset-edits', { ...body, by: 'forged' })).status, 400);
  assert.equal((await call('asset-edits', { ...body, before: asset })).status, 400);
  assert.equal(store.get('asset', asset.id), undefined);
  const saved = await call('asset-edits', body);
  assert.equal(saved.status, 201);
  const record = await saved.json();
  assert.equal(record.proposer, 'dsh-owner');
  assert.deepEqual(record.apply.after, asset);
  assert.deepEqual((await (await call('changes?id=' + editId)).json()), record);
  const { editId: nextId } = await (await call('asset-edits?draft=1')).json();
  assert.equal((await call('asset-edits', { ...body, id: nextId })).status, 409);
});

test('asset update and manual edit bind the DSH session and owner separately', async (t) => {
  const { catalogRoot, connection, shared, tools, mount } = await setup(t);
  await mount().await();
  const field = { id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
  seedDocument(catalogRoot, 'field', field);
  const asset = {
    id: 'orders', kind: 'table', table_name: 'orders', source_system: 'mysql',
    columns: [{ name: 'id', data_type: 'bigint', field_id: field.id }],
  };
  seedDocument(catalogRoot, 'asset', asset);
  const tool = tools.get('submit_asset_proposal');
  assert.ok(tool);
  const args = { asset_id: asset.id, before: { description: asset.description ?? null }, proposal: { description: 'Assistant proposal' }, rationale: 'Verified orders' };
  const exec = { agent: { session: { id: 'update-session' } }, signal: new AbortController().signal };
  await assert.rejects(tool.execute(args, { ...exec, agent: undefined }), /session/u);
  await assert.rejects(tool.execute({ ...args, review: { outcome: 'approved' } }, exec), /review/u);
  const { id } = await tool.execute(args, exec);
  const guest = connection.createPeer({ principal: { kind: 'guest' } });
  function call(path, body, peer = connection.browserPeer) {
    return shared.fetch(new Request('http://127.0.0.1/api/semantic-workbench.' + path, body === undefined ? undefined : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), peer);
  }
  const proposal = await (await call('asset-updates?id=' + id)).json();
  assert.equal(proposal.dsh_session_id, 'update-session');
  assert.deepEqual(proposal.candidate, { ...asset, description: 'Assistant proposal' });
  const data = await (await call('asset-edits?id=orders')).json();
  assert.deepEqual(data.asset, asset);
  const after = { ...asset, display_name: 'Human title' };
  const edit = { id: data.editId, assetId: asset.id, before: data.asset, after, note: 'Edited by owner' };
  assert.equal((await call('asset-edits', edit, guest)).status, 403);
  assert.equal((await call('asset-updates', { id, decision: 'approve' }, guest)).status, 403);
  assert.equal((await call('asset-edits', { ...edit, by: 'forged' })).status, 400);
  const saved = await call('asset-edits', edit);
  assert.equal(saved.status, 200);
  const record = await saved.json();
  assert.equal(record.proposer, 'dsh-owner');
  assert.deepEqual(record.apply.after, after);
  const changeScans = countChangeScans(t, catalogRoot);
  const detail = await (await call('asset-edits?id=orders')).json();
  assert.equal(changeScans(), 1);
  assert.deepEqual(detail.asset, after);
  assert.ok(!('edits' in detail));
  assert.deepEqual(detail.history.find((entry) => entry.id === record.id), {
    id: record.id, kind: 'asset-edit', status: 'applied', created_at: record.created_at,
    proposer: 'dsh-owner', rationale: edit.note,
  });
  assert.deepEqual(await (await call('changes?id=' + record.id)).json(), record);
  const stale = await call('asset-updates', { id, decision: 'approve' });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).diagnostics[0].code, 'ASSET_UPDATE_BASE_CONFLICT');
  assert.equal((await call('asset-updates', { id, decision: 'reject' })).status, 200);
  const targeted = await tool.execute({
    asset_id: asset.id, rationale: args.rationale, proposal: { columns: [{ ...asset.columns[0], notes: 'DDL note' }] },
    column_patch: [{ name: 'id', property: 'notes', before: null, after: 'DDL note' }], request_id: 'column-1',
  }, exec);
  assert.notEqual(targeted.id, id);
  const preflight = { id: targeted.id, decision: 'preflight' };
  assert.equal((await call('asset-updates', preflight, guest)).status, 403);
  const ready = await (await call('asset-updates', preflight)).json();
  assert.equal(ready.ok, true);
  assert.equal(ready.candidate.columns[0].notes, 'DDL note');
  assert.equal((await call('asset-updates', { id: targeted.id, decision: 'approve' })).status, 409);
  const body = { id: targeted.id, decision: 'replace', requestId: 'owner-1', rationale: 'Updated source',
    proposal: { description: 'Owner replacement' } };
  assert.equal((await call('asset-updates', { ...body, by: 'forged' })).status, 400);
  const replacement = await (await call('asset-updates', body)).json();
  assert.equal(replacement.replaces, targeted.id);
  assert.equal(replacement.proposer, 'dsh-owner');
  assert.deepEqual(await (await call('asset-updates', body)).json(), replacement);
  assert.equal((await (await call('asset-updates?id=' + targeted.id)).json()).status, 'superseded');
  const withdrawal = await (await call('asset-updates', { id: replacement.id, decision: 'withdraw' })).json();
  assert.equal(withdrawal.status, 'withdrawn');
  assert.equal(withdrawal.withdrawal.by, 'dsh-owner');
});

test('batch guard binds writes to a live child, checks every member and revokes on cancellation', async t => {
  const { root, mount, tools, home, shared, connection } = await setup(t);
  await mount().await();
  const { apply } = await import('../packages/semantic-fullpage/semantic-batch.mjs');
  const semanticInstance = root.get('semanticInstance');
  const preset = {};
  const scope = createScope(root, preset);
  t.after(() => scope.dispose());
  await scope.ctx.plugin({ name: 'test-builder', inject: ['semanticInstance', 'tools', 'systemPrompt'],
    apply: ctx => apply(ctx, { builder: true }) }).await();
  const agent = { session: { id: 'main', header: { cwd: home, id: 'main' } } };
  const controller = new AbortController();
  let tool;
  const started = Promise.withResolvers(), hooks = {};
  const ctx = {
    inject() {}, on: (name, hook) => { hooks[name] = hook; },
    semanticInstance, agentPresets: { composedPreset: () => 'semantic' },
    tools: { register: definition => { tool = definition; }, executable: (...args) => tools.executable(...args) },
    subagents: {
      resolveMaxDepth: () => 2,
      startActivation: async request => {
        started.resolve(request);
        return { childId: request.childId, name: 'orders' };
      },
    },
  };
  apply(ctx);
  const { sources, path } = ordersFixture(home);
  const folder = join(home, 'authorized');
  await mkdir(folder);
  for (const file of ['orders', 'private']) await writeFile(join(folder, file), await readFile(path));
  sources.configure({ kind: 'directory', path: folder });
  const [formal, other] = (await sources.list()).databases.map(db => db.id);
  const { databases: [{ id: short }, excluded] } = await tools.get('list_sqlite_databases').execute({}, { agent, signal: controller.signal });
  const run = (extra = {}) => tool.execute({ prompt: '订单', database_ids: [short, short], create: ['field'],
    asset_ids: ['sales.orders'], updates: ['field:allowed'], ...extra }, { agent, signal: controller.signal });
  await assert.rejects(run({ agentPreset: 'standard' }), /参数/u);
  await assert.rejects(run({ confirmed_facts: ['订单'] }), /参数/u);
  await assert.rejects(run({ files: ['../private.txt'] }), /文件/u);
  await assert.rejects(run({ prompt: '引用 r_' + '3'.repeat(12) }), /读取引用/u);
  await assert.rejects(run({ prompt: '引用 q_' + '3'.repeat(12) }), /查询引用/u);
  await assert.rejects(run({ prompt: '引用 c_' + 'a'.repeat(24) }), /候选引用/u);
  assert.equal((await run()).name, 'orders');
  const { childId, prompt } = await started.promise;
  assert.deepEqual(JSON.parse(prompt[0].text), { prompt: '订单', database_ids: [short, short],
    create: ['field'], asset_ids: ['sales.orders'], updates: ['field:allowed'] });
  await assert.rejects(run(), /正在/u);
  const child = { session: { id: childId, header: { id: childId, cwd: home, origin: 'subagent', parentSession: 'main' } } };
  bindScopeParent(child, preset);
  const denied = (name, args = {}) => tools.checkGuards({ agent: child, name, arguments: args, signal: controller.signal });
  const order = { id: 'sales.orders', database: 'sales', table_name: 'orders' };
  const update = { kind: 'field', operation: 'update', field_id: 'allowed' };
  assert.equal(denied('submit_asset_proposal', { asset: order, fields: [{}], metrics: [] }), undefined);
  assert.equal(denied('submit_field_proposal', update), undefined);
  assert.equal(denied('submit_proposal_batch', { entries: [update] }), undefined);
  assert.equal(denied('query_sqlite', { database_id: short }), undefined);
  assert.equal(denied('query_sqlite', { database_id: formal }), undefined);
  assert.equal(denied('get_sqlite_schema'), undefined);
  assert.ok(denied('get_sqlite_schema', { database_id: excluded.id }));
  assert.ok(denied('query_sqlite', { database_id: other }));
  assert.match(denied('query_sqlite', { database_id: 'orders' }).reason, /database_id.*完整/u);
  assert.match(denied('submit_asset_proposal', { asset_id: order.id }).reason, /更新目标/u);
  assert.match(denied('submit_domain_proposal', { operation: 'create' }).reason, /未授权创建.*domain/u);
  assert.ok(denied('submit_asset_proposal', { asset: { ...order, id: 'sales.private' } }));
  for (const name of ['validate_knowledge_candidate', 'submit_asset_proposal']) {
    assert.equal(denied(name, { asset: order, fields: [{}] }), undefined);
    assert.match(denied(name, { asset: order, fields: [{}], metrics: [{ id: 'other' }] }).reason, /未授权创建.*metric/u);
  }
  for (const name of ['validate_knowledge_candidate', 'submit_proposal_batch']) {
    assert.match(denied(name, { entries: [update, { ...update, field_id: 'other' }] }).reason, /超出建设批次范围/u);
    const missing = { kind: 'field', key: 'status', field_id: 'allowed' };
    assert.match(denied(name, { entries: [missing] }).reason, /status.*\/operation.*create.*update/u);
    const noTarget = { key: 'status', kind: 'field', operation: 'update', proposal: { description: '订单支付状态' } };
    assert.match(denied(name, { entries: [update, noTarget] }).reason, /status.*\/field_id.*目标/u);
  }
  assert.match(denied('submit_field_proposal', { operation: 'update' }).reason, /\/field_id.*目标/u);
  assert.match(denied('submit_asset_proposal', { proposal: {} }).reason, /\/asset_id.*目标/u);
  for (const name of ['create_goal', 'ask_user_question', 'subagent', 'summarize_semantic_changes', 'send_message',
    'withdraw_asset_update', 'spawn', 'bash', 'approve', 'list_sqlite_databases']) assert.ok(denied(name));
  // Run the actual plugin and scoped guards, narrowing the live handoff
  // between successful validation and submission.
  const scopeGrant = semanticInstance.batches.get(childId).scope;
  const events = [];
  root.provide('sessionQuery', { observeSession: async () => ({
    header: child.session.header, events, cursor: events.length - 1, inheritedEventCount: 0, [Symbol.dispose]() {},
  }) });
  const invoke = async (name, args) => {
    const tool = tools.executable(name, child);
    const seq = events.length;
    const data = { name, arguments: JSON.stringify(args), callId: 'scope-' + seq, step: seq, turn: 1 };
    events.push({ seq, type: 'tool/call', data });
    const exec = { agent: child, name, callId: data.callId, arguments: args, signal: controller.signal };
    assert.equal(tools.checkGuards(exec), undefined);
    const value = await tool.execute(args, exec);
    const message = { role: 'tool', source: { kind: 'tool', callId: data.callId }, toolCallId: data.callId,
      isError: false, content: tool.output.render(args, value) };
    events.push({ seq: events.length, type: 'tool/result', sourceEventSeqs: [seq], data: { step: seq, turn: 1, message, meta: tool.output.presentationMeta?.(args, value) } });
    return value;
  };
  const schema = await invoke('get_sqlite_schema', { table: 'orders', database_id: short });
  assert.equal(schema.relations[0].name, 'orders');
  const query = await invoke('query_sqlite', { sql: 'SELECT COUNT(*) FROM orders' });
  assert.equal(events.at(-1).data.meta.database_id, formal);
  const evidence = [{ source: 'query_log', query_ref: query.query_ref, detail: '行数' }];
  const acceptedQuery = await invoke('submit_field_proposal', { operation: 'create',
    field: { name: 'count_verified', semantic_type: 'measure' }, evidence, rationale: '核对计数' });
  const catalog = new KnowledgeStore(join(home, 'knowledge'));
  assert.equal(catalog.get('change', acceptedQuery.id).evidence[0].query.database_id, formal);
  scopeGrant.database_ids = [];
  assert.ok(denied('query_sqlite'));
  assert.ok(denied('get_sqlite_schema', { database_id: short }));
  const field = { name: 'item_code', semantic_type: 'identifier' };
  await assert.rejects(invoke('submit_field_proposal', { operation: 'create', field, rationale: '核实',
    evidence }), /QUERY_TOOL_UNAVAILABLE/u);
  const pack = { asset: { ...order, kind: 'table', source_system: 'sqlite',
    columns: [{ name: field.name, data_type: 'TEXT', field_id: '@item' }] }, fields: [{ ...field, id: '@item' }], kind: 'asset', operation: 'create' };
  const { candidate_ref } = await invoke('validate_knowledge_candidate', pack);
  assert.match(candidate_ref, /^c_/u);
  const { repair_ref } = await invoke('validate_knowledge_candidate', {
    ...pack, fields: [...pack.fields, { ...field, id: '@unused', name: 'extra_code' }],
  });
  assert.match(repair_ref, /^f_/u);
  const fix = { repair_ref, remove: ['@unused'] };
  assert.ok((await invoke('validate_knowledge_candidate', fix)).candidate_ref);
  scopeGrant.create = ['field', 'metric', 'domain'];
  assert.equal(denied('submit_metric_proposal', { operation: 'create' }), undefined);
  const { items } = await invoke('validate_knowledge_candidate', { entries: [
    { key: 'field', kind: 'field', operation: 'create', field },
    { key: 'domain', kind: 'domain', operation: 'create', domain: { title: '订单', summary: '订单口径', status: 'active', body: '按行计' } },
  ] });
  scopeGrant.create = [];
  await assert.rejects(invoke('validate_knowledge_candidate', fix), /CANDIDATE_SCOPE/u);
  await assert.rejects(invoke('submit_asset_proposal', { candidate_ref, rationale: '订单' }), /CANDIDATE_SCOPE/u);
  scopeGrant.create = ['field'];
  scopeGrant.asset_ids = ['sales.other'];
  await assert.rejects(invoke('submit_asset_proposal', { candidate_ref, rationale: '订单' }), /CANDIDATE_SCOPE/u);
  const result = await invoke('submit_proposal_batch', { batch_key: 'changed', entries: items.map(({ key, candidate_ref }) =>
    ({ key, candidate_ref, rationale: '核对权限' })) });
  assert.equal(result.items[0].status, 'pending');
  assert.equal(result.items[1].diagnostics[0].code, 'CANDIDATE_SCOPE');
  assert.ok(denied('submit_asset_proposal', { candidate_ref, asset_id: order.id, replaces: 'old' }));
  assert.equal(catalog.list('change').length, 2);
  seedDocument(join(home, 'knowledge'), 'field', discoveryField);
  scopeGrant.updates = ['field:' + discoveryField.id];
  const named = { operation: 'update', field_id: discoveryField.name, proposal: { description: '订单号' }, before: { description: null } };
  assert.ok(denied('submit_field_proposal', { ...named, field_id: '订单编号' }));
  const { read_ref } = await invoke('get_knowledge', { kind: 'field', id: discoveryField.name });
  const patch = { read_ref, proposal: named.proposal };
  const inspected = await invoke('validate_knowledge_candidate', patch);
  assert.ok(inspected.candidate_ref);
  scopeGrant.updates = [];
  assert.equal((await invoke('validate_knowledge_candidate', patch)).diagnostics[0].code, 'CANDIDATE_SCOPE');
  await assert.rejects(invoke('submit_field_proposal', { ...patch, rationale: '禁止' }), /CANDIDATE_SCOPE/u);
  await assert.rejects(invoke('submit_field_proposal', { candidate_ref: inspected.candidate_ref, rationale: '禁止' }), /CANDIDATE_SCOPE/u);
  scopeGrant.updates = ['field:' + discoveryField.id];
  const namedCheck = await invoke('validate_knowledge_candidate', { kind: 'field', ...named });
  assert.equal(namedCheck.document.id, discoveryField.id);
  const submit = { candidate_ref: namedCheck.candidate_ref, rationale: '核实字段身份' };
  assert.equal(denied('submit_field_proposal', submit), undefined);
  scopeGrant.updates = [];
  await assert.rejects(invoke('submit_field_proposal', submit), /CANDIDATE_SCOPE/u);
  scopeGrant.updates = ['field:' + discoveryField.id];
  const approvedScope = await invoke('submit_field_proposal', { ...named, rationale: '核实字段身份' });
  assert.equal(approvedScope.document_id, discoveryField.id);
  assert.equal(approvedScope.status, 'pending');
  const retryInput = { batch_key: 'scoped-name', entries: [
    { ...named, kind: 'field', key: 'pending', rationale: '核实原授权', proposal: { description: '订单标识' } },
  ] };
  const blocked = await invoke('submit_proposal_batch', retryInput);
  assert.ok(blocked.items[0].retryable);
  const ownerStore = new KnowledgeStore(join(home, 'knowledge'));
  ownerStore.reviewKnowledgeProposal('field', approvedScope.id, { by: 'owner' }, 'rejected');
  scopeGrant.updates = [];
  assert.ok(denied('submit_proposal_batch', retryInput));
  const retried = ownerStore.retryProposalBatchItem(blocked.id, 'pending').items[0];
  assert.equal(retried.diagnostics[0].code, 'CANDIDATE_SESSION_UNAVAILABLE');
  assert.equal(retried.changeId, undefined);
  const remove = { operation: 'delete', read_ref, rationale: '清理失效字段',
    evidence: [{ source: 'documentation', locator: 'orders.md', detail: '字段已撤销' }] };
  const proposeDelete = (batch_key, entry = remove) => invoke('submit_proposal_batch', { batch_key, entries: [entry] });
  assert.equal((await proposeDelete('outside')).items[0].diagnostics[0].code, 'CANDIDATE_SCOPE');
  scopeGrant.updates = ['field:' + discoveryField.id];
  assert.equal((await proposeDelete('unconfirmed', { ...remove, evidence: [{ source: 'user', detail: '作废' }] }))
    .items[0].diagnostics[0].code, 'USER_EVIDENCE_SCOPE');
  const allowedDeletion = (await proposeDelete('permitted')).items[0];
  assert.equal(allowedDeletion.status, 'pending', JSON.stringify(allowedDeletion));
  const reviewDeletion = (body, peer = connection.browserPeer) => shared.fetch(
    new Request('http://127.0.0.1/api/semantic-workbench.document-maintenance', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: allowedDeletion.changeId, ...body }),
    }), peer);
  const guest = connection.createPeer({ principal: { kind: 'guest' } });
  assert.equal((await reviewDeletion({ decision: 'approve' }, guest)).status, 403);
  assert.equal((await reviewDeletion({ decision: 'approve', automatic: true })).status, 400);
  assert.equal((await reviewDeletion({})).status, 404);
  assert.equal((await reviewDeletion({ decision: 'reject' })).status, 200);
  assert.equal((await reviewDeletion({ decision: 'approve' })).status, 409);
  await t.test('a handoff cannot supply user evidence even alongside documentation under automatic review', async () => {
    ownerStore.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
    scopeGrant.create = ['field', 'metric', 'domain'];
    const doc = { source: 'documentation', locator: 'orders.md', detail: '订单按行登记' };
    const user = { source: 'user', detail: '交接要求核实订单行数' };
    const mixed = { rationale: '核实订单', evidence: [doc, user] };
    const before = catalog.list('change');
    const noConfirmation = /USER_EVIDENCE_SCOPE .*\/evidence\/1\/source.*confirmed_facts.*实际来源.*未知/u;
    await assert.rejects(invoke('submit_metric_proposal', { operation: 'create', metric: atomic, ...mixed }),
      noConfirmation);
    scopeGrant.asset_ids = [order.id];
    scopeGrant.confirmed_facts = '  \t ';
    await assert.rejects(invoke('submit_asset_proposal', { candidate_ref, ...mixed }), noConfirmation);
    assert.deepEqual(catalog.list('change'), before);
    assert.equal(catalog.get('metric', atomic.id), undefined);
    assert.equal(catalog.get('asset', order.id), undefined);
    assert.deepEqual(catalog.list('field'), [discoveryField]);

    scopeGrant.updates = ['field:' + discoveryField.id];
    const submission = { batch_key: 'evidence', entries: [
      { key: 'read', ...patch, ...mixed },
      { key: 'domain', candidate_ref: items[1].candidate_ref, rationale: '按文档登记', evidence: [doc] },
      { key: 'direct', kind: 'metric', operation: 'create', metric: atomic, ...mixed },
    ] };
    const batch = await invoke('submit_proposal_batch', submission);
    const [read, card, direct] = batch.items;
    assert.deepEqual(batch.items.map(row => row.key), ['read', 'domain', 'direct']);
    for (const row of [read, direct]) {
      assert.equal(row.status, 'failed');
      assert.equal(row.retryable, false);
      assert.equal(row.changeId, undefined);
      assert.equal(row.diagnostics[0].code, 'USER_EVIDENCE_SCOPE');
      assert.equal(row.diagnostics[0].path, '/evidence/1/source');
    }
    assert.equal(card.status, 'automatic-applied');
    assert.ok(card.verification.verified);
    assert.deepEqual(catalog.get('change', card.changeId).evidence, [doc]);
    assert.equal(catalog.list('change').length, before.length + 1);
    assert.deepEqual(catalog.get('field', discoveryField.id), discoveryField);
  });
  child.session.header.parentSession = 'other';
  assert.ok(denied('submit_field_proposal', update));
  child.session.header.parentSession = 'main';
  let cancelled;
  ctx.agents = { get: id => id === childId && { cancel: cause => { cancelled = cause; } } };
  await hooks['agent/pre-step']({ agent: { id: 'main' }, signal: controller.signal, step: 1 }, async () => ({ kind: 'enter', messages: [] }));
  controller.abort();
  assert.equal(cancelled.kind, 'parent');
  assert.match(denied('get_knowledge').reason, /批次授权已失效/u);
  hooks['subagent/end']({ id: childId, parentSessionId: 'main', stopReason: 'aborted' });
  assert.ok(denied('submit_field_proposal', update));
  assert.equal(semanticInstance.batches.size, 0);
  assert.match(denied('get_knowledge').reason, /批次授权已失效/u);
  assert.ok(denied('list_knowledge'));
});
