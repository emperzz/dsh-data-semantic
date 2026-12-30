import { CatalogCore } from '../packages/semantic-core/src/catalog/store-core.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs, { mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { KnowledgeStore, validateCatalog } from 'dsh-semantic-core';
import { parse, stringify } from 'yaml';
import { seedDocument } from './support/seed-document.mjs';
import { isAssetUpdateProposal } from '../packages/semantic-core/src/changes/asset-update.ts';
import { assetProposalTool } from '../packages/semantic-plugin/src/asset-proposal-tool.ts';
import { knowledgeProposalTool } from '../packages/semantic-plugin/src/knowledge-proposal-tool.ts';
import { proposalBatchTool } from '../packages/semantic-plugin/src/proposal-batch-tool.ts';

const session = 'test-session';
const asset = {
  id: 'analytics.orders', database: 'analytics', kind: 'table',
  table_name: 'orders', source_system: 'mysql', columns: [{ name: 'id', data_type: 'bigint', field_id: '01K00000000000000000000002' }],
};
const field = { id: '01K00000000000000000000003', name: 'order_id', semantic_type: 'identifier' };
const update = { key: 'orders', kind: 'asset', operation: 'update', asset_id: asset.id,
  rationale: 'Confirmed by owner', before: { description: null }, proposal: { description: 'Order facts' } };
const creation = { key: 'field', kind: 'field', operation: 'create', field, rationale: 'Document ID' };
const lineField = { ...creation, field: { ...field, id: '01K00000000000000000000004', name: 'line_id' } };
const enabled = { enabled: true };
const exec = { agent: { session: { id: session } }, signal: new AbortController().signal };
const lines = { asset: { ...asset, id: 'analytics.lines', table_name: 'lines',
  columns: [...asset.columns, { name: 'order_id', data_type: 'bigint', field_id: field.id }] },
  fields: [field], metrics: [], rationale: 'Order lines' };

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'semantic-batch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  seedDocument(root, 'field', { ...field, id: asset.columns[0].field_id, name: 'id' });
  seedDocument(root, 'asset', asset);
  return { root, store };
}

// Alter the real file only after the corresponding atomic publication succeeds.
function afterChange(t, status, alter) {
  const publish = CatalogCore.prototype.publish;
  t.mock.method(CatalogCore.prototype, 'publish', function (write, operation) {
    publish.call(this, write, operation);
    if (write.kind !== 'change') return;
    const record = parse(write.text);
    if (record.status === status) alter(record, join(this.directory('change'), write.fileName));
  });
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

test('automatic submissions read one catalog per acceptance and approval, then one per tool receipt', async t => {
  const { store } = setup(t);
  store.saveAutoReviewPolicy(enabled, null, { by: 'owner', owner: true });
  const scans = t.mock.method(fs, 'readdirSync');
  syncBuiltinESMExports();
  t.after(() => { scans.mock.restore(); syncBuiltinESMExports(); });
  const counts = () => ['changes', 'assets', 'fields', 'metrics', 'domain'].map(name =>
    scans.mock.calls.filter(call => call.arguments[0] === join(store.catalogRoot, name)).length);
  const pack = await assetProposalTool(store).execute(lines, exec);
  assert.equal(pack.verification.verified, true);
  const single = counts();
  scans.mock.resetCalls();
  const batch = await proposalBatchTool(store).execute({ batch_key: 'read-once', entries: [update, lineField] }, exec);
  assert.deepEqual(batch.items.map(item => item.verification.verified), [true, true]);
  assert.deepEqual({ single, batch: counts() }, { single: [3, 3, 3, 3, 3], batch: [5, 5, 5, 5, 5] });
});

test('automatic joint approval notices a changed dependency after pending publication', t => {
  const { store, root } = setup(t);
  store.saveAutoReviewPolicy(enabled, null, { by: 'owner', owner: true });
  const dependency = store.get('field', asset.columns[0].field_id);
  afterChange(t, 'pending', () => {
    writeFileSync(join(root, 'fields', dependency.id + '.yaml'), stringify({ ...dependency, description: 'Modified' }));
  });
  const { record, diagnostics } = store.submitAssistantAssetImport({ ...lines, dshSessionId: session });
  assert.equal(diagnostics[0].code, 'ASSET_IMPORT_DEPENDENCY_CHANGED');
  assert.equal(record.status, 'pending');
  assert.deepEqual(store.list('change'), [record]);
  assert.equal(store.get('field', field.id), undefined);
  assert.equal(store.get('asset', 'analytics.lines'), undefined);
});

test('an overwritten settlement cannot verify itself, even when all approved documents match', async t => {
  const { store } = setup(t);
  store.saveAutoReviewPolicy(enabled, null, { by: 'owner', owner: true });
  afterChange(t, 'applied', (record, path) => {
    if (record.document.type === 'asset') writeFileSync(path, stringify({ ...record, rationale: 'Edited after settlement' }));
  });
  const submit = () => assetProposalTool(store).execute({ request_id: 'first', asset_id: asset.id, rationale: update.rationale,
    before: update.before, proposal: update.proposal }, exec);
  const submitBatch = () => proposalBatchTool(store).execute({ batch_key: 'overwritten', entries: [creation,
    { ...update, before: update.proposal, proposal: { description: 'New order facts' } }] }, exec);
  const single = await submit();
  const batch = await submitBatch();
  assert.equal(batch.items[0].verification.verified, true);
  for (const item of [single, batch.items[1]]) {
    assert.equal(item.status, 'automatic-applied', JSON.stringify(item.diagnostics));
    assert.equal(item.verification.verified, false);
    assert.equal(item.verification.read, 'receipt_mismatch');
    assert.equal(item.verification.approved[0].comparison, 'match');
  }
  assert.equal((await submit()).verification.read, 'receipt_mismatch');
  assert.equal((await submitBatch()).items[1].verification.read, 'receipt_mismatch');
  assert.equal(store.list('change').length, 3);
});

test('a reverted decision exposes the actual pending state and a receipt mismatch', async t => {
  const { store } = setup(t);
  store.saveAutoReviewPolicy(enabled, null, { by: 'owner', owner: true });
  afterChange(t, 'applied', ({ review, apply, ...pending }, path) => {
    writeFileSync(path, stringify({ ...pending, status: 'pending' }));
  });
  const receipt = await assetProposalTool(store).execute({ asset_id: asset.id, rationale: update.rationale,
    before: update.before, proposal: update.proposal }, exec);
  assert.equal(receipt.verification.status, 'pending');
  assert.equal(receipt.verification.verified, false);
  assert.equal(receipt.verification.read, 'receipt_mismatch');
  assert.equal(store.getAssetUpdate(receipt.id).status, 'pending');
});

test('an external approval replacing the pending proposal cannot verify itself', async t => {
  const { store, root } = setup(t);
  const policy = store.saveAutoReviewPolicy(enabled, null, { by: 'owner', owner: true });
  afterChange(t, 'pending', (pending, path) => {
    const at = new Date(Date.parse(pending.created_at) + 1).toISOString();
    const review = { at, by: 'semantic-auto-review', automatic: true, outcome: 'approved',
      policy: { version: policy.version, configured_by: 'owner', configured_at: policy.configuredAt } };
    seedDocument(root, 'field', pending.proposal);
    writeFileSync(path, stringify({ ...pending, status: 'applied',
      rationale: 'External decision', review, apply: { at, after: pending.proposal } }));
  });
  const single = await knowledgeProposalTool(store, 'field').execute({ operation: 'create', field, rationale: 'Order' }, exec);
  const batch = await proposalBatchTool(store).execute({ batch_key: 'substitution', entries: [lineField] }, exec);
  for (const item of [single, batch.items[0]]) {
    assert.equal(item.status, 'automatic-applied');
    assert.equal(item.verification.verified, false);
    assert.equal(item.verification.read, 'receipt_mismatch');
    assert.match(JSON.stringify(item.diagnostics), /AUTO_REVIEW_CONFLICT/);
  }
});

test('a damaged settlement in a partial batch preserves both the accepted ID and validation failure', async t => {
  const { store } = setup(t);
  store.saveAutoReviewPolicy(enabled, null, { by: 'owner', owner: true });
  afterChange(t, 'applied', (_, path) => writeFileSync(path, '['));
  const { items: [failed, accepted] } = await proposalBatchTool(store).execute({
    batch_key: 'partial', entries: [{ ...creation, key: 'bad', kind: 'unknown' }, creation],
  }, exec);
  assert.equal(failed.diagnostics[0].code, 'BATCH_ITEM_INVALID');
  assert.equal(accepted.status, 'automatic-applied');
  assert.equal(accepted.verification.id, accepted.changeId);
  assert.equal(accepted.verification.verified, false);
  assert.equal(accepted.verification.diagnostics[0].code, 'CATALOG_YAML');
  assert.deepEqual(store.get('field', field.id), field);
});

test('a newly settled retry also retains its ID if publication verification fails', async t => {
  const { store } = setup(t);
  const open = store.submitAssetUpdate({ ...update, assetId: asset.id, dshSessionId: session, proposer: 'assistant' });
  store.saveAutoReviewPolicy(enabled, null, { by: 'owner', owner: true });
  const submit = () => proposalBatchTool(store).execute({ batch_key: 'retry', entries: [update] }, exec);
  const first = await submit();
  assert.equal(first.items[0].retryable, true);
  store.rejectAssetUpdate(open.id, { by: 'owner' });
  afterChange(t, 'applied', (_, path) => writeFileSync(path, '['));
  const retry = await submit();
  assert.equal(retry.id, first.id);
  assert.equal(retry.items[0].status, 'automatic-applied');
  assert.equal(retry.items[0].verification.id, retry.items[0].changeId);
  assert.equal(retry.items[0].verification.diagnostics[0].code, 'CATALOG_YAML');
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
  const { store } = setup(t);
  store.saveAutoReviewPolicy(enabled, null, { by: 'owner', owner: true });
  afterChange(t, 'pending', (record, path) => {
    writeFileSync(path, stringify({ ...record, rationale: 'Edited externally' }));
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
