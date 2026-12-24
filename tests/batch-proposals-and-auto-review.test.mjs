import { CatalogCore } from '../packages/semantic-core/src/catalog/store-core.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { KnowledgeStore, validateCatalog } from 'dsh-semantic-core';
import { parse, stringify } from 'yaml';
import { seedDocument } from './support/seed-document.mjs';
import { isAssetUpdateProposal } from '../packages/semantic-core/src/changes/asset-update.ts';

const session = 'test-session';
const asset = {
  id: 'analytics.orders', database: 'analytics', kind: 'table',
  table_name: 'orders', source_system: 'mysql', columns: [{ name: 'id', data_type: 'bigint', field_id: '01K00000000000000000000002' }],
};
const field = { id: '01K00000000000000000000003', name: 'order_id', semantic_type: 'identifier' };
const update = { key: 'orders', kind: 'asset', operation: 'update', asset_id: asset.id,
  rationale: 'Confirmed by owner', before: { description: null }, proposal: { description: 'Order facts' } };
const creation = { key: 'field', kind: 'field', operation: 'create', field, rationale: 'Document ID' };
const enabled = { enabled: true };

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'semantic-batch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  seedDocument(root, 'field', { ...field, id: asset.columns[0].field_id, name: 'id' });
  seedDocument(root, 'asset', asset);
  return { root, store };
}

test('batch binds the session, stable keys and input across restarts and retries only failed items', (t) => {
  const { root, store } = setup(t);
  const open = store.submitAssetUpdate({ assetId: asset.id, dshSessionId: session, proposer: 'assistant',
    before: { description: null }, proposal: { description: 'Other request' }, rationale: 'Other request' });
  const invalid = { ...update, key: 'invalid', review: { by: 'owner' } };
  const first = store.submitProposalBatch(session, 'batch-1', [creation, update, invalid]);
  assert.deepEqual(first.items.map(({ status, retryable }) => [status, retryable]),
    [['pending', false], ['failed', true], ['failed', false]]);
  assert.equal(first.items[1].diagnostics[0].code, 'ASSET_UPDATE_PENDING');
  const restarted = new KnowledgeStore(root);
  assert.deepEqual(restarted.getProposalBatch(first.id), first);
  assert.throws(() => restarted.submitProposalBatch(session, 'batch-1', [creation, invalid, { ...update, rationale: 'Different' }]),
    (error) => error.diagnostics[0].code === 'BATCH_REQUEST_CONFLICT');
  assert.throws(() => restarted.submitProposalBatch(session, 'duplicate', [update, update]),
    (error) => error.diagnostics[0].code === 'BATCH_METADATA');
  restarted.rejectAssetUpdate(open.id, { by: 'owner' });
  const retried = restarted.retryProposalBatchItem(first.id, update.key);
  assert.equal(retried.items[1].status, 'pending');
  const repeated = restarted.submitProposalBatch(session, 'batch-1', [{ ...update }, invalid, creation]);
  assert.deepEqual(repeated, retried);
  assert.equal(repeated.items[0].changeId, first.items[0].changeId);
  assert.equal(restarted.listWorkbenchChanges().length, 3);
  assert.notEqual(restarted.submitProposalBatch('another-session', 'batch-1', [creation]).id, first.id);
});

test('owner policy is opt-in, approves creations and updates globally, and preserves the decided version', (t) => {
  const { root, store } = setup(t);
  const other = { ...asset, id: 'analytics.returns', table_name: 'returns' };
  const third = { ...asset, id: 'analytics.items', table_name: 'items' };
  seedDocument(root, 'asset', other);
  seedDocument(root, 'asset', third);
  const original = store.getAutoReviewPolicy();
  assert.equal(original.enabled, false);
  const pending = store.submitProposalBatch(session, 'disabled', [{ ...update, asset_id: third.id }]);
  assert.equal(pending.items[0].status, 'pending');
  const policy = store.saveAutoReviewPolicy(enabled, original.version, { by: 'owner', owner: true });
  assert.throws(() => store.saveAutoReviewPolicy(enabled, original.version, { by: 'owner', owner: true }),
    (error) => error.diagnostics[0].code === 'AUTO_REVIEW_POLICY_CONFLICT');
  assert.deepEqual(store.submitProposalBatch(session, 'disabled', [{ ...update, asset_id: third.id }]), pending);
  const newAsset = { ...asset, id: 'analytics.new_orders', table_name: 'new_orders',
    columns: [{ ...asset.columns[0], field_id: field.id }] }; // The preceding item publishes this binding.
  const result = store.submitProposalBatch(session, 'enabled', [update, creation,
    { key: 'new-asset', kind: 'asset', operation: 'create', asset: newAsset, rationale: 'Create asset' },
    { ...update, key: 'other', asset_id: other.id }]);
  assert.deepEqual(result.items.map(({ status }) => status), Array(4).fill('automatic-applied'), JSON.stringify(result.items));
  assert.deepEqual(store.get('asset', newAsset.id), newAsset);
  assert.deepEqual(store.get('field', field.id), field);
  const applied = store.getAssetUpdate(result.items[0].changeId);
  assert.equal(applied.review.automatic, true);
  assert.equal(applied.review.policy.version, policy.version);
  assert.equal(applied.review.policy.configured_by, 'owner');
  assert.deepEqual(applied.apply.before, asset);
  assert.equal(applied.apply.after.description, update.proposal.description);
  const outside = store.submitProposalBatch(session, 'outside-dimension', [
    { ...update, before: { description: update.proposal.description, display_name: null }, proposal: { description: 'More facts', display_name: 'Orders' } },
  ]);
  assert.equal(outside.items[0].status, 'automatic-applied');
  store.saveAutoReviewPolicy({ ...enabled, enabled: false }, policy.version, { by: 'owner', owner: true });
  const stopped = store.submitProposalBatch(session, 'stopped', [{ ...update, before: { description: 'More facts' }, proposal: { description: 'New order facts' } }]);
  assert.equal(stopped.items[0].status, 'pending', JSON.stringify(stopped.items));
  assert.equal(store.getProposalBatch(result.id).items[0].status, 'automatic-applied');
  assert.equal(store.getAssetUpdate(applied.id).review.policy.version, policy.version);
  assert.equal(validateCatalog(root).ok, true);
});

test('scoped settings cannot enable or overwrite the global policy', (t) => {
  const { root, store } = setup(t);
  const path = join(root, '.auto-review.json');
  const saved = store.saveAutoReviewPolicy(enabled, null, { by: 'owner', owner: true });
  const scoped = JSON.stringify({ ...saved, operation: 'update', assetIds: [asset.id], dimensions: ['description'] });
  writeFileSync(path, scoped);
  const invalid = (error) => error.diagnostics[0].code === 'STORAGE_AUTO_REVIEW_POLICY';
  assert.throws(() => store.getAutoReviewPolicy(), invalid);
  assert.throws(() => store.saveAutoReviewPolicy(enabled, saved.version, { by: 'owner', owner: true }), invalid);
  const { record, diagnostics } = store.submitAssistantAssetUpdate({ ...update, assetId: asset.id, dshSessionId: session });
  assert.equal(record.status, 'pending');
  assert.equal(diagnostics[0].code, 'STORAGE_AUTO_REVIEW_POLICY');
  assert.equal(readFileSync(path, 'utf8'), scoped);
  rmSync(path);
  assert.deepEqual(store.getAutoReviewPolicy(), { enabled: false, version: null });
});

test('a new assistant replacement is reviewed without re-evaluating the replaced proposal', (t) => {
  const { store } = setup(t);
  const input = { assetId: asset.id, dshSessionId: session, before: { description: null }, proposal: update.proposal, rationale: update.rationale };
  const { record: prior } = store.submitAssistantAssetUpdate(input);
  store.saveAutoReviewPolicy(enabled, null, { by: 'owner', owner: true });
  const replacement = { ...input, requestId: 'replacement', replaces: prior.id, proposal: { description: 'Corrected order facts' } };
  const { record } = store.submitAssistantAssetUpdate(replacement);
  assert.equal(record.status, 'applied');
  assert.equal(record.review.automatic, true);
  assert.equal(store.getAssetUpdate(prior.id).status, 'superseded');
  assert.deepEqual(store.submitAssistantAssetUpdate(replacement).record, record);
});

test('automatic review stops if the published proposal changed after submission', (t) => {
  const { store, root } = setup(t);
  store.saveAutoReviewPolicy(enabled, null, { by: 'owner', owner: true });
  const publish = CatalogCore.prototype.publish;
  t.mock.method(CatalogCore.prototype, 'publish', function (write, operation) {
    publish.call(this, write, operation);
    if (write.kind === 'change' && operation === 'create') {
      writeFileSync(join(root, 'changes', write.fileName), stringify({ ...parse(write.text), rationale: 'Edited externally' }));
    }
  });
  const result = store.submitAssistantAssetUpdate({ assetId: asset.id, dshSessionId: session,
    before: { description: null }, proposal: update.proposal, rationale: update.rationale });
  assert.equal(result.diagnostics[0].code, 'AUTO_REVIEW_CONFLICT');
  assert.equal(result.record.status, 'pending');
  assert.equal(result.record.rationale, 'Edited externally');
  assert.deepEqual(store.get('asset', asset.id), asset);
});

test('failed automatic publication returns the stored intent and retries keep its decision', (t) => {
  const { store } = setup(t);
  store.saveAutoReviewPolicy(enabled, null, { by: 'owner', owner: true });
  const input = { assetId: asset.id, dshSessionId: session, requestId: 'intent', before: { description: null }, proposal: update.proposal, rationale: update.rationale };
  const publish = CatalogCore.prototype.publish;
  const intercept = t.mock.method(CatalogCore.prototype, 'publish', function (write, operation) {
    if (write.kind === 'asset') throw new Error('publication interrupted');
    return publish.call(this, write, operation);
  });
  const { record, diagnostics } = store.submitAssistantAssetUpdate(input);
  intercept.mock.restore();
  assert.equal(record.status, 'applying');
  assert.ok(diagnostics.length);
  assert.deepEqual(store.getAssetUpdate(record.id), record);
  assert.deepEqual(store.submitAssistantAssetUpdate(input).record, record);
  const settled = store.approveAssetUpdate(record.id, { by: 'owner' });
  assert.deepEqual(settled.review, record.review);
  assert.deepEqual(store.submitAssistantAssetUpdate(input).record, settled);
});

function interruptBatch(root, stage) {
  const crashed = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import { basename, dirname } from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    import { KnowledgeStore } from 'dsh-semantic-core';
    const [root, stage, input] = process.argv.slice(1);
    const rename = fs.renameSync;
    let assetPublished = false;
    fs.renameSync = (from, to) => {
      const kind = basename(dirname(to));
      if ((stage === 'receipt' && kind === '.proposal-batches') ||
          (stage === 'before-asset' && kind === 'assets') ||
          (stage === 'before-settlement' && kind === 'changes' && assetPublished)) process.exit(42);
      rename(from, to);
      if (kind === 'assets') assetPublished = true;
    };
    syncBuiltinESMExports();
    new KnowledgeStore(root).submitProposalBatch('test-session', 'interrupted', [JSON.parse(input)]);
  `, root, stage, JSON.stringify(update)], { encoding: 'utf8' });
  assert.equal(crashed.status, 42, crashed.stderr);
  rmdirSync(join(root, '.write-lock'));
}

test('a published proposal without its receipt is recovered without re-evaluating it against a later policy', (t) => {
  const { root, store } = setup(t);
  interruptBatch(root, 'receipt');
  const [original] = store.listWorkbenchChanges().filter(isAssetUpdateProposal);
  store.saveAutoReviewPolicy(enabled, null, { by: 'owner', owner: true });
  const batch = store.submitProposalBatch(session, 'interrupted', [update]);
  assert.equal(batch.items[0].status, 'pending');
  assert.equal(batch.items[0].changeId, original.id);
  assert.deepEqual(store.listWorkbenchChanges().filter(isAssetUpdateProposal), [original]);
  assert.deepEqual(store.get('asset', asset.id), asset);
});

for (const stage of ['before-asset', 'before-settlement']) {
  test(`automatic approval interrupted at ${stage} retains its original decision after disabling the policy`, (t) => {
    const { root, store } = setup(t);
    const policy = store.saveAutoReviewPolicy(enabled, null, { by: 'owner', owner: true });
    interruptBatch(root, stage);
    const [batch] = store.listProposalBatches();
    const [item] = batch.items;
    assert.equal(item.status, 'applying');
    assert.equal(item.retryable, false);
    const original = store.getAssetUpdate(item.changeId);
    assert.equal(original.review.policy.version, policy.version);
    store.saveAutoReviewPolicy({ ...enabled, enabled: false }, policy.version, { by: 'owner', owner: true });
    assert.equal(store.submitProposalBatch(session, 'interrupted', [update]).items[0].status, 'applying');
    const applied = store.approveAssetUpdate(item.changeId, { by: 'different owner', note: 'Resume' });
    assert.deepEqual(applied.review, original.review);
    assert.deepEqual(applied.apply, original.apply);
    assert.deepEqual(store.approveAssetUpdate(item.changeId, { by: 'different owner' }), applied);
    assert.equal(store.getProposalBatch(batch.id).items[0].status, 'automatic-applied');
    assert.equal(store.listWorkbenchChanges().filter(isAssetUpdateProposal).length, 1);
    assert.equal(validateCatalog(root).ok, true);
  });
}

test('targeted columns apply, no-ops are refused and previously accepted proposals stay pending', (t) => {
  const { store } = setup(t);
  const before = store.submitProposalBatch(session, 'previously-accepted', [update]);
  const policy = store.saveAutoReviewPolicy(enabled, null, { by: 'owner', owner: true });
  assert.deepEqual(store.submitProposalBatch(session, 'previously-accepted', [update]), before);
  store.approveAssetUpdate(before.items[0].changeId, { by: 'owner' });
  assert.throws(() => store.submitAssistantAssetUpdate({ dshSessionId: session, assetId: asset.id,
    rationale: update.rationale, before: { description: update.proposal.description }, proposal: update.proposal, requestId: 'no-op' }),
    error => error.diagnostics[0].code === 'ASSET_UPDATE_NO_CHANGE');
  assert.equal(store.list('change').length, 1);
  const targeted = store.submitAssistantAssetUpdate({ dshSessionId: session, assetId: asset.id,
    rationale: update.rationale, proposal: { columns: [{ ...asset.columns[0], notes: 'New DDL notes' }] },
    columnPatch: [{ name: 'id', property: 'notes', before: null, after: 'New DDL notes' }] });
  assert.equal(targeted.record.status, 'applied');
  assert.equal(targeted.record.apply.after.columns[0].notes, 'New DDL notes');
  assert.equal(store.getAutoReviewPolicy().version, policy.version);
});

test('batch normalizes JSON equally on first submission and replay, and can retry a missing reference', (t) => {
  const { root, store } = setup(t);
  const related = { id: '01K00000000000000000000004', title: 'Related card',
    summary: 'Related context', status: 'active', body: 'Related context' };
  const subject = { ...related, id: '01K00000000000000000000005', title: 'Subject card', related_cards: [related.id] };
  const entries = [
    { key: 'domain', kind: 'domain', operation: 'create', domain: subject, rationale: 'Link to related context' },
    { ...update, proposal: { description: -0 } },
  ];
  const batch = store.submitProposalBatch(session, 'normalize', entries);
  assert.equal(batch.items[0].diagnostics[0].code, 'DOMAIN_UNKNOWN_RELATED_CARD');
  assert.equal(batch.items[0].retryable, true);
  assert.equal(batch.items[1].retryable, false);
  const restarted = new KnowledgeStore(root);
  assert.deepEqual(restarted.submitProposalBatch(session, 'normalize', entries), batch);
  seedDocument(root, 'domain', related);
  assert.equal(restarted.retryProposalBatchItem(batch.id, 'domain').items[0].status, 'pending');
});
