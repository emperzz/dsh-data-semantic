import assert from 'node:assert/strict';
import { renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { KnowledgeStore, validateCatalog } from 'dsh-semantic-core';
import { knowledgeDiscoveryTools } from '../packages/semantic-plugin/src/knowledge-discovery-tools.ts';
import { assetProposalTool } from '../packages/semantic-plugin/src/asset-proposal-tool.ts';
import { assetUpdateTool } from '../packages/semantic-plugin/src/asset-update-tool.ts';
import { proposalBatchTool } from '../packages/semantic-plugin/src/proposal-batch-tool.ts';
import { hostFixture } from './support/dev-host.mjs';
import { ordersFixture } from './support/orders-fixture.mjs';
import { seedDocument } from './support/seed-document.mjs';

function toolsFor(store) {
  const tools = [...knowledgeDiscoveryTools(store), assetProposalTool(store), assetUpdateTool(store), proposalBatchTool(store)];
  const context = { agent: { session: { id: 'maintenance' } }, signal: new AbortController().signal };
  return (name, args) => tools.find((tool) => tool.name === name).execute(args, context);
}

const asset_id = 'sales.orders';
const rationale = '核对源表组合主键和全部四列';
const grain_columns = [['order_id', 'line_no']];
const extra = [
  { name: 'line_no', data_type: 'INTEGER', field_id: '01K00000000000000000000003' },
  { name: 'note', data_type: 'TEXT', field_id: '01K00000000000000000000004' },
];
const entries = extra.map(({ field_id: id, name }) => ({ key: name, kind: 'field', operation: 'create',
  field: { id, name, semantic_type: name === 'note' ? 'text' : 'identifier' } }));

function completeColumns([order, status]) {
  return [order, extra[0], status, extra[1]];
}

test('column-only requests preflight, publish and replay after later edits without repeating columns', async t => {
  const { home } = await hostFixture(t);
  const { store, root } = ordersFixture(home);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const run = toolsFor(store);
  const before = store.get('asset', asset_id);
  const [order, status] = before.columns;
  const notes = '记录下单时的支付状态快照';
  const column_patch = [{ name: 'status', property: 'notes', before: null, after: notes }];
  const update = { kind: 'asset', operation: 'update', asset_id };
  const after = { ...before, columns: [order, { ...status, notes }] };
  const check = await run('validate_knowledge_candidate', { ...update, column_patch, include_candidate: true });
  assert.deepEqual(check.candidate, after);
  assert.deepEqual(store.list('change'), []);
  const reason = { rationale: '核对订单字典', evidence: [{ source: 'documentation', locator: 'orders §2' }] };
  const input = { asset_id, column_patch, ...reason, request_id: 'notes' };
  const first = await run('submit_asset_update', input);
  assert.equal(first.status, 'automatic-applied');
  const record = store.getAssetUpdate(first.id);
  assert.deepEqual(record.proposal_base, before);
  assert.deepEqual(record.proposal, { columns: after.columns });
  assert.deepEqual(record.column_patch, column_patch);
  assert.deepEqual(record.evidence, reason.evidence);
  assert.deepEqual(record.apply.after, after);

  const item = { ...update, key: 'correct', column_patch: [
    { name: 'status', property: 'notes', before: notes, after: null },
    { name: 'order_id', property: 'nullable', before: null, after: false },
  ] };
  const final = { ...before, columns: [{ ...order, nullable: false }, status] };
  const { items } = await run('validate_knowledge_candidate', { entries: [item], include_candidate: true });
  assert.deepEqual(items[0].candidate, final);
  assert.deepEqual(store.get('asset', asset_id), after);
  const batch = { batch_key: 'corrections', entries: [{ ...item, ...reason }] };
  const receipt = await run('submit_proposal_batch', batch);
  assert.equal(receipt.items[0].status, 'automatic-applied');
  assert.deepEqual(store.getAssetUpdate(receipt.items[0].changeId).apply.before, after);
  const replay = toolsFor(new KnowledgeStore(root));
  assert.deepEqual(await replay('submit_proposal_batch', batch), receipt);
  assert.deepEqual(await replay('submit_asset_update', input), first);
  await assert.rejects(replay('submit_asset_update', { ...input, column_patch: item.column_patch }), /ASSET_UPDATE_REQUEST_CONFLICT/);
  await assert.rejects(replay('submit_proposal_batch', { ...batch, entries: [{ ...batch.entries[0], evidence: [] }] }), /BATCH_REQUEST_CONFLICT/);
  assert.deepEqual(store.get('asset', asset_id), final);
  assert.equal(store.list('change').length, 2);
  assert.ok(validateCatalog(root).ok);
});

test('invalid column intents fail each item without accepting partial changes', async t => {
  const { home } = await hostFixture(t);
  const { store } = ordersFixture(home);
  const run = toolsFor(store);
  const before = store.get('asset', asset_id);
  const patch = { name: 'status', property: 'notes', before: null, after: '支付快照' };
  const entries = [
    [patch, { ...patch, name: 'missing' }],
    [{ ...patch, before: 'null' }],
    [patch, { ...patch, before: patch.after, after: '再次修改' }],
    [{ ...patch, property: 'name', before: 'status' }],
    [{ ...patch, property: 'unknown' }],
    [{ ...patch, property: 'field_id', before: before.columns[1].field_id, after: extra[0].field_id }],
    [{ ...patch, after: null }],
    [null],
    [],
  ].map((column_patch, index) => ({ kind: 'asset', operation: 'update', asset_id, column_patch, key: String(index) }));
  const { items } = await run('validate_knowledge_candidate', { entries });
  assert.ok(items.every(item => !item.ok && item.diagnostics.length));
  assert.ok(items[1].diagnostics.some(d => d.columnConflict?.before === 'null' && d.columnConflict.current === null));
  assert.ok(items[5].diagnostics.some(d => d.code === 'CATALOG_MISSING_FIELD' && d.path === '/columns/1/field_id'));
  assert.equal(items[6].diagnostics[0].code, 'ASSET_UPDATE_NO_CHANGE');
  const result = await run('submit_proposal_batch', { batch_key: 'invalid', entries: entries.map(e => ({ ...e, rationale })) });
  assert.ok(result.items.every(item => item.status === 'failed' && !item.changeId));
  assert.deepEqual(store.list('change'), []);
  assert.deepEqual(store.get('asset', asset_id), before);
});

for (const enabled of [false, true]) {
  test('orders update depends on published fields, auto review ' + enabled, async (t) => {
    const { home } = await hostFixture(t);
    const { store, root } = ordersFixture(home);
    if (enabled) store.saveAutoReviewPolicy({ enabled }, null, { by: 'owner', owner: true });
    const run = toolsFor(store);
    const read = async () => (await run('get_knowledge', { kind: 'asset', id: asset_id })).document;
    const before = await read();
    const proposal = { columns: completeColumns(before.columns), grain_columns };
    const update = { kind: 'asset', operation: 'update', asset_id, proposal };
    const preview = await run('validate_knowledge_candidate', { entries: [...entries, { ...update, key: 'table' }] });
    assert.deepEqual(preview.items.map(({ ok }) => ok), [true, true, false]);
    assert.deepEqual(store.list('change'), []);
    const batch = { batch_key: 'dependencies', entries: entries.map((entry) => ({ ...entry, rationale })) };
    const result = await run('submit_proposal_batch', batch);
    assert.deepEqual(await run('submit_proposal_batch', batch), result);
    for (const { changeId, key } of result.items) {
      const { change } = await run('get_knowledge_change', { id: changeId });
      assert.equal(change.document.id, entries.find((item) => item.key === key).field.id);
      assert.equal(change.status, enabled ? 'applied' : 'pending');
      if (enabled) assert.deepEqual(store.get('field', change.document.id), change.apply.after);
    }
    const check = await run('validate_knowledge_candidate', update);
    assert.equal(check.ok, enabled, JSON.stringify(check));
    if (!enabled) {
      assert.equal((await run('list_pending_changes', { kind: 'field' })).changes.length, 2);
      assert.deepEqual(await read(), before);
      assert.equal(store.list('change').length, 2);
      return;
    }
    const input = { asset_id, proposal, rationale, request_id: 'complete-columns' };
    const receipt = await run('submit_asset_update', input);
    assert.equal(receipt.status, 'automatic-applied');
    assert.deepEqual(await run('submit_asset_update', input), receipt);
    const { change } = await run('get_knowledge_change', { id: receipt.id });
    assert.deepEqual(change.apply.before, before);
    assert.deepEqual(change.apply.after, await read());
    assert.deepEqual(await read(), { ...before, ...proposal });
    assert.equal(store.list('change').length, 3);
    assert.ok(validateCatalog(root).ok);
  });
}

test('all dependencies published, create once and inspect pending by target, reject duplicate and broken records', async (t) => {
  const { home } = await hostFixture(t);
  const { store: original } = ordersFixture(home);
  const root = join(home, 'reuse');
  const store = new KnowledgeStore(root);
  const run = toolsFor(store);
  for (const field of [...original.list('field'), ...entries.map(({ field }) => field)]) seedDocument(root, 'field', field);
  const baseline = original.get('asset', asset_id);
  const asset = { ...baseline, columns: completeColumns(baseline.columns), grain_columns };
  assert.ok((await run('validate_knowledge_candidate', { kind: 'asset', operation: 'create', asset })).ok);
  const { id } = await run('submit_asset_creation', { asset, rationale });
  const pending = await run('list_pending_changes', { kind: 'asset', document_id: asset_id });
  assert.deepEqual(pending.changes.map((item) => item.id), [id]);
  const detail = () => run('get_knowledge_change', { id });
  assert.deepEqual((await detail()).candidate, asset);
  assert.equal(store.list('change').length, 1);
  const applied = store.approveAssetCreation(id, { by: 'owner' });
  assert.deepEqual((await detail()).change.apply.after, store.get('asset', asset_id));
  assert.deepEqual(applied.apply.after, asset);
  assert.ok(validateCatalog(root).ok);
  const file = join(root, 'changes', id + '.yml');
  const list = () => run('list_pending_changes', { status: 'open' });
  const get = () => run('get_knowledge', { kind: 'asset', id: asset_id });
  writeFileSync(file, JSON.stringify(applied));
  await assert.rejects(detail(), /DUPLICATE_ID/u);
  await assert.rejects(list(), /DUPLICATE_ID/u);
  await assert.rejects(get(), /DUPLICATE_ID/u);
  writeFileSync(file, 'invalid: [');
  await assert.rejects(detail(), /YAML/u);
  await assert.rejects(list(), /YAML/u);
  await assert.rejects(get(), /YAML/u);
  renameSync(join(root, 'changes'), join(root, 'saved'));
  writeFileSync(join(root, 'changes'), 'broken directory');
  await assert.rejects(list(), /STORAGE_DIRECTORY/u);
  await assert.rejects(get(), /STORAGE_DIRECTORY/u);
});

test('open changes page filtered records once, with stable ties, explicit totals and stale cursor errors', async (t) => {
  const { home } = await hostFixture(t);
  const root = join(home, 'pages');
  const store = new KnowledgeStore(root);
  const run = toolsFor(store);
  const list = (args) => run('list_pending_changes', args);
  const sample = store.submitKnowledgeProposal({ kind: 'field', operation: 'create', document: entries[0].field,
    rationale, dshSessionId: 'first', proposer: 'assistant' });
  const file = (id) => join(root, 'changes', id + '.yaml');
  const put = (record) => writeFileSync(file(record.id), JSON.stringify(record));
  const rows = Array.from({ length: 54 }, (_, index) => {
    const id = '01K'.padEnd(23, '0') + String(index).padStart(3, '0');
    return { ...sample, id, document: { type: 'field', id }, proposal: { ...sample.proposal, id, name: 'field_' + index },
      created_at: '2024-01-01T00:00:00.000Z' };
  });
  for (const row of rows) put(row);
  const args = { kind: 'field' };
  const first = await list(args);
  assert.deepEqual(first, await list({ ...args, status: 'pending', limit: 20 }));
  assert.equal(first.total, 55);
  assert.equal(first.changes.length, 20);
  assert.equal(first.truncated, true);
  assert.ok(first.next_cursor);
  const second = await list({ ...args, limit: 50, cursor: first.next_cursor });
  assert.equal(second.total, 55);
  assert.equal(second.truncated, false);
  assert.equal(second.next_cursor, null);
  assert.deepEqual([...first.changes, ...second.changes].map(({ id }) => id), [sample.id, ...rows.map(({ id }) => id)]);
  const last = rows.at(-1);
  const filtered = await list({ document_id: last.document.id, status: 'open', limit: 1 });
  assert.deepEqual(filtered.changes.map(({ id }) => id), [last.id]);
  assert.equal(filtered.total, 1);
  assert.equal(filtered.truncated, false);
  const page = await list({ ...args, status: 'open', limit: 50 });
  const cursor = page.next_cursor;
  assert.equal(page.changes.length, 50);
  const resume = () => list({ ...args, status: 'open', cursor });
  for (const change of [{ kind: 'domain' }, { status: 'pending' }, { document_id: last.id },
    { cursor: '' }, { cursor: 20 }, { cursor: '1' }, { cursor: cursor + 'x' }, { cursor: cursor.replace(/^\d+/u, '2') }]) {
    await assert.rejects(list({ ...args, status: 'open', cursor, ...change }), /cursor/u);
  }
  for (const limit of [0, 51, 2.5]) await assert.rejects(list({ limit }), /limit/u);
  await assert.rejects(list({ status: 'applied' }), /status/u);
  put({ ...last, rationale: 'Changed outside the workbench' });
  await assert.rejects(resume(), /cursor/u);
  unlinkSync(file(last.id));
  await assert.rejects(resume(), /cursor/u);
  const reduced = await list({ ...args, status: 'open' });
  put(last);
  await assert.rejects(list({ ...args, status: 'open', cursor: reduced.next_cursor }), /cursor/u);
  const domain = { id: sample.id, status: 'active', title: 'Rule', summary: 'Rule summary', body: 'Details' };
  store.submitKnowledgeProposal({ kind: 'domain', operation: 'create', document: domain,
    rationale, dshSessionId: 'other', proposer: 'assistant' });
  assert.equal((await resume()).changes.length, 5);
  put({ ...last, status: 'applying', review: { outcome: 'approved', at: last.created_at, by: 'owner' },
    apply: { at: last.created_at, after: last.proposal } });
  await assert.rejects(resume(), /cursor/u);
  assert.equal((await list(args)).total, 54);
  const mixed = await list({ ...args, status: 'open', limit: 50 });
  assert.equal(mixed.total, 55);
  assert.equal(mixed.truncated, true);
  assert.ok(mixed.changes.every(change => change.status === 'pending'));
  const tail = await list({ ...args, status: 'open', cursor: mixed.next_cursor });
  assert.equal(tail.changes.at(-1).status, 'applying');
  assert.equal(tail.changes.at(-1).id, last.id);
  assert.deepEqual((await list({ status: 'applying' })).changes.map(({ id }) => id), [last.id]);
});

test('batch preflight allocates reusable IDs and keeps invalid members independent on replay', async t => {
  const { home } = await hostFixture(t);
  const { store, root } = ordersFixture(home);
  const run = toolsFor(store);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const drafts = entries.map(({ field: { id, ...field }, ...entry }) =>
    ({ ...entry, field: { ...field, aliases: { item: '0012' } } }));
  const input = [
    ...drafts,
    { key: 'card', kind: 'domain', operation: 'create',
      domain: { title: '订单', summary: '说明', body: '按订单键识别', status: 'active' } },
    { key: 'count', kind: 'metric', operation: 'create',
      metric: { name: '行数', type: 'atomic', calculation: { type: 'aggregate', expression: { function_id: 'count_rows', operands: [] } } } },
    { ...drafts[0], key: 'bad', field: { ...drafts[0].field, id: 12 } },
  ];
  const { items } = await run('validate_knowledge_candidate', { entries: input, include_candidate: true });
  assert.deepEqual(items.map(x => x.ok), [true, true, true, true, false]);
  assert.ok(items[4].diagnostics.some(d => d.path === '/id'));
  assert.equal(new Set(items.slice(0, 4).map(x => x.document.id)).size, 4);
  for (const { candidate, document } of items.slice(0, 4)) {
    assert.match(document.id, /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/u);
    assert.equal(candidate.id, document.id);
  }
  assert.deepEqual(items[0].candidate.aliases, ['0012']);
  assert.deepEqual(store.list('change'), []);
  const batch = { batch_key: 'generated', entries: [
    ...drafts.map((entry, i) => ({ ...entry, field: { ...entry.field, id: items[i].document.id }, rationale })),
    { ...input[2], domain: items[2].candidate },
    { ...input[3], rationale },
  ] };
  const receipt = await run('submit_proposal_batch', batch);
  assert.deepEqual(receipt.items.map(x => x.status), ['automatic-applied', 'automatic-applied', 'failed', 'failed']);
  assert.equal(receipt.items[2].diagnostics[0].path, '/rationale');
  assert.ok(receipt.items[3].diagnostics.some(d => d.path === '/id'));
  assert.deepEqual(await run('submit_proposal_batch', batch), receipt);
  assert.equal(store.list('change').length, 2);
  for (const { candidate } of items.slice(0, 2)) assert.deepEqual(store.get('field', candidate.id), candidate);
  const equivalent = structuredClone(batch);
  equivalent.entries[0].field.aliases = ['0012'];
  assert.deepEqual(await run('submit_proposal_batch', equivalent), receipt);
  equivalent.entries[0].field.aliases = ['12'];
  await assert.rejects(run('submit_proposal_batch', equivalent), /BATCH_REQUEST_CONFLICT/u);
  const corrected = structuredClone(batch);
  corrected.entries[2].rationale = rationale;
  await assert.rejects(run('submit_proposal_batch', corrected), /BATCH_REQUEST_CONFLICT/u);
  const columns = completeColumns(store.get('asset', asset_id).columns).map(col => {
    const field = items.slice(0, 2).find(item => item.key === col.name);
    return field ? { ...col, field_id: field.document.id } : col;
  });
  const update = await run('submit_asset_update', { asset_id, proposal: { columns, grain_columns }, rationale });
  assert.equal(update.status, 'automatic-applied');
  assert.deepEqual(store.get('asset', asset_id).grain_columns, grain_columns);
  assert.ok(validateCatalog(root).ok);
});
