import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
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
  field: { schema_version: '4.1', id, name, semantic_type: name === 'note' ? 'text' : 'identifier' } }));

function completeColumns([order, status]) {
  return [order, extra[0], status, extra[1]];
}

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
  writeFileSync(file, JSON.stringify(applied));
  await assert.rejects(detail(), /DUPLICATE_ID/u);
  writeFileSync(file, 'invalid: [');
  await assert.rejects(detail(), /YAML/u);
});
