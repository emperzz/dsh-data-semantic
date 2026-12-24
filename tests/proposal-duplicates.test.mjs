import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { KnowledgeStore, validateCatalog } from 'dsh-semantic-core';
import { CatalogCore } from '../packages/semantic-core/src/catalog/store-core.ts';
import { knowledgeDiscoveryTools } from '../packages/semantic-plugin/src/knowledge-discovery-tools.ts';
import { knowledgeProposalTool } from '../packages/semantic-plugin/src/knowledge-proposal-tool.ts';
import { metricProposalTool } from '../packages/semantic-plugin/src/metric-proposal-tool.ts';
import { assetUpdateTool } from '../packages/semantic-plugin/src/asset-update-tool.ts';
import { assetProposalTool } from '../packages/semantic-plugin/src/asset-proposal-tool.ts';
import { assetImportTool } from '../packages/semantic-plugin/src/asset-import-tool.ts';
import { proposalBatchTool } from '../packages/semantic-plugin/src/proposal-batch-tool.ts';
import { ordersFixture } from './support/orders-fixture.mjs';
import { atomic, id } from './support/metric-discovery.mjs';
import { seedDocument } from './support/seed-document.mjs';

const owner = { by: 'owner', owner: true };
const rationale = '合成订单样例';
const evidence = [{ source: 'documentation', locator: 'fixture §1' }];
const domain = { title: '退款', summary: '入账', status: 'active', body: '审核通过后入账' };
const field = { name: 'refund_status', semantic_type: 'text' };
const asset_id = 'sales.orders';
const preview = 'validate_knowledge_candidate';

function setup(t, automatic = false) {
  const home = mkdtempSync(join(tmpdir(), 'semantic-duplicates-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const { store, root } = ordersFixture(home);
  if (automatic) store.saveAutoReviewPolicy({ enabled: true }, null, owner);
  const tools = [...knowledgeDiscoveryTools(store), knowledgeProposalTool(store, 'domain'), knowledgeProposalTool(store, 'field'),
    metricProposalTool(store), assetUpdateTool(store), assetProposalTool(store), assetImportTool(store), proposalBatchTool(store)];
  const run = (name, input, session = 'session-a') => tools.find(tool => tool.name === name).execute(input,
    { agent: { session: { id: session } }, signal: new AbortController().signal });
  return { store, root, run };
}

test('original request replays, a fresh key cannot leave a second pending asset update', async t => {
  const { store, root, run } = setup(t, true);
  const proposal = { description: '按订单号和行号区分明细' };
  const input = { asset_id, before: { description: null }, proposal, rationale, evidence, request_id: 'first' };
  const first = await run('submit_asset_update', input);
  assert.equal(first.status, 'automatic-applied');
  const file = join(root, 'changes', first.id + '.yaml');
  const original = readFileSync(file);
  assert.deepEqual(await run('submit_asset_update', input), first);
  await assert.rejects(run('submit_asset_update', { ...input, rationale: 'other' }), /ASSET_UPDATE_REQUEST_CONFLICT/);
  const check = await run(preview, { kind: 'asset', operation: 'update', asset_id, before: proposal, proposal });
  const next = await run('submit_asset_update', { ...input, before: proposal, request_id: 'next' }).catch(error => error.message);
  assert.deepEqual([check.ok, store.list('change').length], [false, 1], JSON.stringify({ check, next }));
  assert.match(next, /ASSET_UPDATE_NO_CHANGE/);
  assert.equal(check.diagnostics[0].code, 'ASSET_UPDATE_NO_CHANGE');
  assert.deepEqual(readFileSync(file), original);
  assert.deepEqual(store.getAssetUpdate(first.id).apply.after, store.get('asset', asset_id));
  assert.deepEqual(store.getAssetUpdate(first.id).evidence, evidence);
});

for (const [kind, document, automatic] of [['domain', domain, true], ['field', field, false]]) {
  test(kind + ' allocated IDs cannot duplicate the same definition across sessions', async t => {
    const { store, root, run } = setup(t, automatic);
    const name = 'submit_' + kind + '_proposal';
    const input = { operation: 'create', [kind]: document };
    const first = await run(name, { ...input, rationale });
    const reversed = { ...input, [kind]: Object.fromEntries(Object.entries(document).reverse()) };
    const check = await run(preview, { kind, ...reversed }, 'session-b');
    const next = await run(name, { ...reversed, rationale }, 'session-b').catch(error => error.message);
    assert.deepEqual([check.ok, store.list('change').length], [false, 1], JSON.stringify({ check, first, next }));
    assert.equal(check.diagnostics[0].code, 'DUPLICATE_KNOWLEDGE');
    assert.equal(check.diagnostics[0].relatedId, first.document_id);
    assert.ok(next.includes(automatic ? first.document_id : first.id));
    assert.match(next, automatic ? /published/ : /pending/);
    assert.equal(store.getKnowledgeChange(first.id).change.dsh_session_id, 'session-a');
    if (!automatic) {
      store.reviewKnowledgeProposal(kind, first.id, owner, 'rejected');
      assert.equal((await run(name, { ...input, rationale }, 'session-b')).status, 'pending');
    }
    assert.equal(validateCatalog(root).ok, true);
  });
}

test('the 51st pending definition is checked beyond the list limit', async t => {
  const { store, root, run } = setup(t);
  const first = await run('submit_field_proposal', { operation: 'create', field, rationale });
  const original = store.getKnowledgeProposal('field', first.id);
  for (let i = 1; i <= 50; i++) {
    const proposal = { ...field, name: 'other_' + i, id: id(100 + i) };
    seedDocument(root, 'change', { ...original, id: id(200 + i), proposal, document: { type: 'field', id: proposal.id },
      created_at: new Date(Date.parse(original.created_at) + i).toISOString() });
  }
  const { changes } = await run('list_pending_changes', { kind: 'field', limit: 50 });
  assert.equal(changes.length, 50);
  assert.ok(!changes.some(item => item.id === first.id));
  const check = await run(preview, { kind: 'field', operation: 'create', field });
  assert.equal(check.ok, false);
  assert.ok(check.diagnostics[0].message.includes(first.id));
  await assert.rejects(run('submit_field_proposal', { operation: 'create', field, rationale }), new RegExp(first.id));
  assert.equal(store.list('change').length, 51);
});

test('all update types and targeted columns reject unchanged snapshots in preview and batch', async t => {
  const { root, run, store } = setup(t);
  seedDocument(root, 'metric', atomic);
  seedDocument(root, 'domain', { ...domain, id: id(5) });
  const { columns } = store.get('asset', asset_id);
  const entries = [
    { kind: 'asset', asset_id, before: { description: null }, proposal: { description: null } },
    { kind: 'asset', asset_id, proposal: { columns }, column_patch: [{ name: 'status', property: 'notes', before: null, after: null }] },
    { kind: 'field', field_id: id(2), before: { name: 'order_id' }, proposal: { name: 'order_id' } },
    { kind: 'domain', domain_id: id(5), before: { body: domain.body }, proposal: { body: domain.body } },
    { kind: 'metric', metric_id: atomic.id, before: { calculation: atomic.calculation }, proposal: { calculation: atomic.calculation } },
  ].map((item, index) => ({ ...item, key: String(index), operation: 'update' }));
  const checked = await run(preview, { entries });
  const result = await run('submit_proposal_batch', { batch_key: 'nothing', entries: entries.map(item => ({ ...item, rationale })) });
  for (const [index, item] of result.items.entries()) {
    assert.equal(checked.items[index].ok, false);
    assert.match(checked.items[index].diagnostics[0].code, /_NO_CHANGE$/);
    assert.equal(item.diagnostics[0].code, checked.items[index].diagnostics[0].code);
    assert.equal(item.status, 'failed');
    assert.equal(item.retryable, false);
    assert.equal(item.changeId, undefined);
  }
  assert.deepEqual(readdirSync(join(root, 'changes')), []);
});

test('batch preview reserves successful definitions only, a retry after rejection keeps each identity', async t => {
  const { store, run, root } = setup(t);
  const entries = [1, 2, 3].map(n => ({ key: 'k' + n, kind: 'domain', operation: 'create',
    domain: { ...domain, id: id(n), aliases: n === 3 ? ['b', 'a'] : ['a', 'b'] } }));
  const checked = await run(preview, { entries });
  assert.deepEqual(checked.items.map(item => item.ok), [true, false, true]);
  assert.ok(checked.items[1].diagnostics[0].message.includes('k1'));
  assert.equal(store.list('change').length, 0);
  const input = { batch_key: 'three', entries: entries.map(item => ({ ...item, rationale })) };
  const batch = await run('submit_proposal_batch', input);
  const [first, duplicate, third] = batch.items;
  assert.deepEqual(batch.items.map(item => item.status), ['pending', 'failed', 'pending']);
  assert.equal(duplicate.changeId, undefined);
  assert.ok(duplicate.retryable);
  assert.ok(duplicate.diagnostics[0].message.includes(first.changeId));
  store.reviewKnowledgeProposal('domain', first.changeId, owner, 'rejected');
  const retried = await run('submit_proposal_batch', input);
  assert.deepEqual(retried.items.map(item => item.status), ['rejected', 'pending', 'pending']);
  assert.notEqual(retried.items[1].changeId, first.changeId);
  assert.equal(retried.items[2].changeId, third.changeId);
  assert.deepEqual(new KnowledgeStore(root).submitProposalBatch('session-a', input.batch_key, input.entries), retried);
  assert.equal(store.list('change').length, 3);
});

test('a new definition after preview or before approval blocks publication and preserves the submitted evidence', async t => {
  const { store, root, run } = setup(t);
  const create = { operation: 'create', domain, rationale, evidence };
  assert.equal((await run(preview, { kind: 'domain', operation: 'create', domain })).ok, true);
  const a = await run('submit_domain_proposal', create);
  await assert.rejects(run('submit_domain_proposal', create, 'session-b'), new RegExp(a.id));
  seedDocument(root, 'domain', { ...domain, id: id(9) });
  assert.throws(() => store.reviewKnowledgeProposal('domain', a.id, owner, 'approved'), /published/);
  const original = store.getKnowledgeProposal('domain', a.id);
  assert.equal(original.status, 'pending');
  assert.deepEqual(original.evidence, evidence);
  assert.equal(original.review, undefined);
  assert.equal(store.list('domain').length, 1);
});

test('automatic approval rechecks the live catalog after publishing the pending record', async t => {
  const { store, root, run } = setup(t, true);
  const publish = CatalogCore.prototype.publish;
  t.mock.method(CatalogCore.prototype, 'publish', function (write, operation) {
    publish.call(this, write, operation);
    if (write.kind === 'change' && operation === 'create') seedDocument(root, 'domain', { ...domain, id: id(9) });
  });
  const result = await run('submit_domain_proposal', { operation: 'create', domain, rationale });
  assert.equal(result.status, 'pending');
  assert.match(result.diagnostics[0], /DUPLICATE_KNOWLEDGE.*published/);
  assert.equal(store.list('domain').length, 1);
  assert.equal(store.getKnowledgeProposal('domain', result.id).apply, undefined);
});

test('an interrupted approval blocks a duplicate but resumes only its original intent', async t => {
  const { store, run, root } = setup(t, true);
  const publish = CatalogCore.prototype.publish;
  const interrupt = t.mock.method(CatalogCore.prototype, 'publish', function (write, operation) {
    if (write.kind === 'domain') throw new Error('simulated interruption');
    publish.call(this, write, operation);
  });
  const card = { ...domain, body: description };
  const item = await run('submit_domain_proposal', { operation: 'create', domain: card, rationale, evidence });
  interrupt.mock.restore();
  assert.equal(item.status, 'applying');
  const intent = store.getKnowledgeProposal('domain', item.id);
  const check = await run(preview, { kind: 'domain', operation: 'create', domain: card });
  assert.ok(check.diagnostics.some(d => d.code === 'DUPLICATE_KNOWLEDGE' && d.message.includes(item.id) && d.message.includes('applying')));
  await assert.rejects(run('submit_domain_proposal', { operation: 'create', domain: card, rationale }), /DUPLICATE_KNOWLEDGE/);
  const near = { ...card, body: card.body + '2' };
  const blocked = await run(preview, { kind: 'domain', operation: 'create', domain: near });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.diagnostics[0].code, 'CHANGE_NOT_SETTLED');
  assert.equal(blocked.warnings?.[0]?.status, 'applying');
  assert.equal(blocked.warnings[0].changeId, item.id);
  await assert.rejects(run('submit_domain_proposal', { operation: 'create', domain: near, rationale }),
    /CHANGE_NOT_SETTLED[\s\S]*POSSIBLE_DUPLICATE/);
  const reopened = new KnowledgeStore(root);
  const resume = () => reopened.reviewKnowledgeProposal('domain', item.id, owner, 'approved');
  assert.deepEqual(resume(), { ...intent, status: 'applied' });
  assert.deepEqual(resume(), { ...intent, status: 'applied' });
  assert.deepEqual(store.list('domain'), [intent.apply.after]);
  assert.equal(store.list('change').length, 1);
  assert.ok(validateCatalog(root).ok);
});

const description = '销售订单按照支付成功的自然日统计并扣除完成审核的退款，保持原币种和原始订单编号。';

test('30 code points and 90% are inclusive, scores use NFC and retain operators, digits and negation', async t => {
  const { store, run, root } = setup(t);
  const card = { ...domain, title: '甲', summary: '乙', body: '🍎'.repeat(23) + '不>1' }; // 4 + 26
  seedDocument(root, 'domain', { ...card, id: id(1) });
  const score = async (body, title = '甲') => {
    const receipt = await run(preview, { kind: 'domain', operation: 'create', domain: { ...card, body, title } });
    assert.equal(receipt.ok, true);
    return receipt.warnings?.[0]?.similarity;
  };
  assert.equal(await score('🍎'.repeat(23) + '可<2'), 0.9);
  assert.equal(await score('🍎'.repeat(23) + '不>2'), 1 - 1 / 30);
  assert.equal(await score('🍎'.repeat(22) + 'A可<2'), undefined);
  assert.equal(await score('🍎'.repeat(23) + '不>'), undefined); // 29
  assert.equal(await score(card.body, ' 甲\r\n  '), 1);
  const decomposed = { ...card, body: 'e\u0301'.repeat(26) };
  seedDocument(root, 'domain', { ...decomposed, id: id(2) });
  assert.equal(await score('é'.repeat(26)), 1);
  assert.deepEqual(store.list('change'), []);
});

test('warnings are stable, top three only and visible on preflight, automatic submission and batch replay', async t => {
  const { run, root, store } = setup(t, true);
  const base = { ...domain, body: description };
  for (const n of [6, 4, 1, 5]) seedDocument(root, 'domain', { ...base, id: id(n), body: description + n });
  seedDocument(root, 'domain', { ...base, id: id(8), aliases: ['a', 'b'] });
  const candidate = { ...base, id: id(9), aliases: ['b', 'a'] };
  const entry = { kind: 'domain', operation: 'create', domain: candidate };
  const check = await run(preview, entry);
  assert.equal(check.ok, true);
  assert.deepEqual(check.diagnostics, []);
  assert.deepEqual(check.warnings?.map(item => item.relatedId), [id(8), id(1), id(4)]);
  assert.equal(check.warnings[0].similarity, 1);
  assert.equal(check.warnings[0].code, 'POSSIBLE_DUPLICATE');
  assert.equal(check.warnings[0].status, 'published');
  assert.equal(check.warnings[0].candidateId, candidate.id);
  const submit = await run('submit_domain_proposal', { operation: 'create', domain: candidate, rationale });
  assert.equal(submit.status, 'automatic-applied');
  assert.deepEqual(submit.warnings, check.warnings);
  const next = { ...entry, key: 'near', domain: { ...base, id: id(10), body: description + '不' } };
  const checked = await run(preview, { entries: [next] });
  const input = { batch_key: 'similar', entries: [{ ...next, rationale }] };
  const batch = await run('submit_proposal_batch', input);
  assert.equal(batch.items[0].status, 'automatic-applied');
  assert.deepEqual(batch.items[0].warnings, checked.items[0].warnings);
  assert.equal(batch.items[0].warnings.length, 3);
  const [{ verification, ...stored }] = batch.items;
  assert.equal(verification.verified, true);
  assert.deepEqual(new KnowledgeStore(root).getProposalBatch(batch.id), { ...batch, items: [stored] });
  assert.deepEqual(await run('submit_proposal_batch', input), batch);
  assert.equal(store.list('change').length, 2);
  const changed = await run(preview, { kind: 'domain', operation: 'update', domain_id: id(10), before: { body: next.domain.body }, proposal: { body: description } });
  assert.ok(changed.ok && !changed.warnings?.length);
});

test('pending update candidates participate in exact and approximate creation checks, rejected ones disappear', async t => {
  const { run, store, root } = setup(t);
  seedDocument(root, 'domain', { ...domain, id: id(1) });
  const pending = await run('submit_domain_proposal', { operation: 'update', domain_id: id(1), before: { body: domain.body }, proposal: { body: description }, rationale });
  const entry = { kind: 'domain', operation: 'create', domain: { ...domain, body: description } };
  const exact = await run(preview, entry);
  assert.equal(exact.ok, false);
  assert.ok(exact.diagnostics[0].message.includes(pending.id));
  const other = { ...entry, domain: { ...entry.domain, body: description + '2' } };
  const check = await run(preview, other);
  assert.equal(check.warnings?.[0]?.status, 'pending');
  assert.equal(check.warnings[0].changeId, pending.id);
  store.reviewKnowledgeProposal('domain', pending.id, owner, 'rejected');
  assert.equal((await run(preview, entry)).ok, true);
  assert.ok(!(await run(preview, other)).warnings?.length);
});

test('identical metric text with another calculation or nested field reference only warns against pending definitions', async t => {
  const { run, store } = setup(t);
  const metric = { ...atomic, description, calculation: { type: 'aggregate',
    expression: { function_id: 'count', operands: [{ field_id: id(2) }] } } };
  const first = await run('submit_metric_proposal', { operation: 'create', metric, rationale });
  for (const expression of [{ function_id: 'count_distinct', operands: [{ field_id: id(2) }] },
    { function_id: 'count', operands: [{ field_id: id(1) }] }]) {
    const input = { ...metric, id: id(51), calculation: { type: 'aggregate', expression } };
    const check = await run(preview, { kind: 'metric', operation: 'create', metric: input });
    assert.equal(check.ok, true, JSON.stringify(check));
    assert.equal(check.warnings?.[0]?.similarity, 1);
    assert.equal(check.warnings[0].changeId, first.id);
  }
  const second = await run('submit_metric_proposal', { operation: 'create', metric: { ...atomic, description, id: id(52) }, rationale });
  assert.equal(second.status, 'pending');
  assert.equal(second.warnings?.[0]?.similarity, 1);
  assert.equal(store.list('change').length, 2);
});

test('different asset sources and similar new import members retain physical identity and normal approval', async t => {
  const { run, root, store } = setup(t, true);
  const draft = { ...store.get('asset', asset_id), id: 'one.orders', database: 'one', description, grain: '行明细' };
  seedDocument(root, 'asset', draft);
  const other = { ...draft, id: 'two.orders', database: 'two' };
  const next = await run('submit_asset_creation', { asset: other, rationale });
  assert.equal(next.status, 'automatic-applied');
  assert.equal(next.warnings?.[0]?.relatedId, draft.id);
  const known = { ...field, id: id(20), description };
  seedDocument(root, 'field', known);
  const fresh = { ...known, id: id(21), name: known.name + '2' };
  const asset = { ...draft, id: 'three.orders', database: 'three',
    columns: [{ name: 'refund', data_type: 'TEXT', field_id: fresh.id }] };
  const pack = await run('submit_asset_import', { asset, fields: [fresh], metrics: [], rationale, evidence });
  assert.equal(pack.status, 'automatic-applied');
  assert.ok(pack.warnings.some(item => item.candidateId === fresh.id && item.relatedId === known.id));
  assert.deepEqual(store.getAssetImport(pack.id).record.apply.fields_after, [fresh]);
  assert.equal(store.list('asset').length, 4);
  assert.ok(validateCatalog(root).ok);
});

test('long text with distant edits and an unrounded score just below the threshold', async t => {
  const { root, run } = setup(t);
  const body = '正文'.repeat(20000);
  seedDocument(root, 'domain', { ...domain, body, id: id(5) });
  const score = async body => (await run(preview, { kind: 'domain', operation: 'create', domain: { ...domain, body } })).warnings?.[0]?.similarity;
  assert.equal(await score('校' + body + '对'), 1 - 2 / 40008);
  assert.equal(await score(body.slice(4001)), undefined);
  assert.equal(await score(body.slice(4000)), 1 - 4000 / 40006);
  assert.equal(await score('甲'.repeat(body.length)), undefined);
  assert.equal(await score('新'.repeat(3999) + body.slice(3999, -1) + '更'), 1 - 4000 / 40006);
});

test('simultaneous independent sessions can only publish one copy', async t => {
  const { root, store, run } = setup(t, true);
  const script = `
    import { KnowledgeStore } from 'dsh-semantic-core';
    import { knowledgeProposalTool } from './packages/semantic-plugin/src/knowledge-proposal-tool.ts';
    const [root, id, card] = process.argv.slice(1);
    const tool = knowledgeProposalTool(new KnowledgeStore(root), 'domain');
    try {
      const result = await tool.execute({ operation: 'create', domain: JSON.parse(card), rationale: 'race' },
        { agent: { session: { id } }, signal: new AbortController().signal });
      console.log(result.status);
    } catch (error) { console.log(error.message); }
  `;
  const results = await Promise.all(['first', 'second'].map(async session => {
    const { stdout } = await promisify(execFile)(process.execPath,
      ['--input-type=module', '-e', script, root, session, JSON.stringify(domain)]);
    return stdout.trim();
  }));
  assert.equal(results.filter(value => value === 'automatic-applied').length, 1, JSON.stringify(results));
  const losing = results.findIndex(value => value !== 'automatic-applied');
  assert.match(results[losing], /CATALOG_BUSY|DUPLICATE_KNOWLEDGE/);
  await assert.rejects(run('submit_domain_proposal', { operation: 'create', domain, rationale }, ['first', 'second'][losing]),
    /DUPLICATE_KNOWLEDGE/);
  const [record] = store.list('change');
  assert.equal(store.list('change').length, 1);
  assert.deepEqual(store.list('domain'), [record.apply.after]);
  assert.equal(record.dsh_session_id, ['second', 'first'][losing]);
  assert.ok(validateCatalog(root).ok);
});

test('same-target errors identify the existing pending change or published object', async t => {
  const { store, run } = setup(t);
  const input = { operation: 'create', field: { ...field, id: id(80) }, rationale };
  const first = await run('submit_field_proposal', input);
  await assert.rejects(run('submit_field_proposal', input, 'session-b'), error =>
    error.message.includes(first.id) && error.message.includes('pending'));
  store.reviewKnowledgeProposal('field', first.id, owner, 'approved');
  await assert.rejects(run('submit_field_proposal', input, 'session-b'), error =>
    error.message.includes(first.document_id) && error.message.includes('published'));
});

test('an invalid or conflicting change is never treated as an empty comparison set', async t => {
  const { root, store, run } = setup(t);
  const first = await run('submit_field_proposal', { operation: 'create', field, rationale });
  const file = join(root, 'changes', first.id + '.yml');
  const input = { operation: 'create', kind: 'domain', domain: { ...domain, id: id(45) } };
  for (const [bytes, code] of [['{broken', 'CATALOG_YAML'], [JSON.stringify(store.getKnowledgeProposal('field', first.id)), 'STORAGE_DUPLICATE_ID']]) {
    writeFileSync(file, bytes);
    const checked = await run(preview, { entries: [{ key: 'test', ...input }] });
    assert.equal(checked.items[0].diagnostics[0].code, code);
    await assert.rejects(run('submit_domain_proposal', { operation: 'create', domain, rationale }), new RegExp(code));
    assert.deepEqual(readdirSync(join(root, 'domain')), []);
  }
});

test('a pending column patch uses current business text after an unrelated live edit', async t => {
  const { run, store } = setup(t);
  const original = store.get('asset', asset_id);
  const before = { ...original, description: '甲'.repeat(40) };
  store.editAsset({ id: id(70), assetId: asset_id, by: 'owner', before: original, after: before });
  const columns = structuredClone(before.columns);
  columns[0].notes = 'verified';
  const pending = await run('submit_asset_update', { asset_id, proposal: { columns }, rationale,
    column_patch: [{ name: 'order_id', property: 'notes', before: null, after: 'verified' }] });
  const after = { ...before, description: '乙'.repeat(40) };
  store.editAsset({ id: id(71), assetId: asset_id, by: 'owner', before, after });
  const check = doc => run(preview, { kind: 'asset', operation: 'create', asset: { ...doc, database: 'archive', id: 'archive.orders' } });
  assert.equal(store.getKnowledgeChange(pending.id).candidate.description, after.description);
  assert.ok(!(await check(before)).warnings?.length);
  assert.ok((await check(after)).warnings.some(item => item.changeId === pending.id));
});

test('batch preview locates identical updates by target and complete candidate', async t => {
  const { run } = setup(t);
  const entry = { kind: 'asset', operation: 'update', asset_id, before: { description: null }, proposal: { description } };
  const result = await run(preview, { entries: [{ ...entry, key: 'first' },
    { ...entry, key: 'second', before: { description: null, display_name: null }, proposal: { description, display_name: null } }] });
  assert.deepEqual(result.items.map(item => item.ok), [true, false]);
  assert.match(result.items[1].diagnostics[0].message, /first/);
});

test('similarly worded items retain the original warnings when publication precedes a batch receipt crash', async t => {
  const { run, root, store } = setup(t, true);
  seedDocument(root, 'domain', { ...domain, id: id(90), body: description });
  const entry = { kind: 'domain', key: 'near', operation: 'create', domain: { ...domain, id: id(91), body: description + '2' } };
  const { warnings } = await run(preview, { entries: [entry] }).then(result => result.items[0]);
  assert.equal(warnings?.length, 1);
  const entries = [{ ...entry, rationale }];
  const script = `
    import fs from 'node:fs';
    import { basename, dirname, join } from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    import { KnowledgeStore } from 'dsh-semantic-core';
    const [root, input] = process.argv.slice(1);
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (basename(dirname(to)) === '.proposal-batches' && fs.readdirSync(join(root, 'changes')).length) process.exit(42);
      rename(from, to);
    };
    syncBuiltinESMExports();
    new KnowledgeStore(root).submitProposalBatch('session-a', 'recover', JSON.parse(input));
  `;
  await assert.rejects(promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, root, JSON.stringify(entries)]),
    error => error.code === 42);
  rmdirSync(join(root, '.write-lock'));
  const [first] = store.list('change');
  const result = await run('submit_proposal_batch', { batch_key: 'recover', entries });
  assert.equal(result.items[0].changeId, first.id);
  assert.equal(result.items[0].status, 'automatic-applied');
  assert.deepEqual(result.items[0].warnings, warnings);
  assert.deepEqual(store.list('change'), [first]);
});
