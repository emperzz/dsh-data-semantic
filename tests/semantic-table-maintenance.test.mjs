import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { parse, stringify } from 'yaml';
import { CatalogCore } from '../packages/semantic-core/src/catalog/store-core.ts';
import { KnowledgeStore, validateCandidate, validateCatalog } from 'dsh-semantic-core';
import { referencedReceipt } from '../packages/semantic-plugin/src/candidate-reference.ts';
import { maintenanceSummaryTool } from '../packages/semantic-plugin/src/maintenance-summary.ts';
import { sqliteTools } from '../packages/semantic-plugin/src/sqlite-host.ts';
import { knowledgeDiscoveryTools } from '../packages/semantic-plugin/src/knowledge-discovery-tools.ts';
import { assetProposalTool } from '../packages/semantic-plugin/src/asset-proposal-tool.ts';
import { knowledgeProposalTool } from '../packages/semantic-plugin/src/knowledge-proposal-tool.ts';
import { proposalBatchTool } from '../packages/semantic-plugin/src/proposal-batch-tool.ts';
import { hostFixture } from './support/dev-host.mjs';
import { atomic, condition, derived, group, grossThousands, id, netAmount, ratio } from './support/metric-discovery.mjs';
import { ordersFixture } from './support/orders-fixture.mjs';
import { seedDocument } from './support/seed-document.mjs';

function toolsFor(store) {
  const tools = [...knowledgeDiscoveryTools(store), assetProposalTool(store), proposalBatchTool(store)];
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

// Drive real SQLite, tool rendering and managed storage. Only the DSH event transport is synthetic.
async function queryFixture(t) {
  const { home } = await hostFixture(t);
  const fixture = ordersFixture(home);
  const { sources, store } = fixture;
  const { databases: [{ id: database_id }] } = await sources.list();
  const context = { agent: { session: { id: 'query-session' } }, signal: new AbortController().signal };
  const view = { header: { id: context.agent.session.id }, inheritedEventCount: 0, events: [], cursor: -1 };
  const host = { sources, allowed: () => true, observations: 0, released: 0, sessions: () => ({
    async observeSession(id) {
      assert.equal(id, context.agent.session.id);
      host.observations++;
      return { ...view, [Symbol.dispose]() { host.released++; } };
    },
  }) };
  const sqlTools = sqliteTools(sources, { workbench: true });
  const sqlite = sqlTools.find(tool => tool.name === 'query_sqlite');
  const tools = [proposalBatchTool(store, host),
    assetProposalTool(store, host), knowledgeProposalTool(store, 'field', host), knowledgeProposalTool(store, 'domain', host),
    knowledgeProposalTool(store, 'metric', host)];
  const preflight = knowledgeDiscoveryTools(store, host).find(tool => tool.name === 'validate_knowledge_candidate');
  const call = (name, args) => {
    const seq = ++view.cursor;
    const data = { name, arguments: JSON.stringify(args), callId: 'call-' + seq, step: seq, turn: 1 };
    view.events.push({ seq, type: 'tool/call', data });
    return { ...context, name, arguments: args, callId: data.callId };
  };
  async function record(tool, args) {
    const exec = call(tool.name, args);
    const result = await tool.execute(args, exec);
    const { seq, data: { step, turn, callId } } = view.events.at(-1);
    const message = { role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId,
      isError: false, content: tool.output.render(args, result) };
    view.events.push({ seq: ++view.cursor, type: 'tool/result', sourceEventSeqs: [seq], data: { step, turn, message, meta: tool.output.presentationMeta?.(args, result) } });
    return result;
  }
  const validate = args => record(preflight, args);
  async function query(sql, max_rows) {
    return (await record(sqlite, { database_id, sql, ...(max_rows && { max_rows }) })).query_ref;
  }
  const run = (name, args) => tools.find(tool => tool.name === name).execute(args, call(name, args));
  const update = evidence => run('submit_asset_proposal', { asset_id, before: { description: null }, proposal: { description: '按订单与行号记录销售明细' },
    request_id: 'from-query', rationale, evidence });
  const summary = maintenanceSummaryTool(store, () => host.sessions());
  const summarize = (args = {}) => summary.execute(args, call(summary.name, args));
  const track = (name, args) => record([...tools, ...sqlTools, ...knowledgeDiscoveryTools(store, host)].find(tool => tool.name === name), args);
  return { ...fixture, run, update, host, view, query, context, validate, summarize, track, call, record };
}

const queryLog = query_ref => ({ source: 'query_log', query_ref, detail: '仅当前快照' });

test('published references use exact field names and normalized metric names, never aliases or ambiguous strings', async t => {
  const { track, validate, store, root, order } = await queryFixture(t);
  const read = args => track('get_knowledge', { kind: 'metric', ...args });
  const count = { ...atomic, name: 'Café / 订单', aliases: ['订单总计'] };
  const collision = { ...atomic, id: id(11), name: count.id };
  for (const metric of [count, collision]) seedDocument(root, 'metric', metric);
  assert.equal((await read({ id: '  CAFE\u0301 / 订单 ' })).id, count.id);
  assert.equal((await read({ id: 'id:' + count.id })).id, count.id);
  assert.equal((await read({ id: 'name:' + count.id })).id, collision.id);
  await assert.rejects(read({ id: count.id }), error => [count.id, collision.id, count.name].every(s => error.message.includes(s)));
  await assert.rejects(read({ id: count.aliases[0] }), /ALIAS_NOT_REFERENCE/u);
  await assert.rejects(read({ id: 'Café' }), /KNOWLEDGE_NOT_FOUND/u);
  const fields = await read({ kind: 'field', ids: ['ORDER_ID', 'order_id'] });
  assert.deepEqual(fields.items.map(row => row.status), ['not_found', 'ok']);
  assert.equal(fields.items[1].id, order);
  await assert.rejects(read({ kind: 'field', ids: [order, 'order_id'] }), /distinct/u);
  const broken = await validate({ kind: 'metric', operation: 'create', metric: {
    ...ratio, formula: { ...ratio.formula, left: { kind: 'metric', metric_id: count.id } },
  } });
  assert.equal(broken.candidate_ref, undefined);
  assert.equal(broken.diagnostics[0].path, '/metric/formula/left/metric_id');
  const pinned = { ...ratio, formula: { ...ratio.formula, left: { kind: 'metric', metric_id: collision.id } } };
  seedDocument(root, 'metric', pinned);
  const display = await read({ id: pinned.name });
  assert.equal(display.document.formula.left.metric_id, collision.id);
  assert.equal(display.diagnostics[0].relatedId, collision.id);
  assert.equal(display.read_ref, undefined);
  assert.equal(display.document.formula.right.metric_id, count.name);
  seedDocument(root, 'metric', { ...atomic, id: id(16), name: 'café / 订单' });
  const batch = await read({ ids: [count.name, collision.id] });
  assert.equal(batch.items[0].diagnostics[0].code, 'AMBIGUOUS_KNOWLEDGE_REFERENCE');
  assert.equal(batch.items[1].status, 'ok');
  const expanded = await read({ ids: [count.name, collision.id], expand: 'references', recursive: true, view: 'full' });
  assert.equal(expanded.unresolved, 1);
  assert.deepEqual(expanded.items.map(item => [item.id, item.status]), [[undefined, 'error'], [collision.id, 'ok']]);
  assert.equal(expanded.items[0].reference, count.name);
  assert.ok(!expanded.items[0].read_ref && expanded.items[1].read_ref);
  const locate = { ids: [count.name, collision.id], expand: 'references', view: 'ids', limit: 1 };
  const first = await read(locate);
  assert.deepEqual(first.items, []);
  assert.equal(first.exceptions[0].reference, count.name);
  assert.equal(first.exceptions[0].diagnostics[0].code, 'AMBIGUOUS_KNOWLEDGE_REFERENCE');
  const next = await read({ ...locate, cursor: first.next_cursor });
  assert.deepEqual(next.items, ['metric:' + collision.id]);
  assert.equal(next.unresolved, 1);
  assert.equal(next.truncated, false);
  assert.deepEqual(store.list('change'), []);
});

test('oversized definitions retain name diagnostics and invalidate reverse cursors when a name becomes ambiguous', async t => {
  const { root, track, wrongBinding } = await queryFixture(t);
  const metric = { ...atomic, id: id(11), name: atomic.id };
  const asset = { ...wrongBinding, description: 'x'.repeat(33 * 1024),
    columns: [{ name: 'total', data_type: 'INTEGER', metric_id: metric.id }] };
  seedDocument(root, 'metric', metric);
  seedDocument(root, 'asset', asset);
  const read = args => track('get_knowledge', args);
  const args = { kind: 'metric', id: metric.id, expand: 'referenced_by', view: 'full' };
  const first = await read({ ...args, limit: 1 });
  assert.ok(first.next_cursor);
  // The referring YAML is unchanged. Only the display of its metric reference changes.
  seedDocument(root, 'metric', atomic);
  await assert.rejects(read({ ...args, cursor: first.next_cursor }), /cursor/u);
  const full = await read({ kind: 'asset', id: asset.id });
  assert.equal(full.diagnostics[0].code, 'UNRESOLVED_KNOWLEDGE_NAME');
  const batch = await read({ kind: 'asset', ids: [asset.id] });
  const uses = await read(args);
  assert.equal(uses.unresolved, 1);
  for (const item of [batch.items[0], uses.items[1]]) {
    assert.equal(item.id, asset.id);
    assert.equal(item.status, 'too_large');
    assert.equal(item.document, undefined);
    assert.equal(item.read_ref, undefined);
    assert.deepEqual(item.diagnostics, full.diagnostics);
  }
});

test('named preflight pins update and filter identities through renames and reuse, with ID-based history', async t => {
  const { track, validate, run, store, root, payment, view } = await queryFixture(t);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  seedDocument(root, 'metric', atomic);
  const metric = derived(33, '已支付', [{ id: atomic.name }], group(group(condition({ id: 'payment_status' }, 'payment_status'))));
  const create = await validate({ kind: 'metric', operation: 'create', metric, include_candidate: true });
  assert.deepEqual(create.candidate.parent_metric_ids, [atomic.id]);
  assert.equal(create.candidate.where.conditions[0].conditions[0].field_id, payment);
  const change = { operation: 'update', field_id: 'payment_status' };
  const edit = await validate({ ...change, kind: 'field', before: { aliases: null }, proposal: { aliases: ['付款标记'] } });
  assert.equal(edit.document.id, payment);
  const sent = view.events.at(-1).data.message.content[0];
  const original = sent.text;
  sent.text = sent.text.replace('"bindings":[{"type":"field","id":"' + payment, '"bindings":[{"type":"field","id":"' + id(7));
  assert.notEqual(sent.text, original);
  const submit = target => run('submit_field_proposal', { ...(target && { field_id: target }), candidate_ref: edit.candidate_ref, rationale });
  await assert.rejects(submit(), /CANDIDATE_REFERENCE/u);
  sent.text = original;
  const replacement = { id: id(7), name: 'payment_status', semantic_type: 'text' };
  const old = store.get('field', payment);
  const renamed = { ...old, name: 'pay_state' };
  const first = store.editKnowledgeObject({ id: id(101), kind: 'field', documentId: payment, before: old, after: renamed, by: 'owner' });
  seedDocument(root, 'field', replacement);
  await assert.rejects(submit(replacement.id), /CANDIDATE_REFERENCE/u);
  const receipt = await submit();
  assert.equal(receipt.document_id, payment);
  assert.equal(receipt.name, renamed.name);
  assert.deepEqual(store.get('field', payment).aliases, ['付款标记']);
  assert.deepEqual(store.get('field', replacement.id), replacement);
  const history = document_id => track('list_knowledge_changes', { status: 'all', kind: 'field', document_id });
  assert.deepEqual(await history(renamed.name), await history(payment));
  assert.deepEqual((await history(payment)).changes.map(row => row.id), [receipt.id, first.id]);
  assert.equal((await history(old.name)).total, 0);
  const saved = await run('submit_metric_proposal', { candidate_ref: create.candidate_ref, rationale,
    evidence: [{ source: 'user', detail: 'payment_status' }] });
  assert.equal(saved.verification.verified, true);
  assert.equal(saved.bindings.find(ref => ref.type === 'field').id, payment);
  const applied = store.get('change', saved.id);
  assert.deepEqual(applied.apply.after, create.candidate);
  assert.equal(applied.apply.after.where.conditions[0].conditions[0].value.literal, 'payment_status');
  assert.equal(applied.evidence[0].detail, 'payment_status');
  assert.equal(validateCatalog(root).ok, true);
});

test('preflight cannot cross a deletion even when the same stable ID and name are installed again', async t => {
  const { root, store, validate, run } = await queryFixture(t);
  const request = { kind: 'metric', documentId: atomic.id };
  const recreate = changeId => {
    const { revision } = store.previewMaintenance(request);
    store.applyMaintenance({ ...request, id: changeId, revision, by: 'owner', reason: '重建' });
    seedDocument(root, 'metric', atomic);
  };
  seedDocument(root, 'metric', atomic);
  recreate(id(99));
  const target = { operation: 'update', metric_id: atomic.name };
  const { candidate_ref } = await validate({ ...target, kind: 'metric', before: { description: null }, proposal: { description: '定义' } });
  assert.ok(candidate_ref);
  recreate(id(90));
  await assert.rejects(run('submit_metric_proposal', { candidate_ref, rationale }), /KNOWLEDGE_IDENTITY_CHANGED/u);
  assert.deepEqual(store.get('metric', atomic.id), atomic);
  assert.equal(store.list('change').length, 2);
});

test('package member IDs cannot shadow a published metric name, and @ names need explicit qualification', async t => {
  const { root, validate, run, wrongBinding, store } = await queryFixture(t);
  const published = { ...atomic, name: id(31) };
  seedDocument(root, 'metric', published);
  seedDocument(root, 'metric', { ...atomic, id: id(32), name: '@other' });
  const fields = [{ id: '@line', name: 'order_line', semantic_type: 'identifier' }];
  const metrics = [{ ...atomic, id: id(31), name: '新订单数' }];
  const asset = { ...wrongBinding, columns: [
    { name: 'key', data_type: 'TEXT', field_id: '@line' },
    { name: 'count', data_type: 'INTEGER', metric_id: id(31) },
    { name: 'all', data_type: 'INTEGER', metric_id: 'name:' + published.name },
  ] };
  const pack = { kind: 'asset', operation: 'create', fields, metrics, asset, include_candidate: true };
  assert.equal((await validate(pack)).diagnostics[0].code, 'AMBIGUOUS_KNOWLEDGE_REFERENCE');
  asset.columns[1].metric_id = 'id:' + id(31);
  const checked = await validate(pack);
  assert.ok(checked.ok, JSON.stringify(checked.diagnostics));
  assert.deepEqual(checked.candidate.asset.columns.slice(1).map(c => c.metric_id), [id(31), published.id]);
  const receipt = await run('submit_asset_proposal', { candidate_ref: checked.candidate_ref, rationale });
  assert.deepEqual(store.get('change', receipt.id).proposal, checked.candidate.asset);
  const update = { operation: 'update', metric_id: '@other', before: { description: null }, proposal: { description: '更新' }, rationale };
  await assert.rejects(run('submit_metric_proposal', update), /INVALID_LOCAL_REFERENCE/u);
  assert.equal((await run('submit_metric_proposal', { ...update, metric_id: 'name:@other' })).metric_id, id(32));
});

test('joint preflight binds published names and @ members in windows and formulas, preserving literals', async t => {
  const { root, store, validate, run, order, payment, wrongBinding } = await queryFixture(t);
  seedDocument(root, 'metric', atomic);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const fields = [{ id: '@line', name: 'line_number', semantic_type: 'measure' }];
  const metrics = [
    { id: '@previous', name: '上一行', type: 'atomic', calculation: { type: 'window',
      expression: { function_id: 'lag', operands: [{ field_id: '@line' }] },
      window: { partition_by: ['order_id'], order_by: { field_id: 'payment_status', direction: 'ASC' } } } },
    { ...ratio, id: '@share', formula: { ...ratio.formula,
      left: { kind: 'metric', metric_id: '@previous' }, right: { kind: 'metric', metric_id: atomic.name } } },
  ];
  const asset = { ...wrongBinding, columns: [
    { name: 'order_id', data_type: 'TEXT', field_id: 'order_id', notes: 'payment_status' },
    { name: 'share', data_type: 'REAL', metric_id: '@share' },
  ] };
  const pack = { kind: 'asset', operation: 'create', asset, fields, metrics };
  const bad = structuredClone(pack);
  bad.metrics[0].calculation.window.partition_by = ['@previous'];
  assert.equal((await validate(bad)).diagnostics[0].path, '/metrics/0/calculation/window/partition_by/0');
  const check = await validate(pack);
  assert.equal(check.ok, true, JSON.stringify(check.diagnostics));
  const { local_ids: ids, candidate_ref } = check;
  const receipt = await run('submit_asset_proposal', { candidate_ref, rationale });
  assert.equal(receipt.verification.verified, true);
  const saved = store.get('change', receipt.id);
  assert.deepEqual(saved.proposal.columns[0], { ...asset.columns[0], field_id: order });
  assert.equal(saved.proposal.columns[1].metric_id, ids['@share']);
  const [previous, share] = saved.apply.metrics_after;
  assert.deepEqual(previous.calculation.window, { partition_by: [order], order_by: { field_id: payment, direction: 'ASC' } });
  assert.equal(previous.calculation.expression.operands[0].field_id, ids['@line']);
  assert.equal(share.formula.left.metric_id, previous.id);
  assert.equal(share.formula.right.metric_id, atomic.id);
  assert.deepEqual(new KnowledgeStore(root).get('metric', share.id), share);
  assert.equal(validateCatalog(root).ok, true);
});

test('unaccepted direct batch retries stay bound, and stale column values never become a new baseline', async t => {
  const { root, store, host, validate, run, query, order } = await queryFixture(t);
  const ref = await query('SELECT COUNT(*) FROM orders');
  const entry = { key: 'id', kind: 'field', field_id: 'order_id', operation: 'update',
    proposal: { aliases: ['订单键'] }, before: { aliases: null }, evidence: [queryLog(ref)], rationale };
  const send = () => run('submit_proposal_batch', { batch_key: 'retry-names', entries: [entry] });
  const sessions = host.sessions;
  host.sessions = () => undefined;
  const failed = (await send()).items[0];
  assert.equal(failed.retryable, true);
  const before = store.get('field', order);
  store.editKnowledgeObject({ id: id(88), kind: 'field', documentId: order, before,
    after: { ...before, name: 'original_order_id' }, by: 'owner' });
  seedDocument(root, 'field', { ...before, id: id(18) });
  host.sessions = sessions;
  const retry = (await send()).items[0];
  assert.equal(retry.document.id, order);
  assert.equal(store.get('change', retry.changeId).document.id, order);
  const conflict = await validate({ kind: 'asset', operation: 'update', asset_id,
    column_patch: [{ name: 'order_id', property: 'field_id', before: 'order_id', after: 'payment_status' }] });
  assert.equal(conflict.candidate_ref, undefined);
  assert.equal(conflict.diagnostics[0].columnConflict.current, order);
  assert.equal(conflict.diagnostics[0].columnConflict.before, id(18));
});

test('direct and referenced batch targets retain their IDs through a name change and replay', async t => {
  const { validate, run, store, root, order, payment } = await queryFixture(t);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const edit = { kind: 'field', operation: 'update', field_id: 'order_id', key: 'order',
    proposal: { aliases: ['订单编号'] }, before: { aliases: null } };
  const { items: [preflight] } = await validate({ entries: [edit] });
  const renamed = { ...store.get('field', order), name: 'sales_order_id' };
  store.editKnowledgeObject({ id: id(102), kind: 'field', documentId: order, before: store.get('field', order), after: renamed, by: 'owner' });
  seedDocument(root, 'field', { ...renamed, id: id(28), name: 'order_id' });
  const direct = { ...edit, key: 'state', field_id: 'payment_status', before: { name: 'payment_status' },
    proposal: { name: 'pay_state' }, rationale };
  const args = { batch_key: 'mixed', entries: [direct, { key: edit.key, candidate_ref: preflight.candidate_ref, rationale }] };
  const result = await run('submit_proposal_batch', args);
  assert.deepEqual(result.items.map(item => item.document.id), [payment, order]);
  assert.ok(result.items.every(item => item.verification.verified));
  assert.deepEqual(store.get('field', order).aliases, edit.proposal.aliases);
  assert.equal(store.get('field', id(28)).aliases, undefined);
  seedDocument(root, 'field', { ...renamed, id: id(29), name: 'payment_status' });
  assert.deepEqual(await run('submit_proposal_batch', args), result);
  assert.equal(store.get('field', id(29)).name, 'payment_status');
  assert.equal(store.list('change').length, 3);
});

test('column names and before values round-trip, and a keyed retry never switches to a reused field name', async t => {
  const { store, root, track, validate, run, payment, order } = await queryFixture(t);
  const patch = { name: 'status', property: 'field_id', before: 'payment_status', after: 'order_id' };
  const check = await validate({ kind: 'asset', operation: 'update', asset_id, column_patch: [patch] });
  assert.ok(check.ok);
  const input = { asset_id, column_patch: [patch], rationale, request_id: 'columns' };
  const receipt = await run('submit_asset_proposal', input);
  assert.deepEqual(store.get('change', receipt.id).column_patch, [{ ...patch, before: payment, after: order }]);
  const before = store.get('field', order);
  store.editKnowledgeObject({ id: id(24), kind: 'field', documentId: order, before, after: { ...before, name: 'new_order_id' }, by: 'owner' });
  seedDocument(root, 'field', { ...before, id: id(22) });
  assert.equal((await run('submit_asset_proposal', input)).id, receipt.id);
  await assert.rejects(run('submit_asset_proposal', { ...input, column_patch: [{ ...patch, after: order }] }), /ASSET_UPDATE_REQUEST_CONFLICT/u);
  assert.equal((await track('list_knowledge_changes', { kind: 'asset', document_id: asset_id, status: 'open' })).total, 1);
  assert.equal(store.get('asset', asset_id).columns[1].field_id, payment);
});

test('session summary separates reads, retries, failures and writes, verifies current states and detects stale pages', async t => {
  const { store, root, payment, order, track, summarize, view, host } = await queryFixture(t);
  const before = await summarize();
  assert.equal(before.total, 0);
  assert.equal(before.coverage, 'not_assessed');
  assert.equal(before.view, 'issues');
  assert.equal(before.issues, 0);
  await assert.rejects(summarize({ view: 'pending' }), /view/u);
  await assert.rejects(summarize({ session_id: 'another' }), /limit/u);
  const other = store.submitKnowledgeProposal({ kind: 'field', documentId: order, operation: 'update',
    before: { description: store.get('field', order).description }, proposal: { description: 'other' }, rationale: 'PRIVATE_REASON', proposer: 'assistant', dshSessionId: 'other' });
  await track('get_knowledge_change', { id: other.id });
  const request = { batch_key: 'mixed', entries: [{ ...entries[0], rationale },
    { ...entries[1], operation: 'invalid', rationale }] };
  const result = await track('submit_proposal_batch', request);
  const created = result.items[0].changeId;
  assert.equal(result.items[1].status, 'failed');
  await track('submit_proposal_batch', request);
  await track('get_knowledge_change', { ids: [other.id, created], view: 'verify' });
  const page = await summarize({ limit: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.issues, 2);
  assert.equal(page.checks, 1);
  assert.equal(page.items[0].source, 'check');
  assert.equal(page.submitted.total, 1);
  assert.equal(page.submitted.pending, 1);
  assert.equal(page.receipt_issues.failed, 2);
  assert.equal(page.truncated, true);
  const tail = await summarize({ limit: 1, cursor: page.next_cursor });
  assert.equal(tail.items[0].id, created);
  assert.equal(tail.items[0].first_receipt_turn, 1);
  assert.equal(tail.truncated, false);
  await assert.rejects(summarize({ view: 'all', cursor: page.next_cursor }), /stale cursor/u);
  assert.doesNotMatch(JSON.stringify([page, tail]), /PRIVATE_REASON|proposal|evidence/u);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  // A new verified submission changes the totals without adding an issue.
  const changed = await track('submit_field_proposal', { operation: 'update', field_id: payment,
    before: { description: store.get('field', payment).description }, proposal: { description: '下单时的状态' }, rationale });
  await assert.rejects(summarize({ cursor: page.next_cursor }), /stale cursor/u);
  const pending = await summarize({ limit: 1 });
  store.reviewKnowledgeProposal('field', created, { by: 'owner' }, 'approved');
  await assert.rejects(summarize({ cursor: pending.next_cursor }), /stale cursor/u);
  let report = await summarize();
  assert.deepEqual(report.submitted, { total: 2, create: 1, update: 1, delete: 0, deleted: 0, published: 2, revised: 0, pending: 0, applying: 0, closed: 0, unverified: 0 });
  assert.equal(report.objects.published, 2);
  assert.equal(report.missing_receipts, 0);
  assert.equal(report.issues, 1);
  assert.deepEqual(report.items.map(row => row.id), [other.id]);
  assert.equal(report.next_cursor, null);
  const full = await summarize({ view: 'all', limit: 2 });
  assert.equal(full.total, 3);
  assert.equal(full.issues, 1);
  assert.deepEqual(full.items.map(row => row.id), [other.id, created]);
  const rest = await summarize({ view: 'all', cursor: full.next_cursor });
  assert.deepEqual(rest.items.map(row => row.id), [changed.id]);
  assert.deepEqual(rest.submitted, report.submitted);
  const update = store.get('change', changed.id);
  const file = join(root, 'changes', update.id + '.yaml');
  writeFileSync(file, JSON.stringify({ ...update, status: 'applying' }));
  report = await summarize();
  assert.equal(report.submitted.applying, 1);
  assert.equal(report.submitted.published, 1);
  const issues = await summarize({ limit: 1 });
  assert.equal(issues.issues, 2);
  assert.equal((await summarize({ cursor: issues.next_cursor })).items[0].status, 'applying');
  const lock = join(root, '.write-lock');
  mkdirSync(lock);
  try {
    report = await summarize();
    assert.equal(report.catalog_incomplete, true);
    assert.equal(report.unknown, 3);
    assert.equal(report.issues, 3);
    assert.equal(report.submitted.published, 0);
  } finally { rmdirSync(lock); }
  unlinkSync(file);
  report = await summarize();
  assert.equal(report.items.find(row => row.id === changed.id).source, 'unknown');
  assert.equal(report.unknown, 1);
  assert.equal(host.released, host.observations);
  host.sessions = () => undefined;
  await assert.rejects(summarize(), /会话记录不可用/u);
});

test('session summary traces revisions without counting old snapshots as current or hiding receipt problems', async t => {
  const { store, root, track, summarize, view, payment } = await queryFixture(t);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const edit = async description => {
    const { read_ref } = await track('get_knowledge', { kind: 'field', id: payment });
    return track('submit_field_proposal', { read_ref, proposal: { description }, rationale });
  };
  const first = await edit('支付记录');
  const receipt = view.events.at(-1);
  const second = await edit('订单支付记录');
  const before = store.get('field', payment);
  const owner = store.editKnowledgeObject({ id: id(82), kind: 'field', documentId: payment, by: 'owner',
    before, after: { ...before, description: '下单时的支付记录' } });
  await track('get_knowledge_change', { id: owner.id });
  const last = await edit('下单时的支付状态');
  const ids = [first.id, second.id, owner.id, last.id];
  const checked = await track('get_knowledge_change', { ids, view: 'verify' });
  assert.deepEqual(checked.items.map(row => row.comparison), ['revised', 'revised', 'revised', 'match']);
  const summary = await summarize({ limit: 1 });
  assert.equal(summary.submitted.revised, 2);
  assert.equal(summary.submitted.unverified, 0);
  assert.equal(summary.submitted.published, 1);
  assert.equal(summary.objects.published, 1);
  assert.equal(summary.checks, 1);
  assert.equal(summary.issues, 0);
  assert.deepEqual(summary.items, []);
  assert.equal(summary.next_cursor, null);
  const all = await summarize({ view: 'all', limit: 2 });
  const tail = await summarize({ view: 'all', cursor: all.next_cursor });
  assert.deepEqual(tail.submitted, summary.submitted);
  assert.deepEqual([...all.items, ...tail.items].map(({ id, comparison, verified, exceptions }) =>
    [id, comparison, verified, exceptions]), checked.items.map(({ id, comparison, verified, exceptions }) =>
    [id, comparison, verified, exceptions]));
  receipt.data.meta.changes[0].read = 'receipt_mismatch';
  const conflict = await summarize();
  assert.equal(conflict.items[0].read, 'receipt_mismatch');
  assert.equal(conflict.submitted.unverified, 1);
  assert.equal(conflict.submitted.revised, 1);
  view.events.splice(view.events.indexOf(receipt), 1);
  assert.equal((await summarize()).items[0].receipt_missing, true);
  unlinkSync(join(root, 'changes', owner.id + '.yaml'));
  const broken = await summarize();
  assert.equal(broken.submitted.revised, 0);
  assert.equal(broken.submitted.unverified, 2);
  assert.equal(broken.unknown, 1);
});

test('joint revisions leave issues only while every difference is linked and settled', async t => {
  const { store, root, track, summarize, wrongBinding } = await queryFixture(t);
  const fields = entries.map(entry => entry.field);
  const asset = { ...wrongBinding, columns: extra };
  const pack = await track('submit_asset_proposal', { asset, fields, rationale });
  store.reviewAssetImport(pack.id, 'approve', { by: 'owner' });
  const before = fields[0];
  const revision = store.editKnowledgeObject({ id: id(71), kind: 'field', documentId: before.id, by: 'owner',
    before, after: { ...before, description: '行号' } });
  const summary = await summarize();
  assert.equal(summary.submitted.revised, 1);
  assert.equal(summary.objects.published, 0);
  assert.equal(summary.issues, 0);
  const path = join(root, 'changes', revision.id + '.yaml');
  writeFileSync(path, stringify({ ...revision, status: 'applying' }));
  const pending = await summarize();
  assert.equal(pending.submitted.unverified, 1);
  assert.equal(pending.items[0].comparison, 'unsettled');
  assert.deepEqual(pending.items[0].exceptions[0].applying, [revision.id]);
  writeFileSync(path, stringify(revision));
  writeFileSync(join(root, 'fields', fields[1].id + '.yaml'), stringify({ ...fields[1], description: '未记录的修改' }));
  const partial = await summarize();
  assert.equal(partial.submitted.revised, 0);
  assert.equal(partial.submitted.unverified, 1);
  assert.deepEqual(partial.items[0].exceptions.map(row => row.later), [[revision.id], undefined]);

  // Only the links of a hidden revision change between the two issue pages.
  writeFileSync(join(root, 'fields', fields[1].id + '.yaml'), stringify(fields[1]));
  await track('get_knowledge_change', { ids: [id(68), id(69)], view: 'verify' });
  const page = await summarize({ limit: 1 });
  assert.equal(page.issues, 2);
  assert.equal(page.submitted.revised, 1);
  const current = store.get('field', before.id);
  store.editKnowledgeObject({ id: id(72), kind: 'field', documentId: before.id, by: 'owner',
    before: current, after: { ...current, description: '明细行号' } });
  await assert.rejects(summarize({ cursor: page.next_cursor }), /stale cursor/u);
  assert.deepEqual((await summarize()).submitted, page.submitted);
});

test('the summary keeps every decision inline when a full page of revision links exceeds the host budget', async t => {
  const { store, summarize } = await queryFixture(t);
  const items = Array.from({ length: 50 }, (_, i) => {
    const document = { type: 'field', id: id(i) };
    const later = Array.from({ length: 24 }, (_, j) => '01K' + String(1000 + 24 * i + j).padStart(23, '0'));
    return { id: id(100 + i), read: 'ok', operation: 'update', status: 'applied', verified: false,
      submitted: true, dsh_session_id: 'query-session', document, targets: [document],
      approved: [{ ...document, comparison: 'different', later }] };
  });
  store.verifySessionChanges = () => ({ items, incomplete: false });
  const page = await summarize({ view: 'all' });
  assert.ok(JSON.stringify(page).length < 50_000);
  assert.deepEqual(page.items.map(row => row.id), items.map(row => row.id));
  assert.equal(page.submitted.revised, 50);
  assert.ok(page.items.every(row => row.comparison === 'revised' && row.receipt_missing &&
    (row.exceptions?.[0].later.length === 24 || row.detail_required)));
  assert.ok(page.items.some(row => row.exceptions));
});

test('oversized summary rows keep association conflicts separate from publication checks', async t => {
  const { store, wrongBinding, track, summarize, view } = await queryFixture(t);
  const fields = Array.from({ length: 20 }, (_, i) => ({
    id: '01K1' + String(i).padStart(22, '0'), name: 'attribute_' + i, semantic_type: 'text',
  }));
  const asset = { ...wrongBinding, columns: fields.map(({ id, name }) => ({ name, field_id: id, data_type: 'TEXT' })) };
  const pack = await track('submit_asset_proposal', { asset, fields, metrics: [], rationale });
  store.reviewAssetImport(pack.id, 'approve', { by: 'owner' });
  view.events.at(-1).data.meta.changes[0].read = 'receipt_mismatch';
  const { items: [row], submitted } = await summarize();
  assert.equal(row.id, pack.id);
  assert.equal(row.detail_required, true);
  assert.equal(row.members, undefined);
  assert.equal(row.read, 'receipt_mismatch');
  assert.equal(row.publication_verified, true);
  assert.equal(row.verified, false);
  assert.equal(submitted.unverified, 1);
});

test('summary flags missing Builder receipts without attributing unlinked sessions', async t => {
  const { store, view, summarize, record, call, context, host } = await queryFixture(t);
  context.agent.session.header = { origin: 'subagent' };
  await assert.rejects(summarize(), /仅限 Semantic 主会话/u);
  context.agent.session.header = { origin: 'user' };
  const child = 'authorized-builder';
  const change = store.submitKnowledgeProposal({ kind: 'field', operation: 'create', document: entries[1].field,
    rationale, proposer: 'dsh-assistant', dshSessionId: child });
  store.reviewKnowledgeProposal('field', change.id, { by: 'owner' }, 'approved');
  const name = 'subagent';
  call(name, { prompt: child }); // interrupted without a result
  const missed = await summarize();
  assert.equal(missed.total, 0);
  assert.equal(missed.receipt_issues.incomplete_batches, 1);
  await record({ name, execute: () => ({}), output: { presentationMeta: () => ({ id: child, role: 'semantic-builder' }),
    render: () => [{ type: 'text', text: 'PRIVATE' }] } }, { prompt: 'field' });
  const result = view.events.at(-1);
  const original = host.sessions();
  host.sessions = () => ({ observeSession: id => id !== child ? original.observeSession(id) : {
    header: { id, parentSession: view.header.id, origin: 'subagent', agentPreset: 'semantic-builder' },
    inheritedEventCount: 0, events: [
      { type: 'turn/end', data: { reason: { kind: 'aborted' } } },
      { type: 'turn/start' },
      { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'PRIVATE' }] } } },
      { type: 'turn/end', data: { reason: { kind: 'completed' } } },
    ], [Symbol.dispose]() {},
  } });
  const recovered = await summarize();
  assert.equal(recovered.items[0].id, change.id);
  assert.equal(recovered.items[0].source, 'builder');
  assert.equal(recovered.items[0].verified, false);
  assert.equal(recovered.items[0].publication_verified, true);
  assert.equal(recovered.submitted.unverified, 1);
  assert.equal(recovered.submitted.published, 0);
  assert.equal(recovered.missing_receipts, 1);
  assert.equal(recovered.receipt_issues.incomplete_batches, 2);
  assert.ok(!JSON.stringify(recovered).includes('PRIVATE'));
  // A missing ID cannot be promoted to a verified handoff just because the snapshot matches.
  result.data.message.content[0].text = 'verified';
  const missing = await summarize();
  assert.equal(missing.items[0].read, 'receipt_missing');
  assert.equal(missing.items[0].publication_verified, true);
  assert.equal(missing.submitted.published, 0);
  const before = store.get('field', change.document.id);
  store.editKnowledgeObject({ id: id(74), kind: 'field', documentId: before.id, by: 'owner',
    before, after: { ...before, description: '备注' } });
  const revised = await summarize();
  assert.equal(revised.items[0].read, 'receipt_missing');
  assert.equal(revised.items[0].comparison, 'revised');
  assert.equal(revised.submitted.unverified, 1);
  assert.equal(revised.submitted.revised, 0);
  result.data.meta = 'another';
  const invalid = await summarize();
  assert.equal(invalid.total, 0);
  assert.equal(invalid.receipt_issues.incomplete_batches, 2);
});

test('owner replacements retain session provenance but do not count as assistant submissions', async t => {
  const { store, track, summarize } = await queryFixture(t);
  const first = await track('submit_asset_proposal', { asset_id, before: { description: null }, proposal: { description: '订单表已核实的原始说明' }, rationale });
  const owner = { by: 'dsh-owner', owner: true };
  const next = store.submitAssetUpdate({ assetId: asset_id, replaces: first.id, proposer: owner.by,
    requestId: 'owner', dshSessionId: 'query-session', before: { description: null }, proposal: { description: '订单表经所有者修订后的说明' }, rationale }, owner);
  store.approveAssetUpdate(next.id, owner);
  assert.equal((await summarize()).total, 1);
  const { items: [prior, replacement] } = await track('get_knowledge_change', { ids: [first.id, next.id], view: 'review' });
  assert.equal(prior.status, 'superseded');
  assert.equal(prior.superseded_by, next.id);
  assert.equal(prior.basis, 'proposal');
  assert.equal(replacement.basis, 'apply');
  const report = await summarize();
  assert.equal(report.submitted.closed, 1);
  assert.equal(report.submitted.published, 0);
  assert.equal(report.checks, 1);
  assert.deepEqual(report.items.map(row => row.id), [first.id]);
  assert.equal((await summarize({ view: 'all' })).items.find(row => row.id === next.id).source, 'check');
});

test('session summary counts import members, handles lost receipts and excludes inherited and mismatched events', async t => {
  const { store, wrongBinding, track, summarize, view } = await queryFixture(t);
  const field = { ...entries[0].field, name: 'shipment_id' };
  const asset = { ...wrongBinding, columns: [
    { name: field.name, data_type: 'TEXT', field_id: field.id }, wrongBinding.columns[0],
  ] };
  const other = store.submitKnowledgeProposal({ kind: 'field', operation: 'create', document: entries[1].field,
    rationale, proposer: 'assistant', dshSessionId: 'other' });
  await track('get_knowledge_change', { id: other.id });
  view.inheritedEventCount = 2;
  const pack = await track('submit_asset_proposal', { asset, fields: [field], metrics: [], rationale });
  const receipt = view.events.at(-1);
  const event = view.events.at(-2);
  event.data.name = 'submit_asset_import';
  assert.equal((await summarize()).missing_receipts, 1, 'retired tool events cannot establish a current receipt');
  event.data.name = 'submit_asset_proposal';
  let report = await summarize();
  assert.equal(report.missing_receipts, 0);
  assert.equal(report.total, 1);
  assert.equal(report.checks, 0);
  assert.equal(report.submitted.pending, 1);
  assert.deepEqual(report.objects, { distinct: 2, joint_members: 1, published: 0 });
  assert.deepEqual(report.items[0].members, [{ type: 'field', id: field.id }]);
  store.reviewAssetImport(pack.id, 'approve', { by: 'owner' });
  report = await summarize();
  assert.equal(report.submitted.published, 1);
  assert.equal(report.objects.published, 2);
  assert.deepEqual(report.items, []);
  assert.equal(report.truncated, false);
  assert.deepEqual((await summarize({ view: 'all' })).items[0].members, [{ type: 'field', id: field.id }]);
  receipt.data.meta.changes[0].document.id = 'unrelated';
  report = await summarize();
  assert.equal(report.unknown, 1);
  assert.equal(report.submitted.published, 0);
  view.events.splice(view.events.indexOf(receipt), 1);
  report = await summarize();
  assert.equal(report.receipt_issues.unknown, 1);
  assert.equal(report.missing_receipts, 1);
  assert.equal(report.items[0].id, pack.id);
  assert.equal(report.items[0].receipt_missing, true);
  assert.equal(report.items[0].verified, true);
});

test('missing operation and misplaced update arguments identify the exact input without guessing the intent', async t => {
  const { validate, run, view, store, payment } = await queryFixture(t);
  const metric = { kind: 'metric', metric: atomic };
  const incomplete = { ...metric, key: 'mt16_totalgoals' };
  const edit = { kind: 'field', operation: 'update', field_id: payment, before: { description: store.get('field', payment).description }, proposal: { description: '订单的支付状态' } };
  const single = await validate({ ...metric, include_candidate: true });
  const { items } = await validate({ entries: [
    incomplete, { key: 'wrong', ...edit, field: {} }, { key: 'missing', kind: 'field', operation: 'update' },
    { key: 'reason', ...edit, rationale }, { key: 'valid', ...edit },
  ] });
  const visible = JSON.parse(view.events.at(-1).data.message.content[0].text.split('\n').at(-1));
  assert.deepEqual(visible.items, items);
  assert.deepEqual(items.map(item => item.key), ['mt16_totalgoals', 'wrong', 'missing', 'reason', 'valid']);
  assert.deepEqual(items.slice(0, 4).map(i => i.diagnostics[0].path), ['/operation', '/field', '/field_id', '/rationale']);
  assert.ok(items[4].candidate_ref);
  for (const result of [single, items[0]]) {
    assert.equal(result.ok, false);
    assert.equal(result.candidate_ref, undefined);
    assert.equal(result.diagnostics[0].path, '/operation');
    assert.match(result.diagnostics[0].message, /缺少.*create.*update/u);
  }
  assert.ok((await validate({ ...metric, operation: 'create' })).candidate_ref);
  await assert.rejects(validate({ entries: [incomplete], kind: 'metric' }), /\/kind.*entries.*include_candidate/u);
  await assert.rejects(run('submit_proposal_batch', { batch_key: 'bad', entries: [incomplete], operation: 'create' }),
    /\/operation.*batch_key.*entries/u);
  await assert.rejects(run('submit_metric_proposal', { operation: 'update', metric: atomic, rationale }),
    /\/metric .*metric_id.*proposal/u);
  await assert.rejects(run('submit_metric_proposal', { metric: atomic, rationale }), /\/operation.*create.*update/u);
  await assert.rejects(run('submit_field_proposal', { operation: 'update', field_id: payment, rationale }),
    /\/proposal.*补丁/u);
  await assert.rejects(run('submit_asset_proposal', { asset_id, rationale }), /\/proposal.*column_patch/u);
  await assert.rejects(run('submit_asset_proposal', { asset_id: '  ', proposal: {}, rationale }), /\/asset_id/u);
  const partial = { asset_id, column_patch: [{ name: 'status', property: 'notes' }] };
  await assert.rejects(run('submit_asset_proposal', { ...partial, rationale }),
    /column_patch\[0\].after.*\/column_patch\/0\/before.*原值.*null/u);
  await assert.rejects(validate({ ...partial, kind: 'asset', operation: 'update' }), /\/column_patch\/0\/before.*原值.*null/u);
  assert.deepEqual(store.listProposalBatches(), []);
  assert.deepEqual(store.list('change'), []);
});

test('independent updates and reviewed creates share a batch, corrected failures alone get a new key', async t => {
  const { validate, run, store, payment, order } = await queryFixture(t);
  const { items: [created] } = await validate({ entries: [entries[0]] });
  const change = { kind: 'field', operation: 'update', field_id: payment, before: { description: store.get('field', payment).description }, proposal: { description: '下单时支付状态' } };
  const fix = { key: 'fix', kind: 'field', field_id: order, before: { description: store.get('field', order).description }, proposal: { description: '订单号，前导零有意义' }, rationale };
  const batch = { batch_key: 'mixed', entries: [
    { key: created.key, candidate_ref: created.candidate_ref, rationale }, { key: 'status', ...change, rationale }, fix,
    { key: 'no-diff', ...change, field_id: order, before: { description: store.get('field', order).description }, proposal: { description: store.get('field', order).description }, rationale },
  ] };
  const submit = input => run('submit_proposal_batch', input);
  const receipt = await submit(batch);
  const [added, updated, failed, same] = receipt.items;
  assert.deepEqual(receipt.items.map(i => i.status), ['pending', 'pending', 'failed', 'failed']);
  assert.equal(store.get('change', added.changeId).document.id, created.document.id);
  assert.deepEqual(store.get('change', updated.changeId).proposal, change.proposal);
  assert.equal(failed.key, 'fix');
  assert.equal(failed.changeId, undefined);
  assert.equal(failed.retryable, false);
  assert.equal(failed.diagnostics[0].path, '/operation');
  assert.match(failed.diagnostics[0].message, /create.*update.*field_id.*proposal/u);
  assert.match(proposalBatchTool(store).output.render(batch, receipt)[0].text, /fix .*\/operation.*create.*update/u);
  assert.match(same.diagnostics[0].code, /NO_CHANGE$/u);
  assert.deepEqual(await submit(batch), receipt);
  const remaining = [{ ...fix, operation: 'update' }];
  await assert.rejects(submit({ ...batch, entries: remaining }), /BATCH_REQUEST_CONFLICT/u);
  const { items: [corrected] } = await submit({ batch_key: 'corrected', entries: remaining });
  assert.equal(corrected.status, 'pending');
  assert.deepEqual(store.get('change', corrected.changeId).proposal, fix.proposal);
  assert.equal(store.list('change').length, 3);
});

test('ordinary updates protect values read before another session publishes, including preflight references', async t => {
  const { store, payment, track, validate } = await queryFixture(t);
  store.saveAutoReviewPolicy({ enabled: true }, null, { owner: true, by: 'owner' });
  const kind = 'field';
  const { document } = await track('get_knowledge', { kind, id: payment });
  const edit = { operation: 'update', field_id: payment, proposal: { aliases: ['付款状态'] } };
  const before = { aliases: document.aliases ?? null };
  const { candidate_ref } = await validate({ kind, ...edit, before });
  assert.ok(candidate_ref);
  const [aliases, description] = (await validate({ entries: [
    { key: 'alias', kind, ...edit, before },
    { key: 'desc', kind, ...edit, proposal: { description: '付款时状态' }, before: { description: document.description } },
  ] })).items;
  const tool = knowledgeProposalTool(new KnowledgeStore(store.catalogRoot), kind);
  const other = await tool.execute({ ...edit, before, proposal: { aliases: ['支付结果'] }, rationale },
    { agent: { session: { id: 'other' } }, signal: new AbortController().signal });
  assert.equal(other.verification.verified, true);
  const submit = args => track('submit_field_proposal', { ...args, rationale });
  await assert.rejects(submit(edit), /\/before/u);
  await assert.rejects(submit({ ...edit, before }), /\/before\/aliases.*重读.*重算/u);
  await assert.rejects(submit({ candidate_ref }), /\/before\/aliases/u);
  const stale = await validate({ kind, ...edit, before });
  assert.equal(stale.ok, false);
  assert.equal(stale.candidate_ref, undefined);
  const mixed = await track('submit_proposal_batch', { batch_key: 'mixed', entries:
    [aliases, description].map(({ key, candidate_ref }) => ({ key, candidate_ref, rationale })) });
  assert.equal(mixed.items[0].diagnostics[0].path, '/before/aliases');
  assert.equal(mixed.items[0].retryable, false);
  assert.equal(mixed.items[1].verification.verified, true);
  const { items } = await track('get_knowledge', { kind: 'asset', id: asset_id, expand: 'references', view: 'full' });
  const latest = items.find(item => item.id === payment).document;
  assert.deepEqual(latest.aliases, ['支付结果']);
  assert.equal(latest.description, '付款时状态');
  assert.deepEqual(store.get('change', mixed.items[1].changeId).proposal_base.aliases, latest.aliases);
  const merged = await submit({ ...edit, before: { aliases: latest.aliases },
    proposal: { aliases: [...latest.aliases, '付款状态'] } });
  assert.equal(merged.verification.verified, true);
  assert.deepEqual(store.get(kind, payment).aliases, ['支付结果', '付款状态']);
  assert.equal(store.list('change').length, 3);
});

test('batch reads guard every changed dimension and asset request replay checks the original baseline', async t => {
  const { store, root, track, validate } = await queryFixture(t);
  store.saveAutoReviewPolicy({ enabled: true }, null, { owner: true, by: 'owner' });
  const domain = { id: '01K00000000000000000000020', title: '账期', summary: '按月', body: '按自然月', status: 'active' };
  seedDocument(root, 'metric', atomic);
  seedDocument(root, 'domain', domain);
  const edits = [];
  for (const [kind, id, prop] of [['asset', asset_id, 'description'], ['metric', atomic.id, 'description'], ['domain', domain.id, 'body']]) {
    const { items: [{ document }] } = await track('get_knowledge', { kind, ids: [id] });
    edits.push({ key: kind, kind, operation: 'update', [kind + '_id']: id, before: { [prop]: document[prop] ?? null },
      proposal: { [prop]: '经核对的订单数据新版说明' }, rationale });
  }
  const first = store.submitProposalBatch('builder', 'first', edits);
  assert.ok(first.items.every(item => item.status === 'automatic-applied'));
  const stale = await track('submit_proposal_batch', { batch_key: 'stale', entries: edits.map(item =>
    ({ ...item, proposal: { [Object.keys(item.proposal)[0]]: '另一会话的订单数据说明' } })) });
  assert.deepEqual(stale.items.map(item => item.diagnostics[0].path), ['/before/description', '/before/description', '/before/body']);
  const draft = { kind: 'asset', operation: 'update', asset_id, proposal: { description: null, display_name: '订单' } };
  for (const before of [{ description: '经核对的订单数据新版说明' }, { description: '经核对的订单数据新版说明', display_name: null, columns: [] }]) {
    const invalid = await validate({ ...draft, before });
    assert.equal(invalid.ok, false);
    assert.match(invalid.diagnostics[0].path, /^\/before/u);
  }
  const input = { request_id: 'remove', asset_id, proposal: draft.proposal, before: { description: '经核对的订单数据新版说明', display_name: null }, rationale };
  const submit = args => track('submit_asset_proposal', args);
  const result = await submit(input);
  assert.equal(result.verification.verified, true);
  assert.equal(store.get('asset', asset_id).description, undefined);
  assert.deepEqual(await submit(input), result);
  await assert.rejects(submit({ ...input, before: { ...input.before, description: null } }), /ASSET_UPDATE_REQUEST_CONFLICT/u);
});

test('direct and referenced updates preserve the same decisions, patches, evidence and approved documents', async t => {
  async function exercise(preflight) {
    const { store, root, run, validate, payment, order } = await queryFixture(t);
    const domain = { id: '01K00000000000000000000020', title: '结算口径', summary: '按月', body: '账单按月结算', status: 'active' };
    seedDocument(root, 'metric', atomic);
    seedDocument(root, 'domain', domain);
    store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
    const evidence = [{ source: 'user', detail: '确认账期、口径及订单快照' }];
    const results = [];
    for (const [kind, id, patch] of [
      ['field', payment, { before: { description: store.get('field', payment).description }, proposal: { description: '下单时的支付状态' } }],
      ['metric', atomic.id, { before: { description: null }, proposal: { description: '明细行数，不按订单去重' } }],
      ['domain', domain.id, { before: { summary: domain.summary }, proposal: { summary: '按自然月结算' } }],
      ['asset', asset_id, { before: { description: null }, proposal: { description: '按销售订单明细行记录的下单快照' } }],
      ['asset', asset_id, { column_patch: [{ name: 'status', property: 'notes', before: null, after: '下单时记录' }] }],
    ]) {
      const target = { [kind + '_id']: id };
      const payload = preflight ? { candidate_ref: (await validate({ kind, operation: 'update', ...target, ...patch })).candidate_ref } : patch;
      const receipt = await run('submit_' + kind + '_proposal',
        { ...(!preflight && { ...target, operation: 'update' }), ...payload, rationale, evidence });
      const change = store.get('change', receipt.id);
      assert.equal(receipt.status, 'automatic-applied');
      assert.equal(receipt.verification.verified, true);
      assert.equal(change.dsh_session_id, 'query-session');
      assert.deepEqual(change.evidence, evidence);
      assert.equal(change.rationale, rationale);
      assert.deepEqual(change.column_patch, patch.column_patch);
      if (patch.proposal) assert.deepEqual(change.proposal, patch.proposal);
      assert.deepEqual(store.get(kind, id), change.apply.after);
      results.push([change.document, change.proposal_base, change.proposal, change.apply.after]);
    }
    const edits = [
      { key: 'orders', kind: 'field', operation: 'update', field_id: order, before: { description: store.get('field', order).description }, proposal: { description: '保留订单号前导零' } },
      { key: 'billing', kind: 'domain', operation: 'update', domain_id: domain.id, before: { body: domain.body }, proposal: { body: '以自然月为账期' } },
    ];
    const items = preflight ? (await validate({ entries: edits })).items.map(({ key, candidate_ref }) => ({ key, candidate_ref })) : edits;
    const receipt = await run('submit_proposal_batch', { batch_key: 'billing', entries: items.map(item => ({ ...item, rationale, evidence })) });
    for (const [i, item] of receipt.items.entries()) {
      const change = store.get('change', item.changeId);
      assert.equal(item.verification.verified, true);
      assert.deepEqual(change.proposal, edits[i].proposal);
      assert.deepEqual(change.evidence, evidence);
      assert.deepEqual(store.get(item.document.type, item.document.id), change.apply.after);
      results.push([item.key, item.status, change.document, change.proposal_base, change.apply.after]);
    }
    assert.equal(store.list('change').length, 7);
    assert.ok(validateCatalog(root).ok);
    return results;
  }
  assert.deepEqual(await exercise(false), await exercise(true));
});

test('a candidate reference requires the original successful event pair, shape, target and unmodified arguments', async t => {
  const { validate, run, view, store, order, context, host } = await queryFixture(t);
  const draft = { kind: 'field', operation: 'create', field: { name: 'order_source', semantic_type: 'enum',
    aliases: { item: '原  始' }, enum_values: [{ value: '01' }, { value: 1 }] } };
  const { candidate_ref, document, candidate } = await validate(draft);
  assert.match(candidate_ref, /^c_[a-f0-9]{24}$/u);
  assert.equal(candidate, undefined);
  assert.equal((await validate({ ...draft, field: {} })).candidate_ref, undefined);
  assert.deepEqual(store.list('change'), []);
  const original = structuredClone(view);
  const submit = (extra = {}) => run('submit_field_proposal', { candidate_ref, rationale, ...extra });
  const reject = async alter => {
    Object.assign(view, structuredClone(original));
    alter(view.events[0], view.events[1]);
    await assert.rejects(submit(), /CANDIDATE_.*预检/u);
    assert.deepEqual(store.list('change'), []);
  };
  await reject(() => { view.inheritedEventCount = 2; });
  await reject(() => { delete view.inheritedEventCount; });
  await reject((_, result) => { delete result.seq; });
  await reject((call, result) => { delete call.data.step; delete result.data.step; });
  await reject(call => { call.data.name = 'get_knowledge'; });
  await reject(call => { call.data.arguments = call.data.arguments.replace('order_source', 'other'); });
  await reject((_, result) => { result.data.message.isError = true; });
  await reject((_, result) => { result.data.message.content[0].text = result.data.message.content[0].text.replace(document.id, order); });
  await reject((_, result) => { result.data.message.content[0].text = result.data.message.content[0].text.replace('"ok":true', '"ok":false'); });
  await reject((_, result) => { result.sourceEventSeqs = [2]; });
  await reject((_, result) => { result.data.step++; });
  await reject((_, result) => { result.seq = 99; });
  await reject((_, result) => { view.events.push(structuredClone(result)); });
  await reject(() => { context.agent.session.id = view.header.id = 'different'; });
  context.agent.session.id = original.header.id;
  Object.assign(view, original);
  await assert.rejects(submit({ field: draft.field }), /candidate_ref/u);
  await assert.rejects(submit({ candidate_ref: 'c_' + '0'.repeat(24) }), /CANDIDATE_REFERENCE/u);
  await assert.rejects(submit({ operation: 'update', field_id: order }), /CANDIDATE_REFERENCE/u);
  await assert.rejects(run('submit_domain_proposal', { candidate_ref, rationale }), /CANDIDATE_REFERENCE/u);
  await assert.rejects(run('submit_asset_proposal', { candidate_ref, rationale }), /CANDIDATE_REFERENCE/u);
  assert.deepEqual(store.list('change'), []);
  const result = await submit();
  assert.equal(result.document_id, document.id);
  assert.deepEqual(store.get('change', result.id).proposal, { ...draft.field, id: document.id, aliases: ['原  始'],
    enum_values: [{ value: '01' }, { value: '1' }] });
  assert.equal(host.observations, host.released);
});

test('reference batches bind each key and recover an accepted change even without the session', async t => {
  const { validate, run, store, host, root, query } = await queryFixture(t);
  const ref = await query('SELECT COUNT(*) FROM orders');
  const draft = entries.map(({ field: { id, ...field }, ...entry }) => ({ ...entry, field }));
  const { items } = await validate({ entries: [...draft, { ...draft[0], key: 'invalid', field: {} }], include_candidate: true });
  assert.ok(items[0].candidate_ref && items[1].candidate_ref);
  assert.equal(items[2].candidate_ref, undefined);
  assert.ok(items[2].diagnostics[0].path);
  assert.equal(store.listProposalBatches().length, 0);
  const valid = items.slice(0, 2).map(({ key, candidate_ref }) => ({ key, candidate_ref, rationale, evidence: [queryLog(ref)] }));
  const request = { batch_key: 'refs', entries: [
    valid[1], { ...valid[0], candidate_ref: valid[1].candidate_ref },
    { ...valid[0], key: 'invalid', field: draft[0].field }, { key: 'null', candidate_ref: null, rationale },
  ] };
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const submit = args => run('submit_proposal_batch', args);
  const batch = await submit(request);
  assert.equal(host.observations, 1);
  assert.equal(batch.items[0].verification.verified, true);
  assert.deepEqual(store.get('field', items[1].document.id), items[1].candidate);
  assert.equal(store.get('change', batch.items[0].changeId).evidence[0].query_ref, ref);
  for (const item of batch.items.slice(1)) {
    assert.equal(item.status, 'failed');
    assert.equal(item.diagnostics[0].path, '/candidate_ref');
  }
  const path = join(root, '.proposal-batches', batch.id + '.json');
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  delete saved.entries[0].accepted;
  delete saved.entries[1].failure;
  writeFileSync(path, JSON.stringify(saved));
  assert.equal(store.retryProposalBatchItem(batch.id, valid[0].key).items[1].diagnostics[0].code, 'CANDIDATE_SESSION_UNAVAILABLE');
  host.sessions = () => undefined;
  const replay = await submit({ ...request, entries: [...request.entries].reverse() });
  assert.equal(replay.items[0].changeId, batch.items[0].changeId);
  assert.equal(replay.items[0].status, 'automatic-applied');
  assert.equal(replay.items[0].verification.verified, false);
  assert.equal(replay.items[1].status, 'failed');
  await assert.rejects(submit({ ...request, entries: [valid[1], valid[0], ...request.entries.slice(2)] }), /BATCH_REQUEST_CONFLICT/u);
  assert.equal(store.list('change').length, 1);
});

test('referenced column patches retain before checks, evidence and the original decision on request replay', async t => {
  const { validate, run, store, host, query } = await queryFixture(t);
  const evidence = [queryLog(await query('SELECT COUNT(*) FROM orders'))];
  const column_patch = [{ name: 'status', property: 'notes', before: null, after: '支付状态' }];
  const draft = { kind: 'asset', operation: 'update', asset_id, column_patch };
  const { candidate_ref } = await validate(draft);
  const another = await validate(draft);
  const input = { request_id: 'column', candidate_ref, rationale, evidence };
  const submit = extra => run('submit_asset_proposal', { ...input, ...extra });
  await assert.rejects(submit({ column_patch }), /candidate_ref/u);
  await assert.rejects(submit({ asset_id: 'sales.other' }), /CANDIDATE_REFERENCE/u);
  await assert.rejects(submit({ evidence: [queryLog('q_' + '1'.repeat(12))] }), /QUERY_REFERENCE/u);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const first = await submit();
  assert.equal(first.verification.verified, true);
  const record = store.getAssetUpdate(first.id);
  assert.deepEqual(record.column_patch, column_patch);
  assert.equal(record.candidate_ref, candidate_ref);
  assert.equal(record.apply.after.columns[1].notes, '支付状态');
  assert.equal(validateCandidate('change', { ...record, candidate_ref: 'forged' }).ok, false);
  const { request_id, ...unbound } = record;
  assert.equal(validateCandidate('change', unbound).ok, false);
  await assert.rejects(submit({ request_id: 'other', candidate_ref: another.candidate_ref }), /ASSET_UPDATE_COLUMN_CONFLICT/u);
  host.sessions = () => undefined;
  assert.deepEqual(await submit(), first);
  await assert.rejects(submit({ candidate_ref: another.candidate_ref }), /ASSET_UPDATE_REQUEST_CONFLICT/u);
  await assert.rejects(submit({ rationale: 'different' }), /ASSET_UPDATE_REQUEST_CONFLICT/u);
  assert.equal(store.list('change').length, 1);
});

test('SQLite physical names survive joint registration, binding lookup, queries and targeted edits', async t => {
  const { path, sources, record, validate, run, track, root, store } = await queryFixture(t);
  const db = new DatabaseSync(path);
  try {
    db.exec('CREATE TABLE inventory ("@id" INTEGER PRIMARY KEY, "#_Records" INTEGER, "_Records" INTEGER, ' +
      '"＃_Records " INTEGER, "Net ""USD""" REAL); INSERT INTO inventory VALUES (1, 37, 42, 52, 6.5)');
  } finally { db.close(); }
  const { databases: [{ id: database_id }] } = await sources.list();
  const sqlite = (name, args) => record(sqliteTools(sources, { workbench: true }).find(tool => tool.name === name),
    { database_id, ...args });
  const { relations: [table] } = await sqlite('get_sqlite_schema', { table: 'inventory' });
  const names = ['@id', '#_Records', '_Records', '＃_Records ', 'Net "USD"'];
  assert.deepEqual(table.columns.map(c => c.name), names);
  const fields = ['item_id', 'incoming', 'outgoing', 'reserved', 'net_usd'].map((name, i) =>
    ({ id: i ? '@' + name : '@id', name, semantic_type: i ? 'measure' : 'identifier' }));
  const columns = table.columns.map(({ name, type }, i) => ({ name, data_type: type, field_id: fields[i].id }));
  const asset = { id: 'sales.inventory', database: 'sales', table_name: table.name, source_system: 'sqlite',
    kind: table.kind, columns, grain_columns: [['@id']], partitioning: { keys: ['#_Records'] } };
  const draft = { kind: 'asset', operation: 'create', asset, fields };
  const blocked = await validate({ ...draft, asset: { ...asset, columns: [...columns, { ...columns[1], name: 'unit.price' }] } });
  assert.equal(blocked.candidate_ref, undefined);
  assert.ok(blocked.diagnostics.some(d => d.path === '/asset/columns/5/name' && /unit\.price.*半角点号.*勿改名/u.test(d.message)));
  const check = await validate(draft);
  assert.ok(check.ok, JSON.stringify(check.diagnostics));
  const { id } = await run('submit_asset_proposal', { candidate_ref: check.candidate_ref, rationale: '库存表及全部列' });
  const before = { ...asset, columns: columns.map(c => ({ ...c, field_id: check.local_ids[c.field_id] })) };
  assert.deepEqual(store.reviewAssetImport(id, 'approve', { by: 'owner' }).apply.after, before);
  const { items: [saved, ...bindings] } = await track('get_knowledge', { kind: 'asset', id: asset.id, expand: 'references', view: 'full' });
  assert.deepEqual(saved.document, { ...before, columns: columns.map((c, i) => ({ ...c, field_id: fields[i].name })) });
  assert.deepEqual(bindings.map(b => b.via), names.map((column, i) => [{ from: { kind: 'asset', id: asset.id },
    path: '/columns/' + i + '/field_id', column }]));
  const { items: [lookup] } = await track('search_knowledge', { kind: 'field', queries: [{ key: 'counts', query: '#_Records' }] });
  assert.equal(lookup.status, 'candidates');
  assert.deepEqual(lookup.candidates.map(c => c.bindings[0].column).sort(), ['#_Records', '＃_Records ']);
  const select = bindings.map(b => 't."' + b.via[0].column.replaceAll('"', '""') + '"').join(', ');
  const result = await sqlite('query_sqlite', { sql: 'SELECT ' + select + ' FROM inventory AS t' });
  assert.deepEqual(result.columns, names);
  assert.deepEqual(result.rows, [[1, 37, 42, 52, 6.5]]);

  const update = { kind: 'asset', operation: 'update', asset_id: asset.id };
  const missing = await validate({ ...update, before: { columns: before.columns },
    proposal: { columns: before.columns.filter(c => c.name !== '#_Records') } });
  assert.ok(missing.diagnostics.some(d => d.path === '/partitioning/keys/0'));
  const patch = { name: '#_Records', property: 'notes', before: null, after: '入库' };
  const trimmed = await validate({ ...update, column_patch: [{ ...patch, name: '＃_Records' }] });
  assert.equal(trimmed.diagnostics[0].path, '/column_patch/0/name');
  const receipt = await run('submit_asset_proposal', { asset_id: asset.id, column_patch: [patch], rationale: '说明入库列' });
  const { basis } = store.preflightAssetUpdate(receipt.id);
  const applied = store.approveAssetUpdate(receipt.id, { by: 'owner', basis });
  const after = structuredClone(before);
  after.columns[1].notes = patch.after;
  assert.deepEqual(applied.apply.before, before);
  assert.deepEqual(applied.apply.after, after);
  assert.deepEqual(new KnowledgeStore(root).get('asset', asset.id), after);
  assert.ok(validateCatalog(root).ok);
});

test('joint preflight and submission reject the former untyped package even with a matching receipt', async t => {
  const { store, wrongBinding, validate, record, run } = await queryFixture(t);
  const field = { ...entries[0].field, name: 'shipment_id' };
  const asset = { ...wrongBinding, columns: [{ name: field.name, data_type: 'TEXT', field_id: field.id }] };
  const pack = { asset, fields: [field], metrics: [] };
  await assert.rejects(validate(pack), /kind=asset.*operation=create/u);
  const receipt = store.validateAssetImportCandidate(pack);
  assert.equal(receipt.ok, true);
  const preflight = knowledgeDiscoveryTools(store).find(tool => tool.name === 'validate_knowledge_candidate');
  const old = await record({ ...preflight, execute: (args, exec) => referencedReceipt(exec, 'import', args, pack, receipt) }, pack);
  await assert.rejects(run('submit_asset_proposal', { candidate_ref: old.candidate_ref, rationale }), /CANDIDATE_REFERENCE/u);
  assert.deepEqual(store.list('change'), []);
});

test('mixed reference keys fail per entry and exact string enum baselines survive read updates and replay', async t => {
  const { validate, track, run, store, payment, order, host } = await queryFixture(t);
  const before = store.get('field', payment);
  const enum_values = [{ value: '0' }, { value: '01' }];
  const edit = { kind: 'field', operation: 'update', field_id: payment, proposal: { enum_values } };
  const { read_ref } = await track('get_knowledge', { kind: 'field', id: payment });
  const mixed = { read_ref, ...edit, before: { enum_values: before.enum_values } };
  const { items: [bad, good] } = await validate({ entries: [
    { ...mixed, key: 'bad' }, { key: 'ok', read_ref, proposal: edit.proposal },
  ] });
  assert.match(bad.diagnostics[0].message, /移除.*kind.*operation.*field_id.*before.*read_ref/u);
  assert.ok(!bad.candidate_ref && good.candidate_ref);
  const candidate_ref = good.candidate_ref;
  await assert.rejects(run('submit_field_proposal', { candidate_ref, field_id: order, operation: 'update', rationale }),
    /移除.*field_id.*operation.*candidate_ref/u);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const send = () => run('submit_proposal_batch', { batch_key: 'mixed-keys', entries: [
    { key: 'bad', candidate_ref, kind: 'field', operation: 'update', rationale },
    { ...mixed, rationale }, { candidate_ref, rationale, evidence: [{ source: 'user', detail: '编码' }] },
  ] });
  const result = await send();
  assert.match(result.items[0].diagnostics[0].message, /移除.*kind.*operation/u);
  assert.match(result.items[1].diagnostics[0].message, /移除.*field_id.*before/u);
  assert.ok(result.items[2].verification.verified);
  assert.deepEqual(await send(), result);
  assert.equal(store.list('change').length, 1);
  assert.deepEqual(store.get('field', payment), { ...before, enum_values });
  const wrong = await validate({ ...edit, before: { enum_values: [{ value: 0 }, { value: '01' }] },
    proposal: { enum_values: [{ value: '0', label: '未知' }, { value: '01' }] } });
  assert.equal(wrong.diagnostics[0].code, 'UPDATE_BEFORE_CONFLICT');
  assert.match(wrong.diagnostics[0].message, /重读.*read_ref/u);
  const fresh = await track('get_knowledge', { kind: 'field', id: payment });
  const saved = await run('submit_field_proposal', { read_ref: fresh.read_ref, proposal: { enum_values: before.enum_values }, rationale });
  assert.deepEqual(store.get('change', saved.id).apply.before.enum_values, enum_values);
  host.sessions = () => undefined;
  const missing = await run('submit_proposal_batch', { batch_key: 'unavailable', entries: [
    { ...mixed, rationale }, { read_ref: fresh.read_ref, proposal: edit.proposal, rationale },
  ] });
  assert.deepEqual(missing.items.map(item => [item.retryable, item.diagnostics[0].code]),
    [[false, 'READ_REFERENCE'], [true, 'CANDIDATE_SESSION_UNAVAILABLE']]);
});

test('joint repairs cannot switch a published name or adopt a removed member as a live dependency', async t => {
  const { validate, store, root, wrongBinding, order } = await queryFixture(t);
  const field = entries[0].field;
  const fields = [field, entries[1].field, { id: '@unused', name: 'unused_code', semantic_type: 'text' }];
  const asset = { ...wrongBinding, columns: [{ ...wrongBinding.columns[0], field_id: 'order_id' }, ...extra] };
  const input = { kind: 'asset', operation: 'create', asset, fields };
  const broken = await validate({ ...input, metrics: [{ ...atomic, id: '@bad', parent_metric_ids: ['@missing'] }] });
  assert.equal(broken.diagnostics[0].code, 'INVALID_LOCAL_REFERENCE');
  assert.equal(broken.repair_ref, undefined);
  const { repair_ref } = await validate(input);
  assert.ok(repair_ref);
  await assert.rejects(validate({ repair_ref, remove: [field.id, '@unused'] }), /仍引用已移除成员/u);
  const before = store.get('field', order);
  store.editKnowledgeObject({ kind: 'field', documentId: order, id: id(101), before,
    after: { ...before, name: 'renamed_order' }, by: 'owner' });
  seedDocument(root, 'field', { ...before, id: id(7) });
  await assert.rejects(validate({ repair_ref, remove: ['@unused'] }), /原依赖身份/u);
});

test('joint repairs replay the failed event, replace complete members and publish only the checked package', async t => {
  const { validate, run, query, view, store, root, wrongBinding, order } = await queryFixture(t);
  const field = { id: '@code', name: 'shipment_code', semantic_type: 'identifier' };
  const metric = { ...atomic, id: '@count', calculation: { type: 'aggregate', expression: {
    function_id: 'count', operands: [{ field_id: field.id }] } } };
  const asset = { ...wrongBinding, tags: ['old'], columns: [
    { ...wrongBinding.columns[0], field_id: 'order_id' }, { name: 'n', data_type: 'INTEGER', metric_id: metric.id },
  ] };
  const failed = await validate({ kind: 'asset', operation: 'create', asset,
    fields: [{ ...field, description: '过时说明' }], metrics: [{ ...metric, name: '旧计数' }, { ...atomic, id: '@unused' }] });
  const { repair_ref } = failed;
  assert.ok(repair_ref && !failed.candidate_ref);
  assert.match(failed.diagnostics.find(x => x.code === 'ASSET_IMPORT_UNUSED_MEMBER').message, /@unused.*remove/u);
  const fix = { repair_ref, remove: ['@unused'], fields: [field], metrics: [metric],
    asset_patch: { tags: null, usage_notes: ['按运单去重'] }, include_candidate: true };
  const submit = candidate_ref => run('submit_asset_proposal', { candidate_ref, rationale });
  await assert.rejects(submit(repair_ref), /CANDIDATE_REFERENCE.*repair_ref/u);
  await assert.rejects(validate({ repair_ref }), /没有实际修正/u);
  await assert.rejects(validate({ ...fix, asset_patch: { id: 'other' } }), /asset_patch\/id/u);
  await assert.rejects(validate({ ...fix, fields: [{ ...field, id: '@count' }] }), /fields\/0\/id/u);
  await assert.rejects(validate({ ...fix, remove: ['@count'] }), /只能移除或替换一次/u);
  const dangling = await validate({ repair_ref, remove: ['@count', '@unused'] });
  assert.ok(!dangling.candidate_ref && dangling.diagnostics.some(d => d.code === 'INVALID_LOCAL_REFERENCE'));
  view.inheritedEventCount = 2;
  await assert.rejects(validate(fix), /repair_ref/u);
  view.inheritedEventCount = 0;
  const checked = await validate(fix);
  assert.ok(checked.candidate_ref, JSON.stringify(checked.diagnostics));
  const { local_ids: ids, candidate_ref } = checked;
  assert.deepEqual(Object.keys(ids), ['@code', '@count']);
  const original = view.events[0].data.arguments;
  view.events[0].data.arguments = original.replace('旧计数', '其他');
  await assert.rejects(submit(candidate_ref), /CANDIDATE_REFERENCE/u);
  view.events[0].data.arguments = original;
  assert.deepEqual(store.list('change'), []);
  const evidence = [queryLog(await query('SELECT COUNT(*) FROM shipments'))];
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const receipt = await run('submit_asset_proposal', { candidate_ref, rationale, evidence });
  assert.ok(receipt.verification.verified);
  const saved = store.get('change', receipt.id);
  assert.equal(saved.evidence[0].query_ref, evidence[0].query_ref);
  assert.deepEqual(saved.import_dependencies.map(x => x.id), [order]);
  assert.deepEqual(saved.apply.after, checked.candidate.asset);
  assert.deepEqual(saved.apply.fields_after, [{ ...field, id: ids['@code'] }]);
  assert.deepEqual(saved.apply.metrics_after, checked.candidate.metrics);
  assert.equal(saved.apply.after.tags, undefined);
  assert.deepEqual(saved.apply.after.usage_notes, fix.asset_patch.usage_notes);
  assert.equal(store.get('metric', ids['@count']).calculation.expression.operands[0].field_id, ids['@code']);
  assert.equal(store.get('asset', asset.id).columns[1].metric_id, ids['@count']);
  assert.ok(validateCatalog(root).ok);
});

test('a wide joint reference reproduces all original bindings and runs current guards, evidence and dependency checks', async t => {
  const { validate, run, host, store, root, wrongBinding, order, query, sources } = await queryFixture(t);
  const fields = Array.from({ length: 20 }, (_, i) => ({
    id: '@f' + i, name: 'attribute_' + i, semantic_type: 'text', description: '保留  文本 ' + i,
  }));
  const metrics = [{ ...atomic, id: '@total', calculation: { type: 'aggregate', expression: {
    function_id: 'count', operands: [{ field_id: '@f0' }] } } }];
  const asset = { ...wrongBinding, columns: [wrongBinding.columns[0], ...fields.map(field => ({
    name: field.name, data_type: 'TEXT', field_id: field.id })), { name: 'rows', data_type: 'INTEGER', metric_id: '@total' }] };
  const args = { kind: 'asset', operation: 'create', fields, metrics, asset };
  const failed = await validate({ ...args, fields: fields.slice(1) });
  assert.equal(failed.candidate_ref, undefined);
  assert.ok(failed.diagnostics.length);
  const check = await validate(args);
  assert.ok(check.ok, JSON.stringify(check));
  assert.equal(check.candidate, undefined);
  const { candidate_ref, local_ids } = check;
  assert.equal(Object.keys(local_ids).length, 21);
  const evidence = [queryLog(await query('SELECT COUNT(*) FROM shipments'))];
  const submit = extra => run('submit_asset_proposal', { candidate_ref, rationale, evidence, ...extra });
  await assert.rejects(submit({ kind: 'asset', operation: 'create', asset_id: asset.id }), /CANDIDATE_REFERENCE.*kind.*operation.*asset_id/u);
  await assert.rejects(submit({ fields }), /CANDIDATE_REFERENCE/u);
  host.guard = (exec, args) => args.metrics?.length && '无新指标授权';
  await assert.rejects(submit(), /CANDIDATE_SCOPE.*无新指标授权/u);
  host.guard = () => '';
  await assert.rejects(submit(), /CANDIDATE_SCOPE/u);
  host.guard = undefined;
  host.allowed = () => false;
  await assert.rejects(submit(), /QUERY_TOOL_UNAVAILABLE/u);
  host.allowed = () => true;
  const before = store.get('field', order);
  unlinkSync(join(root, 'fields', order + '.yaml'));
  await assert.rejects(submit(), /field_id/u);
  seedDocument(root, 'field', before);
  const snapshot = sources.currentSnapshotId;
  sources.currentSnapshotId = () => 'changed';
  await assert.rejects(submit(), /QUERY_SNAPSHOT_CHANGED/u);
  sources.currentSnapshotId = snapshot;
  assert.deepEqual(store.list('change'), []);
  const receipt = await submit();
  assert.equal(receipt.status, 'pending');
  const record = store.get('change', receipt.id);
  assert.deepEqual(record.import_fields, fields.map(f => ({ ...f, id: local_ids[f.id] })));
  assert.deepEqual(record.proposal, { ...asset, columns: asset.columns.map(c => c.metric_id ?
    { ...c, metric_id: local_ids[c.metric_id] } : { ...c, field_id: local_ids[c.field_id] ?? c.field_id }) });
  assert.deepEqual(record.import_metrics, [{ ...metrics[0], id: local_ids['@total'], calculation: { type: 'aggregate',
    expression: { function_id: 'count', operands: [{ field_id: local_ids['@f0'] }] } } }]);
  await assert.rejects(submit(), /PENDING|DUPLICATE|CONFLICT/u);
  assert.equal(store.list('change').length, 1);
});

test('row constant preflight diagnoses the exact value and a corrected reference publishes only the field dependency', async t => {
  const { validate, run, track, store, root } = await queryFixture(t);
  seedDocument(root, 'field', netAmount);
  const draft = { kind: 'metric', operation: 'create', metric: grossThousands(1.13) };
  const path = '/calculation/expression/operands/0/operands/1/value';
  const bad = await validate(draft);
  assert.equal(bad.candidate_ref, undefined);
  assert.match(bad.diagnostics.find(d => d.code === 'type' && d.path === path).message,
    /number 1\.13.*十进制字符串.*"value":"\+100"/u);
  assert.deepEqual(draft.metric, grossThousands(1.13));
  const submit = input => run('submit_metric_proposal', { ...input,
    rationale: '按约定换算含税千元', evidence: [{ source: 'user', detail: '净额乘以 1.13 再除以 1000' }] });
  await assert.rejects(submit({ operation: 'create', metric: draft.metric }), /operands\/1\/value/u);
  assert.deepEqual(store.list('change'), []);

  const corrected = grossThousands('+1.130');
  const { candidate_ref, document } = await validate({ ...draft, metric: corrected });
  const receipt = await submit({ candidate_ref });
  assert.equal(receipt.status, 'pending');
  assert.equal(store.get('metric', document.id), undefined);
  store.approveMetricProposal(receipt.id, { by: 'owner' });
  const after = { ...corrected, id: document.id };
  assert.deepEqual(store.get('change', receipt.id).apply.after, after);
  const { items } = await track('get_knowledge', { kind: 'metric', id: document.id, expand: 'references', recursive: true, view: 'full' });
  const displayed = structuredClone(after);
  displayed.calculation.expression.operands[0].operands[0].field_id = netAmount.name;
  assert.deepEqual(items.map(item => item.document), [displayed, netAmount]);
  assert.deepEqual(items[1].via, [{ from: { kind: 'metric', id: document.id }, path: '/calculation/expression/operands/0/operands/0/field_id' }]);
  assert.deepEqual(validateCatalog(root).diagnostics, []);
});

test('single references preserve asset, metric, domain and targeted update semantics', async t => {
  const { validate, run, store, wrongBinding, payment, query } = await queryFixture(t);
  const evidence = [queryLog(await query('SELECT char(32, 10) AS whitespace'))];
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const { id, ...metric } = atomic;
  const domain = { title: '结算周期', summary: '按月汇总', status: 'active', body: '保留  空格' };
  for (const [kind, draft] of [['domain', domain], ['metric', metric], ['asset', wrongBinding]]) {
    const { candidate, candidate_ref } = await validate({ kind, operation: 'create', [kind]: draft, include_candidate: true });
    const tool = 'submit_' + kind + '_proposal';
    const receipt = await run(tool, { candidate_ref, rationale, evidence });
    assert.deepEqual(store.get('change', receipt.id).evidence[0].query.rows, [[' \n']]);
    assert.equal(receipt.verification.verified, true);
    assert.deepEqual(store.get(kind, candidate.id), candidate);
  }
  const proposal = { semantic_type: 'text', enum_values: null };
  const { semantic_type, enum_values } = store.get('field', payment);
  const { candidate_ref } = await validate({ kind: 'field', operation: 'update', field_id: payment, before: { semantic_type, enum_values }, proposal });
  const original = store.get('field', payment);
  const other = { ...original, description: '经人工校对的说明' };
  store.editKnowledgeObject({ kind: 'field', documentId: payment, id: '01K00000000000000000000090',
    before: original, after: other, by: 'owner' });
  const receipt = await run('submit_field_proposal', { candidate_ref, rationale });
  assert.deepEqual(store.get('change', receipt.id).proposal, proposal);
  assert.equal(store.get('field', payment).description, other.description);
  assert.equal('enum_values' in store.get('field', payment), false);
});

test('compact maintenance receipts retain candidates, diagnostic paths and original evidence', async t => {
  const { home } = await hostFixture(t);
  const { store, wrongBinding } = ordersFixture(home);
  const context = { agent: { session: { id: 'compact' } }, signal: new AbortController().signal };
  const tools = knowledgeDiscoveryTools(store);
  const read = async (name, args) => {
    const tool = tools.find(item => item.name === name);
    const result = await tool.execute(args, context);
    const [{ text }] = tool.output.render(args, result);
    const json = text.split('\n').at(-1);
    assert.ok(json.startsWith('{'), name + ' should end in one JSON line');
    assert.deepEqual(JSON.parse(json), result);
    return result;
  };
  const field = { id: '@shipment', name: 'shipment_id', description: '运单  原编号', semantic_type: 'identifier' };
  const asset = { ...wrongBinding, columns: [{ name: field.name, data_type: 'TEXT', field_id: field.id }] };
  const check = await read('validate_knowledge_candidate', { kind: 'asset', operation: 'create', asset, fields: [field], include_candidate: true });
  assert.equal(check.candidate.fields[0].description, '运单  原编号');
  assert.equal(check.candidate.asset.columns[0].field_id, check.candidate.fields[0].id);
  const batch = await read('validate_knowledge_candidate', { entries: [entries[0], { ...entries[1], field: {} }] });
  assert.equal(batch.items[0].ok, true);
  assert.ok(batch.items[1].diagnostics[0].path);
  const evidence = [{ source: 'documentation', locator: '发运表  §2', detail: '原样保留\n第二行' }];
  const { id } = await assetProposalTool(store).execute({ ...check.candidate, rationale: '补运单编号', evidence }, context);
  const list = await read('list_knowledge_changes', { status: 'open' });
  assert.equal(list.changes[0].id, id);
  assert.deepEqual((await read('get_knowledge_change', { id })).change.evidence, evidence);
});

test('batch review separates proposed, applied and reviewer changes on a rebased column patch', async t => {
  const { track, store, root, query, view } = await queryFixture(t);
  const { read_ref, document } = await track('get_knowledge', { kind: 'asset', id: asset_id });
  const sql = 'SELECT order_id, status FROM orders ORDER BY line_no';
  const evidence = [queryLog(await query(sql, 1)), { source: 'documentation', locator: '订单  §3', detail: '支付状态' }];
  const request = { read_ref, column_patch: [{ name: 'status', property: 'notes', after: '支付情况' }], rationale, evidence };
  const receipt = await track('submit_asset_proposal', request);
  const review = ids => track('get_knowledge_change', { view: 'review', ids });
  const { items: [pending] } = await review([receipt.id]);
  const patch = { path: '/columns/1/notes', columnName: 'status', after: '支付情况' };
  assert.deepEqual(pending.diff, [patch]);
  assert.equal(pending.basis, 'proposal');
  assert.equal(pending.review, undefined);
  const before = store.get('asset', document.id);
  const description = '人工补充订单明细的业务说明';
  const owner = store.editAsset({ id: id(86), assetId: asset_id, before, after: { ...before, description }, by: 'owner' });
  const draftBase = store.preflightAssetUpdate(receipt.id).candidate;
  const candidate = structuredClone(draftBase);
  candidate.columns[1].notes = '下单时支付状态';
  const { basis } = store.preflightAssetUpdate(receipt.id, candidate, draftBase);
  const applied = store.approveAssetUpdate(receipt.id, { by: 'owner', candidate, draftBase, basis, note: '明确时点' });
  const corrupt = id(87);
  writeFileSync(join(root, 'changes', corrupt + '.yaml'), 'id: [');
  const ids = [receipt.id, corrupt, 'missing', owner.id];
  const batch = await review(ids);
  assert.deepEqual(batch.items.map(row => row.id), ids);
  assert.deepEqual(batch.items.map(row => row.read), ['ok', 'error', 'not_found', 'ok']);
  assert.equal(batch.items[1].diagnostics[0].code, 'CATALOG_YAML');
  const [result, , , manual] = batch.items;
  assert.equal(manual.origin, 'human');
  assert.deepEqual(manual.diff, [{ path: '/description', after: description }]);
  assert.equal(result.basis, 'apply');
  assert.equal(result.review.outcome, 'approved_with_edits');
  assert.equal(result.review_note, '明确时点');
  assert.deepEqual(result.diff, [{ ...patch, after: candidate.columns[1].notes }]);
  assert.deepEqual(result.approval_edits.diff, [{ ...patch, before: patch.after, after: candidate.columns[1].notes }]);
  assert.equal(result.rationale, rationale);
  assert.deepEqual(result.evidence[1], evidence[1]);
  assert.equal(result.evidence[0].query.sql, sql);
  assert.equal(result.evidence[0].query.max_rows, 1);
  assert.equal(result.evidence[0].query.snapshot_id, applied.evidence[0].query.snapshot_id);
  assert.equal(result.evidence[0].query.truncated, true);
  assert.equal(result.evidence[0].query.rows, undefined);
  assert.deepEqual(result.omitted, ['query_results']);
  assert.equal(result.verified, undefined);
  assert.deepEqual(JSON.parse(view.events.at(-1).data.message.content[0].text.split('\n').at(-1)), batch);
  const detail = await track('get_knowledge_change', { id: receipt.id });
  assert.deepEqual(detail.change.evidence, applied.evidence);
  assert.deepEqual(detail.change.apply.after, candidate);
  writeFileSync(join(root, 'changes', receipt.id + '.yaml'), stringify({ ...applied, status: 'applying' }));
  const { items: [unsettled] } = await review([receipt.id]);
  assert.equal(unsettled.diagnostics[0].code, 'CHANGE_NOT_SETTLED');
  assert.equal(unsettled.detail_required, true);
  assert.equal(unsettled.status, 'applying');
});

test('an oversized review diff is omitted as a unit without displacing another decision', async t => {
  const { store, track, order, payment } = await queryFixture(t);
  const edit = (documentId, n, description) => {
    const before = store.get('field', documentId);
    return store.editKnowledgeObject({ kind: 'field', documentId, by: 'owner', id: id(n), before, after: { ...before, description } });
  };
  const wide = edit(order, 86, '文'.repeat(22000));
  const small = edit(payment, 87, '订单支付时的状态');
  const { items: [large, other] } = await track('get_knowledge_change', { ids: [wide.id, small.id], view: 'review' });
  assert.equal(large.status, 'applied');
  assert.deepEqual(large.document, wide.document);
  assert.equal(large.detail_required, true);
  assert.ok(large.omitted.includes('diff'));
  assert.equal(large.diff, undefined);
  assert.equal(other.diff[0].after, small.apply.after.description);
  assert.deepEqual((await track('get_knowledge_change', { id: wide.id })).change.apply, wide.apply);
});

test('a new session traces field history through an approved import to its original query evidence', async t => {
  const { store, root, query, run, order, wrongBinding } = await queryFixture(t);
  const field = { ...entries[0].field, name: 'shipment_id' };
  const asset = { ...wrongBinding, columns: [
    { name: field.name, data_type: 'TEXT', field_id: field.id }, wrongBinding.columns[0],
  ] };
  const evidence = [queryLog(await query('SELECT COUNT(*) FROM shipments')),
    queryLog(await query('SELECT COUNT(DISTINCT shipment_id) FROM shipments'))];
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const pack = await run('submit_asset_proposal', { asset, fields: [field], metrics: [], rationale: '核对发货单号', evidence });
  assert.equal(pack.status, 'automatic-applied');
  const next = store.submitKnowledgeProposal({ kind: 'field', documentId: field.id, operation: 'update',
    before: { description: null }, proposal: { description: '发货单号' }, rationale: '补充说明', proposer: 'assistant', dshSessionId: 'other' });

  const read = toolsFor(new KnowledgeStore(root));
  const history = args => read('list_knowledge_changes', { status: 'all', kind: 'field', document_id: field.id, ...args });
  assert.equal((await history({ document_id: order })).total, 0);
  const first = await history({ limit: 1 });
  assert.equal(first.total, 2);
  assert.equal(first.changes[0].id, next.id);
  assert.equal(first.changes[0].status, 'pending');
  const page = await history({ cursor: first.next_cursor });
  assert.equal(page.truncated, false);
  const [row] = page.changes;
  assert.equal(row.id, pack.id);
  assert.equal(row.status, 'applied');
  assert.deepEqual(row.document, { type: 'asset', id: asset.id });
  assert.deepEqual(row.evidence_sources, ['query_log']);
  assert.equal(row.dsh_session_id, 'query-session');
  assert.ok(!('apply' in row || 'evidence' in row));
  const { change } = await read('get_knowledge_change', { id: row.id });
  assert.deepEqual(change.evidence.map(({ query, ...item }) => item), evidence);
  assert.equal(change.evidence[0].query.sql, 'SELECT COUNT(*) FROM shipments');
  assert.deepEqual(change.evidence[0].query.rows, [[2]]);
  assert.deepEqual(store.get('field', field.id), field);
  store.reviewKnowledgeProposal('field', next.id, { by: 'owner' }, 'rejected');
  await assert.rejects(history({ cursor: first.next_cursor }), /stale cursor/u);
  await assert.rejects(history({ document_id: ' ' }), /id/u);
});

test('paired query evidence preserves ordered duplicate names and typed cells alongside an earlier matrix receipt', async t => {
  const { query, view, update, store } = await queryFixture(t);
  const previous = await query('SELECT COUNT(*) AS n, COUNT(note) AS n FROM orders');
  const old = view.events.at(-1).data.message.content[0];
  const { snapshot_id } = JSON.parse(old.text);
  old.text = JSON.stringify({ returned_rows: 1, truncated: false, columns: ['n', 'n'], rows: [[3, 1]], snapshot_id, query_ref: previous });

  const ref = await query(`SELECT COUNT(*) AS n, COUNT(note) AS n, NULL AS "空", '' AS "空", '0012' AS "2",
    -1.25 AS "1", 9007199254740993 AS big, 1e999 AS inf, x'00fe' AS data FROM orders`);
  const block = view.events.at(-1).data.message.content[0];
  const body = JSON.parse(block.text);
  assert.deepEqual(body, { returned_rows: 1, truncated: false, snapshot_id, query_ref: ref, pairs: [
    ['n', 3], ['n', 1], ['空', null], ['空', ''], ['2', '0012'], ['1', -1.25],
    ['big', { type: 'integer', value: '9007199254740993' }], ['inf', { type: 'real', value: 'Infinity' }],
    ['data', { type: 'blob', hex: '00fe' }],
  ] });
  const evidence = [queryLog(previous), queryLog(ref)];
  for (const invalid of [{ columns: [] }, { rows: [] }, { pairs: body.pairs.toReversed() },
    { pairs: [['n', 3, 'extra'], ...body.pairs.slice(1)] }, { pairs: [['n', 1], ...body.pairs.slice(1)] }]) {
    block.text = JSON.stringify({ ...body, ...invalid });
    await assert.rejects(update(evidence), /QUERY_REFERENCE/u);
  }
  assert.equal(store.list('change').length, 0);
  block.text = JSON.stringify(body);
  const receipt = await update(evidence);
  const saved = store.get('change', receipt.id).evidence;
  assert.deepEqual(saved.map(item => item.query_ref), [previous, ref]);
  assert.deepEqual(saved[0].query.columns, ['n', 'n']);
  assert.deepEqual(saved[0].query.rows, [[3, 1]]);
  const { database_id, sql, ...rendered } = saved[1].query;
  assert.deepEqual({ database_id, sql }, JSON.parse(view.events[2].data.arguments));
  assert.deepEqual({ query_ref: ref, ...rendered }, body);
});

test('listed and implicit SQLite targets bind raw calls to the same formal evidence', async t => {
  const { sources, track, update, store, view } = await queryFixture(t);
  const { databases: [{ id }], single } = await track('list_sqlite_databases', {});
  assert.equal(single, true);
  const formal = (await sources.list()).databases[0].id;
  const sql = 'SELECT order_id FROM orders ORDER BY order_id';
  const calls = [{ sql, max_rows: 1 }, { sql, database_id: id }];
  const evidence = [];
  for (const args of calls) evidence.push(queryLog((await track('query_sqlite', args)).query_ref));
  const event = view.events.at(-1).data;
  assert.ok(!event.message.content[0].text.includes(formal));
  event.meta.database_id = 'other';
  await assert.rejects(update(evidence), /QUERY_REFERENCE/u);
  event.meta.database_id = formal;
  const receipt = await update(evidence);
  const saved = store.get('change', receipt.id).evidence;
  for (const [i, args] of calls.entries()) {
    const { query_ref, ...body } = JSON.parse(view.events[3 + i * 2].data.message.content[0].text);
    assert.deepEqual(saved[i], { ...queryLog(query_ref), query: { ...args, database_id: formal, ...body } });
  }
});

test('query evidence persists exact calls and visible results through approval and replay without a session', async t => {
  const { query, update, store, host, path, root, view } = await queryFixture(t);
  const count = await query('SELECT COUNT(*) AS total, COUNT(DISTINCT order_id) AS n FROM orders');
  const sample = await query("SELECT 424242 AS id, '0012' AS code FROM orders LIMIT 1");
  const limited = await query('SELECT * FROM orders ORDER BY order_id', 1);
  const large = await query('SELECT zeroblob(524288) AS payload');
  const empty = await query('SELECT note FROM orders WHERE 0');
  const evidence = [count, sample, limited, large, empty].map(queryLog);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const first = await update(evidence);
  assert.equal(first.verification.verified, true);
  assert.equal(host.observations, 1);
  assert.equal(host.released, 1);
  const record = new KnowledgeStore(root).getKnowledgeChange(first.id).change;
  assert.deepEqual(record.evidence, evidence.map((item, i) => {
    const args = JSON.parse(view.events[2 * i].data.arguments);
    const { query_ref, ...result } = JSON.parse(view.events[2 * i + 1].data.message.content[0].text);
    assert.equal(query_ref, item.query_ref);
    return { ...item, query: { ...args, ...result } };
  }));
  assert.equal(record.evidence[2].query.truncation_reason, 'row_limit');
  assert.equal(record.evidence[3].query.truncation_reason, 'byte_limit');
  assert.deepEqual(record.evidence[4].query.rows, []);
  const valid = record.evidence[0];
  const matrix = record.evidence[2].query;
  for (const item of [{ source: 'user', query: valid.query },
    { ...valid, query: { ...matrix, rows: [] } }, { ...valid, query: { ...matrix, rows: [[1]] } }, { ...valid, query: { ...valid.query, rows: [] } },
    { ...valid, query: { ...valid.query, pairs: [['broken']] } }, { ...evidence[0], locator: 'old' }]) {
    assert.equal(validateCandidate('change', { ...record, evidence: [item] }).ok, false);
  }
  const db = new DatabaseSync(path);
  try { db.exec("UPDATE orders SET note='filled'"); } finally { db.close(); }
  host.sessions = () => { throw new Error('session removed'); };
  assert.deepEqual(await update(evidence), first);
  await assert.rejects(update([queryLog(sample)]), /ASSET_UPDATE_REQUEST_CONFLICT/u);
  assert.deepEqual(store.getKnowledgeChange(first.id).change, record);
  assert.equal(store.list('change').length, 1);
});

test('short query references detect copying errors, resist ambiguous receipts and stay with their own proposal', async t => {
  const { query, update, run, view, store } = await queryFixture(t);
  const a = await query('SELECT COUNT(*) FROM orders');
  const b = await query('SELECT COUNT(*) FROM shipments');
  assert.match(a, /^q_[0-9]{12}$/u);
  assert.notEqual(a, b);
  assert.equal(Number(a.slice(2)) % 97, 0);
  const [first, second] = [view.events[1], view.events[3]];
  assert.match(first.data.meta.query_digest, /^[a-f0-9]{24}$/u);
  assert.ok(!first.data.message.content[0].text.includes(first.data.meta.query_digest));
  const swap = a.replace(/(\d)(?!\1)(\d)/u, '$2$1');
  for (const wrong of [a.slice(0, -1), swap, a.slice(0, -1) + (a.endsWith('3') ? '4' : '3'), 'c_' + 'a'.repeat(24)]) {
    await assert.rejects(update([queryLog(wrong)]), /evidence\/0\/query_ref/u);
  }
  const original = second.data.message.content[0].text;
  second.data.message.content[0].text = original.replace(b, a);
  await assert.rejects(update([queryLog(a)]), /QUERY_REFERENCE/u);
  second.data.message.content[0].text = original;
  assert.equal(store.list('change').length, 0);
  const batch = await run('submit_proposal_batch', { batch_key: 'separate', entries: entries.map((entry, i) => ({
    ...entry, rationale, evidence: [queryLog(i ? a : b)],
  })) });
  const saved = batch.items.map(({ changeId }) => store.get('change', changeId));
  assert.deepEqual(saved.map(item => item.evidence[0].query.sql), ['SELECT COUNT(*) FROM shipments', 'SELECT COUNT(*) FROM orders']);
  assert.deepEqual(saved.map(item => item.evidence[0].query.rows), [[[2]], [[3]]]);
  for (const query_ref of ['q_' + '1'.repeat(24), 'c_' + '1'.repeat(24), 123]) {
    assert.equal(validateCandidate('change', { ...saved[0], evidence: [{ ...saved[0].evidence[0], query_ref }] }).ok, false);
  }
});

test('only a prior unique successful query and result from the executing session can support new proposals', async t => {
  const { query, update, view, host, store, path, sources, run } = await queryFixture(t);
  const ref = await query('SELECT COUNT(*) FROM orders');
  const evidence = [queryLog(ref)];
  const original = structuredClone(view);
  const reject = async (alter, diagnostic = /QUERY_REFERENCE/u) => {
    Object.assign(view, structuredClone(original));
    alter(view.events[0], view.events[1]);
    await assert.rejects(update(evidence), diagnostic);
    assert.equal(store.list('change').length, 0);
  };
  await assert.rejects(update([{ ...evidence[0], locator: 'hand-written' }]), /QUERY_LOCATOR/u);
  await assert.rejects(update([{ ...evidence[0], query: { sql: 'fake' } }]), /evidence\[0\]\.query.*not a declared property/u);
  await reject(() => { view.header.id = 'other'; }, /QUERY_SESSION_UNAVAILABLE/u);
  await reject(() => { view.inheritedEventCount = 1; });
  await reject(call => { call.data.name = 'read'; });
  await reject(call => { call.data.arguments = JSON.stringify({ database_id: 'another', sql: 'SELECT COUNT(*) FROM orders' }); });
  for (const extra of [{ max_rows: null }, { table: 'fake' }]) {
    await reject(call => { call.data.arguments = JSON.stringify({ ...JSON.parse(call.data.arguments), ...extra }); });
  }
  await reject((_, result) => {
    const block = result.data.message.content[0];
    block.text = JSON.stringify({ ...JSON.parse(block.text), extra: 'fake' });
  });
  await reject((_, result) => { delete result.data.meta; });
  await reject((_, result) => { result.data.meta = '0'.repeat(24); });
  await reject((_, result) => { result.data.message.content[0].text = result.data.message.content[0].text.replace('[[3]]', '[[4]]'); });
  await reject((_, result) => { result.data.message.isError = true; });
  await reject((_, result) => { result.data.message.source.callId = 'other'; });
  await reject((_, result) => { result.sourceEventSeqs = []; });
  await reject((_, result) => { result.data.turn++; });
  await reject((_, result) => { result.seq = 50; });
  await reject((_, result) => { view.events.push(structuredClone(result)); });
  await reject(() => { view.events.pop(); });
  await reject(() => { host.allowed = () => false; }, /QUERY_TOOL_UNAVAILABLE/u);
  host.allowed = () => true;
  Object.assign(view, structuredClone(original));
  const asset = { ...store.get('asset', asset_id), id: 'sales.new', table_name: 'new',
    columns: [{ name: 'note', data_type: 'TEXT', field_id: entries[1].field.id }] };
  await assert.rejects(run('submit_asset_proposal', { asset, fields: [entries[1].field], metrics: [], rationale,
    evidence: [...evidence, queryLog('q_' + '0'.repeat(12))] }), /QUERY_REFERENCE.*evidence\/1\/query_ref/u);
  assert.equal(store.get('field', entries[1].field.id), undefined);
  const db = new DatabaseSync(path);
  try { db.exec("DELETE FROM orders WHERE note IS NULL"); } finally { db.close(); }
  await assert.rejects(update(evidence), /QUERY_SNAPSHOT_CHANGED/u);
  const next = await query('SELECT COUNT(*) FROM orders');
  assert.notEqual(next, ref);
  sources.configure({ kind: 'directory', path: join(path, '..') });
  await assert.rejects(update([queryLog(next)]), /QUERY_SOURCE_UNAVAILABLE/u);
  assert.equal(host.released, host.observations);
  assert.equal(store.list('change').length, 0);
});

test('builder replays keep accepted user evidence but cannot admit a blocked item through a web retry', async t => {
  const { run, update, host, store, root, wrongBinding, context } = await queryFixture(t);
  const evidence = [{ source: 'user', detail: '每条记录为一行明细' }];
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  context.agent.session.header = { origin: 'subagent' };
  let confirmed = true;
  host.userEvidenceGuard = () => () => confirmed;
  const asset = await update(evidence);
  const request = { batch_key: 'confirmed', entries: [
    { ...entries[0], rationale, evidence },
    { key: 'waiting', kind: 'asset', operation: 'update', asset_id: wrongBinding.id,
      proposal: { description: '每条记录对应一行发货明细' }, before: { description: null }, rationale, evidence },
  ] };
  const submit = () => run('submit_proposal_batch', request);
  const batch = await submit();
  assert.equal(batch.items[0].status, 'automatic-applied');
  assert.equal(batch.items[1].diagnostics[0].code, 'ASSET_UPDATE_TARGET_MISSING');
  assert.ok(batch.items[1].retryable);
  const saved = store.list('change');
  assert.equal(saved.length, 2);
  assert.ok(saved.every(change => change.review.automatic));

  seedDocument(root, 'asset', wrongBinding);
  const web = new KnowledgeStore(root).retryProposalBatchItem(batch.id, 'waiting');
  assert.equal(web.items[1].diagnostics[0].code, 'CANDIDATE_SESSION_UNAVAILABLE');
  confirmed = false;
  assert.deepEqual(await update(evidence), asset);
  const replay = await submit();
  assert.deepEqual(replay.items[0], batch.items[0]);
  assert.equal(replay.items[1].diagnostics[0].code, 'USER_EVIDENCE_SCOPE');
  assert.deepEqual(store.list('change'), saved);
  assert.deepEqual(store.get('asset', wrongBinding.id), wrongBinding);
  request.entries[0].evidence = [];
  await assert.rejects(submit(), /BATCH_REQUEST_CONFLICT/u);
  await assert.rejects(update([]), /ASSET_UPDATE_REQUEST_CONFLICT/u);
});

test('batch evidence is isolated by key and replay keeps the committed decision after a lost receipt', async t => {
  const { query, run, view, host, root, store } = await queryFixture(t);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const ref = await query('SELECT COUNT(*) FROM orders');
  const input = { batch_key: 'bound', entries: entries.map((entry, i) => ({
    ...entry, rationale, evidence: [queryLog(i ? 'q_' + '1'.repeat(12) : ref)],
  })) };
  const submit = () => run('submit_proposal_batch', input);
  const batch = await submit();
  assert.equal(host.observations, 1);
  assert.equal(batch.items[0].verification.verified, true);
  assert.equal(batch.items[1].status, 'failed');
  assert.equal(batch.items[1].diagnostics[0].path, '/evidence/0/query_ref');
  const file = join(root, '.proposal-batches', batch.id + '.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(saved.entries.map(entry => entry.input), input.entries);
  delete saved.entries[0].accepted;
  delete saved.entries[1].failure;
  writeFileSync(file, JSON.stringify(saved));
  const unavailable = store.retryProposalBatchItem(batch.id, input.entries[1].key);
  assert.equal(unavailable.items[1].diagnostics[0].code, 'QUERY_SESSION_UNAVAILABLE');
  assert.equal(unavailable.items[1].retryable, true);
  view.events.length = 0;
  host.sessions = () => undefined;
  const replay = await submit();
  assert.deepEqual(replay.items[0], batch.items[0]);
  assert.equal(replay.items[1].status, 'failed');
  assert.equal(store.list('change').length, 1);
  input.entries[1].evidence = [queryLog(ref)];
  await assert.rejects(submit(), /BATCH_REQUEST_CONFLICT/u);
});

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
  const first = await run('submit_asset_proposal', input);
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
  const repeated = await replay('submit_asset_proposal', input);
  assert.equal(first.verification.verified, true);
  assert.equal(repeated.verification.verified, false);
  assert.deepEqual(repeated.verification.approved[0].later, [receipt.items[0].changeId]);
  assert.deepEqual({ ...repeated, verification: first.verification }, first);
  await assert.rejects(replay('submit_asset_proposal', { ...input, column_patch: item.column_patch }), /ASSET_UPDATE_REQUEST_CONFLICT/);
  await assert.rejects(replay('submit_proposal_batch', { ...batch, entries: [{ ...batch.entries[0], evidence: [] }] }), /BATCH_REQUEST_CONFLICT/);
  assert.deepEqual(store.get('asset', asset_id), final);
  assert.equal(store.list('change').length, 2);
  assert.ok(validateCatalog(root).ok);
  const updateRecord = store.getAssetUpdate(receipt.items[0].changeId);
  updateRecord.status = 'applying';
  updateRecord.review.at = record.created_at;
  writeFileSync(join(root, 'changes', updateRecord.id + '.yaml'), JSON.stringify(updateRecord));
  const [previous] = store.verifyKnowledgeChanges([first.id]).items;
  assert.deepEqual(previous.approved[0].applying, [updateRecord.id]);
  assert.equal(previous.verified, false);
});

test('a busy catalog after commit leaves the automatic decision intact and can be verified later', async t => {
  const { home } = await hostFixture(t);
  const { store, root } = ordersFixture(home);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const run = toolsFor(store);
  const submit = store.submitAssistantAssetUpdate.bind(store);
  const lock = join(root, '.write-lock');
  t.mock.method(store, 'submitAssistantAssetUpdate', (...args) => {
    const result = submit(...args);
    mkdirSync(lock);
    return result;
  });
  const receipt = await run('submit_asset_proposal', { asset_id, before: { description: null }, proposal: { description: '核实过的销售订单明细表' }, rationale });
  assert.equal(receipt.status, 'automatic-applied');
  assert.equal(receipt.verification.verified, false);
  assert.equal(receipt.verification.diagnostics[0].code, 'CATALOG_BUSY');
  rmdirSync(lock);
  const [verified] = (await run('get_knowledge_change', { ids: [receipt.id], view: 'verify' })).items;
  assert.equal(verified.verified, true);
  assert.equal(store.list('change').length, 1);
});

test('single submission metadata keeps a confirmed record mismatch even if the approved file matches', async t => {
  const { store, root, track, summarize } = await queryFixture(t);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const submit = store.submitAssistantAssetUpdate.bind(store);
  t.mock.method(store, 'submitAssistantAssetUpdate', (...args) => {
    const result = submit(...args);
    const { record } = result;
    writeFileSync(join(root, 'changes', record.id + '.yaml'), JSON.stringify({ ...record, rationale: '其他理由' }));
    return result;
  });
  const receipt = await track('submit_asset_proposal', { asset_id, before: { description: null },
    proposal: { description: '核实过的销售订单明细表' }, rationale });
  assert.equal(receipt.verification.diagnostics[0].code, 'RECEIPT_MISMATCH');
  const report = await summarize();
  assert.equal(report.submitted.published, 0);
  assert.equal(report.items[0].read, 'receipt_mismatch');
  assert.equal(report.items[0].publication_verified, true);
});

test('summary can recheck a batch after a transient verification failure or unavailable preflight', async t => {
  const { store, root, track, validate, summarize, host } = await queryFixture(t);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const { items } = await validate({ entries });
  const args = { batch_key: 'recover', entries: items.map(({ key, candidate_ref }) => ({ key, candidate_ref, rationale })) };
  const submit = store.submitProposalBatch.bind(store);
  const lock = join(root, '.write-lock');
  t.mock.method(store, 'submitProposalBatch', (...input) => {
    const result = submit(...input);
    mkdirSync(lock);
    return result;
  }, { times: 1 });
  const result = await track('submit_proposal_batch', args);
  assert.ok(result.items.every(item => !item.verification.verified && item.verification.diagnostics[0].code === 'CATALOG_BUSY'));
  rmdirSync(lock);
  const sessions = host.sessions;
  host.sessions = () => undefined;
  const replay = await track('submit_proposal_batch', args);
  assert.ok(replay.items.every(item => !item.verification.verified && item.verification.read === 'receipt_unavailable'));
  host.sessions = sessions;
  const summary = await summarize();
  assert.equal(summary.submitted.published, 2);
  assert.equal(summary.receipt_issues.mismatched, 0);
});

for (const repeated of [false, true]) test('batch verification detects switched or repeated change IDs, repeated=' + repeated, async t => {
  const { store, root, track, summarize, view } = await queryFixture(t);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const name = 'submit_proposal_batch';
  const args = { batch_key: 'two-fields', entries: entries.map(entry => ({ ...entry, rationale })) };
  const submit = () => track(name, args);
  const result = await submit();
  assert.ok(result.items.every(item => item.verification.verified));
  const file = join(root, '.proposal-batches', result.id + '.json');
  const [a, b] = result.items.map(item => item.changeId);
  const batch = JSON.parse(readFileSync(file, 'utf8'));
  batch.entries[0].changeId = repeated ? a : b;
  batch.entries[1].changeId = a;
  writeFileSync(file, JSON.stringify(batch));
  const replay = await submit();
  assert.ok(replay.items.every(item => item.status === 'automatic-applied' && !item.verification.verified &&
    item.verification.diagnostics[0].code === 'RECEIPT_MISMATCH'));
  const read = await track('get_knowledge_change', { ids: [a, b], view: 'verify' });
  assert.ok(read.items.every(item => item.verified));
  assert.equal(store.list('change').length, 2);
  const check = summary => {
    assert.equal(summary.submitted.published, 0);
    assert.equal(summary.submitted.unverified, 2);
    assert.equal(summary.objects.published, 0);
    assert.equal(summary.receipt_issues.mismatched, 2);
    assert.deepEqual(new Set(summary.items.map(item => item.id)), new Set([a, b]));
    assert.ok(summary.items.every(item => item.read === 'receipt_mismatch' && !item.verified && item.publication_verified));
  };
  check(await summarize());
  const parent = await queryFixture(t);
  parent.context.agent.session.id = parent.view.header.id = 'parent';
  await parent.record({ name: 'subagent', execute: () => ({}), output: {
    presentationMeta: () => ({ id: view.header.id, role: 'semantic-builder' }), render: () => [{ type: 'text', text: 'started' }],
  } }, { prompt: 'field' });
  const summary = maintenanceSummaryTool(store, () => ({
    observeSession: id => id === 'parent' ? parent.host.sessions().observeSession(id) : {
      ...view, header: { id, parentSession: 'parent', origin: 'subagent', agentPreset: 'semantic-builder' }, [Symbol.dispose]() {},
    },
  }));
  check(await summary.execute({}, parent.call(summary.name, {})));
});

test('shared catalog failures count invalid records once and bound diagnostics across maintenance tools', async t => {
  const { root, store, track, validate } = await queryFixture(t);
  const sample = store.submitKnowledgeProposal({ kind: 'field', operation: 'create', document: entries[0].field,
    rationale, dshSessionId: 'other', proposer: 'assistant' });
  const evidence = [{ ...queryLog('q_' + 'a'.repeat(24)), query: { database_id: 'db', sql: 'SELECT 1',
    snapshot_id: 'a'.repeat(24), columns: ['1'], rows: [[1]], returned_rows: 1, truncated: false } }];
  for (let i = 0; i < 180; i++) {
    const id = '01K'.padEnd(23, '0') + String(i).padStart(3, '0');
    seedDocument(root, 'change', { ...sample, id, evidence, document: { type: 'field', id },
      proposal: { ...sample.proposal, id, name: 'field_' + i } });
  }
  const report = validateCatalog(root);
  assert.equal(report.counts.change, 181);
  assert.equal(new Set(report.diagnostics.map(item => item.source)).size, 180);
  for (const [name, args] of [
    ['list_knowledge', { kind: 'asset' }], ['get_knowledge', { kind: 'asset', id: asset_id, expand: 'references', view: 'full' }],
    ['list_knowledge_changes', { status: 'open' }],
  ]) {
    await assert.rejects(track(name, args), error => {
      assert.ok(error.message.length <= 4096, name + ' chars=' + error.message.length);
      assert.match(error.message, /180.*记录/u);
      assert.match(error.message, /180.*问题/u);
      assert.match(error.message, /\.yaml.*\/evidence\/0\/query_ref/u);
      assert.match(error.message, /未核实/u);
      assert.match(error.message, /q_.*12.*数字/u);
      assert.ok(!error.message.includes(root));
      return true;
    });
  }
  writeFileSync(join(root, 'changes', 'broken.yaml'), 'key: [');
  await assert.rejects(track('submit_field_proposal', { operation: 'create', field: entries[1].field, rationale }),
    error => error.message.length <= 4096 && /181.*记录/u.test(error.message) && /broken.yaml/u.test(error.message));
  const invalid = await validate({ entries });
  assert.ok(invalid.items.every(item => !item.ok && !item.candidate_ref));
  assert.match(JSON.stringify(invalid), /broken.yaml/u);
  assert.ok(JSON.stringify(invalid).length <= 4096);
  assert.equal(store.get('field', entries[1].field.id), undefined);
});

test('directory errors stay separate from candidate conflicts and do not flood independent batches', async t => {
  const { root, store, track, validate, order } = await queryFixture(t);
  const columns = Array.from({ length: 7 }, (_, i) => ({ name: 'column_' + i, data_type: 'TEXT', field_id: order }));
  const asset = { ...store.get('asset', asset_id), id: 'sales.other', table_name: 'other', columns };
  seedDocument(root, 'asset', asset);
  const column_patch = columns.map(({ name }) => ({ name, property: 'notes', before: 'stale', after: 'new' }));
  const conflicts = await validate({ kind: 'asset', operation: 'update', asset_id: asset.id, column_patch });
  assert.deepEqual(conflicts.diagnostics.map(item => item.columnConflict?.name), columns.map(item => item.name));
  const drafts = Array.from({ length: 12 }, (_, i) => {
    const id = '01K'.padEnd(23, '0') + String(100 + i);
    writeFileSync(join(root, 'fields', id + '.yaml'), JSON.stringify({ id, name: 42 }));
    return { key: 'edit-' + i, kind: 'field', operation: 'update', field_id: id,
      proposal: { description: '修订' }, before: { description: null } };
  });
  // This target is valid. Its projection must still report the same invalid
  // field directory without hiding candidate-specific errors or losing paths.
  drafts.push({ key: 'description', kind: 'asset', operation: 'update', asset_id,
    proposal: { description: '按订单与行号记录销售明细' }, before: { description: null } });
  const check = await validate({ entries: drafts });
  const result = await track('submit_proposal_batch', { batch_key: 'broken', entries: drafts.map(d => ({ ...d, rationale })) });
  for (const receipt of [check, result]) {
    assert.deepEqual(receipt.items.map(item => item.key), drafts.map(item => item.key));
    assert.ok(receipt.items.every(item => !item.ok && !item.candidate_ref && !item.changeId));
    assert.equal(JSON.stringify(receipt).match(/12 条异常记录/gu)?.length, 1);
    assert.deepEqual(receipt.items.at(-1).diagnostics.map(d => d.code), ['CATALOG_UNVERIFIED']);
    assert.match(JSON.stringify(receipt), /\.yaml/u);
  }
  assert.equal(store.list('change').length, 0);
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
    [{ name: 'status', property: 'notes', after: '需核对原值' }],
  ].map((column_patch, index) => ({ kind: 'asset', operation: 'update', asset_id, column_patch, key: String(index) }));
  const { items } = await run('validate_knowledge_candidate', { entries });
  assert.ok(items.every(item => !item.ok && item.diagnostics.length));
  assert.ok(items[1].diagnostics.some(d => d.columnConflict?.before === 'null' && d.columnConflict.current === null));
  assert.ok(items[5].diagnostics.some(d => d.code === 'CATALOG_MISSING_FIELD' && d.path === '/columns/1/field_id'));
  assert.equal(items[6].diagnostics[0].code, 'ASSET_UPDATE_NO_CHANGE');
  const result = await run('submit_proposal_batch', { batch_key: 'invalid', entries: entries.map(e => ({ ...e, rationale })) });
  assert.ok(result.items.every(item => item.status === 'failed' && !item.changeId));
  for (const list of [items, result.items]) {
    assert.equal(list[0].diagnostics[0].path, '/column_patch/1/name');
    for (const item of [list[1], list.at(-1)]) {
      assert.equal(item.diagnostics[0].path, '/column_patch/0/before');
      assert.match(item.diagnostics[0].message, /原值.*null/u);
    }
  }
  await assert.rejects(run('submit_asset_proposal', { asset_id, column_patch: entries[1].column_patch, rationale }),
    /\/column_patch\/0\/before.*原值.*null/u);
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
    const original = store.get('asset', asset_id);
    const before = await read();
    const proposal = { columns: completeColumns(before.columns), grain_columns };
    const update = { kind: 'asset', operation: 'update', asset_id, before: { columns: before.columns, grain_columns: null }, proposal };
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
      assert.equal((await run('list_knowledge_changes', { kind: 'field' })).changes.length, 2);
      assert.deepEqual(await read(), before);
      assert.equal(store.list('change').length, 2);
      return;
    }
    const input = { asset_id, before: update.before, proposal, rationale, request_id: 'complete-columns' };
    const receipt = await run('submit_asset_proposal', input);
    assert.equal(receipt.status, 'automatic-applied');
    const replay = await run('submit_asset_proposal', input);
    assert.equal(replay.id, receipt.id);
    assert.deepEqual(replay.verification, receipt.verification);
    const { change } = await run('get_knowledge_change', { id: receipt.id });
    assert.deepEqual(change.apply.before, original);
    assert.deepEqual(change.apply.after, { ...original, columns: completeColumns(original.columns), grain_columns });
    assert.deepEqual((await read()).columns.map(column => column.field_id), ['order_id', 'line_no', 'payment_status', 'note']);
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
  const { id } = await run('submit_asset_proposal', { asset, rationale });
  const pending = await run('list_knowledge_changes', { kind: 'asset', document_id: asset_id });
  assert.deepEqual(pending.changes.map((item) => item.id), [id]);
  const detail = () => run('get_knowledge_change', { id });
  assert.deepEqual((await detail()).candidate, asset);
  assert.equal(store.list('change').length, 1);
  const applied = store.approveAssetCreation(id, { by: 'owner' });
  assert.deepEqual((await detail()).change.apply.after, store.get('asset', asset_id));
  assert.deepEqual(applied.apply.after, asset);
  assert.ok(validateCatalog(root).ok);
  const file = join(root, 'changes', id + '.yml');
  const list = () => run('list_knowledge_changes', { status: 'open' });
  const get = () => run('get_knowledge', { kind: 'asset', id: asset_id });
  writeFileSync(file, JSON.stringify(applied));
  await assert.rejects(detail(), /DUPLICATE_ID/u);
  await assert.rejects(list(), /DUPLICATE_ID/u);
  await assert.rejects(get(), /DUPLICATE_ID/u);
  writeFileSync(file, 'invalid: [');
  await assert.rejects(detail(), /YAML/u);
  await assert.rejects(list(), /YAML/u);
  await assert.rejects(run('list_knowledge_changes', { status: 'all', kind: 'asset', document_id: asset_id }), /YAML/u);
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
  const list = (args) => run('list_knowledge_changes', args);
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

test('batch field codes normalize before replay without losing a sibling failure or a leading zero', async t => {
  const { home } = await hostFixture(t);
  const { store, payment } = ordersFixture(home);
  const run = toolsFor(store);
  const drafts = [
    { key: 'flag', kind: 'field', operation: 'create', field: { id: extra[0].field_id, name: 'is_gift',
      semantic_type: 'enum', enum_values: [{ value: 0 }, { value: 1 }] } },
    { key: 'status', kind: 'field', operation: 'update', field_id: payment, before: { enum_values: store.get('field', payment).enum_values }, proposal: { enum_values: [{ value: -1 }] } },
    { key: 'invalid', kind: 'field', operation: 'create', field: { id: extra[1].field_id, name: 'invalid',
      semantic_type: 'enum', enum_values: [{ value: false }] } },
  ];
  const { items } = await run('validate_knowledge_candidate', { entries: drafts, include_candidate: true });
  assert.deepEqual(items.map(item => item.ok), [true, true, false]);
  assert.deepEqual(items[0].candidate.enum_values, [{ value: '0' }, { value: '1' }]);
  assert.deepEqual(items[1].candidate.enum_values, [{ value: '-1' }]);
  const batch = { batch_key: 'flags', entries: drafts.map(draft => ({ ...draft, rationale: '采用新版码表' })) };
  const receipt = await run('submit_proposal_batch', batch);
  assert.deepEqual(receipt.items.map(item => item.status), ['pending', 'pending', 'failed']);
  assert.equal(receipt.items[2].diagnostics[0].path, '/enum_values/0/value');
  const retry = structuredClone(batch);
  retry.entries[0].field.enum_values = items[0].candidate.enum_values;
  retry.entries[1].proposal.enum_values = items[1].candidate.enum_values;
  assert.deepEqual(await run('submit_proposal_batch', retry), receipt);
  retry.entries[0].field.enum_values[1].value = '01';
  await assert.rejects(run('submit_proposal_batch', retry), /BATCH_REQUEST_CONFLICT/u);
  assert.equal(store.list('change').length, 2);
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
  const update = await run('submit_asset_proposal', { asset_id, before: { columns: store.get('asset', asset_id).columns, grain_columns: null }, proposal: { columns, grain_columns }, rationale });
  assert.equal(update.status, 'automatic-applied');
  assert.deepEqual(store.get('asset', asset_id).grain_columns, grain_columns);
  assert.ok(validateCatalog(root).ok);
});

test('read references pin the complete field, keep unrelated edits and reject stale dimensions and invalid events', async t => {
  const { store, payment, root, track, run, validate, view, summarize } = await queryFixture(t);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const { read_ref, document } = await track('get_knowledge', { kind: 'field', id: 'payment_status' });
  assert.match(read_ref, /^r_/u);
  const result = view.events.at(-1);
  const visible = JSON.parse(result.data.message.content[0].text.split('\n').at(-1));
  assert.deepEqual(visible, { kind: 'field', document, read_ref });
  const update = { read_ref, proposal: { description: '支付时的订单状态' } };
  const submit = extra => track('submit_field_proposal', { ...update, rationale, ...extra });
  await assert.rejects(submit({ before: { description: document.description } }), /read_ref/u);
  await assert.rejects(run('submit_domain_proposal', { ...update, rationale }), /read_ref/u);
  const { candidate_ref } = await validate(update);
  assert.ok(candidate_ref);
  const original = structuredClone(result);
  for (const modify of [
    r => { r.data.message.content[0].text = r.data.message.content[0].text.replace(document.description, '伪造'); },
    r => { r.data.message.isError = true; },
    r => { delete r.data.meta; },
    r => { r.sourceEventSeqs = [1]; },
    r => { r.seq += 10; },
  ]) {
    modify(result);
    await assert.rejects(run('submit_field_proposal', { candidate_ref, rationale }), /REFERENCE/u);
    Object.assign(result, structuredClone(original));
  }
  view.inheritedEventCount = 2;
  await assert.rejects(submit(), /READ_REFERENCE/u);
  view.inheritedEventCount = 0;
  const renamed = { ...document, name: 'pay_state' };
  store.editKnowledgeObject({ id: id(101), kind: 'field', documentId: payment, before: document, after: renamed, by: 'owner' });
  seedDocument(root, 'field', { ...document, id: id(77) });
  const receipt = await submit();
  assert.equal(receipt.document_id, payment);
  assert.deepEqual(store.get('field', payment), { ...renamed, ...update.proposal });
  assert.equal(store.get('field', id(77)).description, document.description);
  assert.equal(store.get('change', receipt.id).apply.before.name, renamed.name);
  await assert.rejects(submit({ proposal: { description: '覆盖' } }), /UPDATE_BEFORE_CONFLICT/u);
  await assert.rejects(run('submit_field_proposal', { candidate_ref, rationale }), /UPDATE_BEFORE_CONFLICT/u);
  const stale = await validate(update);
  assert.ok(!stale.ok && !stale.candidate_ref);
  assert.equal((await summarize()).submitted.update, 1);
});

test('summaries cannot authorize updates and reverse full reads bind the referring asset in this session', async t => {
  const { track, validate, payment, order, view } = await queryFixture(t);
  const read = args => track('get_knowledge', { kind: 'field', ...args });
  const single = await read({ id: payment, view: 'summary' });
  assert.deepEqual(single, { kind: 'field', id: payment, name: 'payment_status', semantic_type: 'enum' });
  const batch = await read({ ids: [payment, order], view: 'summary' });
  assert.deepEqual(batch.items.map(item => item.name), ['payment_status', 'order_id']);
  assert.ok(batch.items.every(item => !item.document && !item.read_ref));
  const args = { id: payment, expand: 'referenced_by' };
  const summary = await read(args);
  assert.ok(summary.items.every(item => !item.document && !item.read_ref));
  assert.equal(view.events.at(-1).data.meta, null);
  const text = view.events.at(-1).data.message.content[0].text;
  assert.doesNotMatch(text, /enum_values|read_ref|document|订单支付状态/u);
  assert.equal(summary.items[1].via[0].column, 'status');
  const patch = { column_patch: [{ name: 'status', property: 'notes', after: '支付状态' }] };
  assert.equal((await validate({ read_ref: 'r_000000000000', ...patch })).ok, false);
  const { items: [, asset] } = await read({ ...args, view: 'full' });
  assert.equal(asset.document.id, asset_id);
  assert.match(asset.read_ref, /^r_/u);
  assert.ok((await validate({ read_ref: asset.read_ref, ...patch })).ok);
});

test('complete batch and expanded reads support mixed keyless submissions and replay without events', async t => {
  const { track, validate, run, host, store, payment, order } = await queryFixture(t);
  const { items: [a, missing] } = await track('get_knowledge', { kind: 'field', ids: [payment, id(77)] });
  assert.ok(a.read_ref && !missing.read_ref);
  const { items: [asset, b] } = await track('get_knowledge', { kind: 'asset', id: asset_id, expand: 'references', view: 'full', limit: 2 });
  assert.equal(b.id, order);
  assert.ok(asset.read_ref && b.read_ref);
  const patch = { read_ref: a.read_ref, proposal: { aliases: ['支付状态'] } };
  await assert.rejects(validate({ entries: [patch] }), /key/u);
  const { items: [{ candidate_ref }] } = await validate({ entries: [{ key: 'payment', ...patch }] });
  const { items: [column, bad] } = await validate({ entries: [
    { key: 'note', read_ref: asset.read_ref, column_patch: [{ name: 'status', property: 'notes', after: '订单支付状态' }] },
    { key: 'bad', read_ref: 'r_invalid', proposal: { name: 'x' } },
  ] });
  assert.ok(column.candidate_ref && !bad.ok && !bad.candidate_ref);
  const change = await track('submit_asset_proposal', { candidate_ref: column.candidate_ref, request_id: 'col', rationale });
  assert.equal(store.get('change', change.id).column_patch[0].before, null);
  assert.equal(change.operation, 'update');
  const submissions = [
    { candidate_ref, rationale: '付款别名', evidence: [{ source: 'user', detail: '付款' }] },
    { read_ref: b.read_ref, rationale: '订单别名', proposal: { aliases: ['销售订单号'] } },
    { candidate_ref: 'c_invalid', rationale },
  ];
  const submit = entries => run('submit_proposal_batch', { batch_key: 'read', entries });
  await assert.rejects(submit([submissions[0], submissions[0]]), /key/u);
  const { items } = await submit(submissions);
  assert.deepEqual(items.map(x => x.status), ['pending', 'pending', 'failed']);
  assert.deepEqual(items.map(x => x.key), [candidate_ref, b.read_ref, 'c_invalid']);
  assert.equal(store.get('change', items[0].changeId).evidence[0].detail, '付款');
  assert.equal(store.get('change', items[1].changeId).document.id, order);
  host.sessions = () => undefined;
  assert.deepEqual((await submit([...submissions].reverse())).items, items);
  assert.equal((await run('submit_asset_proposal', { candidate_ref: column.candidate_ref, request_id: 'col', rationale })).id, change.id);
  await assert.rejects(submit([{ ...submissions[0], rationale }, ...submissions.slice(1)]), /BATCH_REQUEST_CONFLICT/u);
  assert.equal(store.list('change').length, 3);
});

const deletion = read_ref => ({ operation: 'delete', read_ref, rationale: '清理已确认作废的定义',
  evidence: [{ source: 'user', detail: '所有者已确认此定义录入错误并作废' }] });

test('batch deletion uses full reads for all four kinds and keeps one decision per key', async t => {
  const { root, store, track, run, summarize, host } = await queryFixture(t);
  const domain = { id: id(20), title: '旧账期', summary: '按月', body: '旧账期说明', status: 'active' };
  seedDocument(root, 'metric', atomic);
  seedDocument(root, 'domain', domain);
  seedDocument(root, 'field', netAmount);
  const targets = [['asset', store.get('asset', asset_id)], ['field', netAmount], ['domain', domain], ['metric', atomic]];
  const remove = [];
  for (const [kind, doc] of targets) remove.push(deletion((await track('get_knowledge', { kind, id: doc.id })).read_ref));
  const manual = { batch_key: 'manual', entries: remove.slice(0, 2) };
  const { items: [asset, field] } = await track('submit_proposal_batch', manual);
  assert.equal(asset.status, 'pending', JSON.stringify(asset));
  assert.equal(field.status, 'pending', JSON.stringify(field));
  const pending = store.getMaintenance(asset.changeId);
  assert.deepEqual(pending.proposal_base, targets[0][1]);
  assert.equal(pending.apply, undefined);
  assert.equal(pending.dsh_session_id, 'query-session');
  assert.equal(store.get('asset', asset_id).columns.length, 2);
  for (const invalid of [{ evidence: [] }, { proposal: {} }, { workflow: 'knowledge-proposal' },
    { status: 'applied' }, { review: { by: 'fake', at: pending.created_at, outcome: 'approved' } }]) {
    assert.equal(validateCandidate('change', { ...pending, ...invalid }).ok, false);
  }
  const policy = store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  assert.equal((await track('submit_proposal_batch', manual)).items[0].status, 'pending');
  const applied = store.reviewDeletion(asset.changeId, { by: 'owner' }, 'approved');
  assert.deepEqual(applied.apply.before, pending.proposal_base);
  assert.deepEqual(store.reviewDeletion(asset.changeId, { by: 'different', note: '重试' }, 'approved'), applied);
  assert.equal(applied.review.by, 'owner');
  assert.equal(store.get('asset', asset_id), undefined);
  assert.deepEqual(store.listDocumentHistory('asset', asset_id), [applied]);
  const rejected = store.reviewDeletion(field.changeId, { by: 'owner', note: '暂留' }, 'rejected');
  assert.equal(rejected.review.outcome, 'rejected');
  assert.deepEqual(store.reviewDeletion(field.changeId, { by: 'different' }, 'rejected'), rejected);
  assert.deepEqual(store.get('field', netAmount.id), netAmount);
  assert.throws(() => store.reviewDeletion(field.changeId, { by: 'owner' }, 'approved'));
  const update = await track('get_knowledge', { kind: 'field', id: 'order_id' });
  const batch = { batch_key: 'automatic', entries: [...remove.slice(2), { ...entries[0], rationale },
    { read_ref: update.read_ref, proposal: { aliases: ['订单号'] }, rationale: '补充正式别名' },
    { key: 'bad', ...deletion('r_123456789012') }] };
  const receipt = await track('submit_proposal_batch', batch);
  assert.deepEqual(receipt.items.map(x => x.status), [...Array(4).fill('automatic-applied'), 'failed'],
    JSON.stringify(receipt.items));
  for (const [i, item] of receipt.items.slice(0, 2).entries()) {
    const record = store.getKnowledgeChange(item.changeId).change;
    assert.equal(record.review.policy.version, policy.version);
    assert.deepEqual(record.apply.before, targets[i + 2][1]);
    assert.deepEqual(record.evidence, remove[i + 2].evidence);
    assert.equal(store.get(record.document.type, record.document.id), undefined);
    assert.equal(item.verification.verified, true, JSON.stringify(item));
    assert.equal(item.verification.approved[0].comparison, 'deleted');
  }
  assert.equal(validateCatalog(root).ok, true);
  const check = ids => track('get_knowledge_change', { view: 'verify', ids });
  assert.deepEqual((await check([asset.changeId, field.changeId])).items.map(row => row.comparison), ['deleted', 'not_applied']);
  const { items: [removed, retained] } = await track('get_knowledge_change', {
    view: 'review', ids: [asset.changeId, field.changeId],
  });
  assert.deepEqual(removed.diff, [{ path: '', before: pending.proposal_base }]);
  assert.equal(removed.basis, 'apply');
  assert.equal(retained.basis, 'proposal');
  assert.equal(retained.status, 'rejected');
  assert.deepEqual(retained.diff, [{ path: '', before: netAmount }]);
  const metricId = receipt.items[1].changeId;
  seedDocument(root, 'metric', atomic);
  assert.equal((await check([metricId])).items[0].verified, false);
  const recheck = await track('submit_proposal_batch', batch);
  assert.equal(recheck.items[1].verification.verified, false);
  const { submitted, objects, items: issues } = await summarize();
  assert.equal(issues.find(item => item.id === metricId).exceptions[0].comparison, 'identity_changed');
  assert.deepEqual(submitted, { total: 6, create: 1, update: 1, delete: 4, deleted: 2, published: 2, revised: 0,
    pending: 0, applying: 0, closed: 1, unverified: 1 });
  assert.equal(objects.published, 2);
  host.sessions = () => undefined;
  assert.deepEqual((await run('submit_proposal_batch', manual)).items.map(x => x.status), ['applied', 'rejected']);
  await assert.rejects(run('submit_proposal_batch', { ...manual, entries: [{ ...remove[0], rationale }, remove[1]] }),
    /BATCH_REQUEST_CONFLICT/u);
  assert.equal(store.list('change').length, 6);
  assert.deepEqual(store.get('metric', atomic.id), atomic);
});

test('deletion proposals reject incomplete, conflicting and out-of-scope inputs independently', async t => {
  const { root, store, track, query, run, validate, view } = await queryFixture(t);
  seedDocument(root, 'field', netAmount);
  seedDocument(root, 'metric', atomic);
  const { read_ref } = await track('get_knowledge', { kind: 'field', id: netAmount.id });
  const item = deletion(read_ref);
  await assert.rejects(run('submit_field_proposal', item), /read_ref|operation/u);
  await assert.rejects(validate({ read_ref, operation: 'delete' }), /operation/u);
  const pseudo = { ...item, field_id: netAmount.id, kind: 'field', before: netAmount };
  delete pseudo.read_ref;
  const fromAnother = await queryFixture(t);
  fromAnother.context.agent.session.id = fromAnother.view.header.id = 'other';
  seedDocument(fromAnother.root, 'field', netAmount);
  const foreign = await fromAnother.track('get_knowledge', { kind: 'field', id: netAmount.id });
  const { read_ref: other } = await track('get_knowledge', { kind: 'metric', id: atomic.id });
  const file = join(root, 'fields', netAmount.id + '.yaml');
  renameSync(file, file + '.old');
  seedDocument(root, 'field', netAmount);
  const owner = { by: 'owner', owner: true };
  store.saveAutoReviewPolicy({ enabled: true }, null, owner);
  const bad = [pseudo, { ...item, before: netAmount }, { ...deletion(other), '': 1, proposal: {} }, { ...item, review: { automatic: true } },
    deletion(foreign.read_ref), item, { ...deletion(other), evidence: [] }, { ...deletion(other), rationale: ' ' },
    { ...deletion(other), evidence: [queryLog('q_000000000000')] }];
  const sql = 'SELECT COUNT(*) FROM orders';
  const good = { ...deletion(other), evidence: [queryLog(await query(sql)), ...item.evidence] };
  const batch = { batch_key: 'strict', entries: [...bad.map((input, i) => ({ key: String(i), ...input })), good] };
  const { items } = await track('submit_proposal_batch', batch);
  assert.ok(items.slice(0, -1).every(row => row.status === 'failed' && !row.changeId), JSON.stringify(items));
  assert.equal(items[5].diagnostics[0].code, 'MAINTENANCE_STALE');
  assert.equal(items[8].diagnostics[0].path, '/evidence/0/query_ref');
  assert.equal(items.at(-1).verification.verified, true);
  const [record] = store.list('change');
  assert.equal(record.evidence[0].query.sql, sql);
  assert.deepEqual(store.get('field', netAmount.id), netAmount);
  const path = join(root, 'changes', record.id + '.yaml');
  record.evidence[1].detail = '非本次请求';
  writeFileSync(path, stringify(record, { aliasDuplicateObjects: false }));
  assert.equal((await run('submit_proposal_batch', batch)).items.at(-1).verification.read, 'receipt_mismatch');
  view.inheritedEventCount = view.cursor + 1;
  const inherited = await run('submit_proposal_batch', { batch_key: 'inherited', entries: [item] });
  assert.equal(inherited.items[0].diagnostics[0].code, 'READ_REFERENCE');
});

test('deletion approval rechecks references, open changes and full baselines without blocking rejection', async t => {
  const { root, store, track, run, order } = await queryFixture(t);
  const read = async (kind, id) => deletion((await track('get_knowledge', { kind, id })).read_ref);
  const asset = await read('asset', asset_id);
  const field = await read('field', order);
  const submit = (batch_key, ...entries) => run('submit_proposal_batch', { batch_key, entries });
  const blocked = await submit('blocked', field);
  assert.equal(blocked.items[0].diagnostics[0].path, '/columns/0/field_id');
  const { changeId } = (await submit('pending', asset)).items[0];
  assert.equal((await submit('again', asset)).items[0].diagnostics[0].relatedId, changeId);
  assert.equal(store.previewMaintenance({ kind: 'asset', documentId: asset_id }).blockers[0].id, changeId);
  const review = outcome => store.reviewDeletion(changeId, { by: 'owner' }, outcome);
  const change = await run('submit_asset_proposal', { read_ref: asset.read_ref, proposal: { description: '销售订单按实际明细行登记' }, rationale });
  assert.throws(() => review('approved'), e => e.diagnostics[0].relatedId === change.id);
  store.rejectAssetUpdate(change.id, { by: 'owner' });
  review('rejected');
  const target = { kind: 'asset', documentId: asset_id, target: { database: 'sales', tableName: 'purchase' } };
  const preview = store.previewMaintenance(target);
  store.applyMaintenance({ ...target, id: preview.id, revision: preview.revision, by: 'owner' });
  assert.ok(store.listDocumentHistory('asset', 'sales.purchase').some(x => x.id === changeId));
  assert.equal((await submit('moved', asset)).items[0].diagnostics[0].code, 'KNOWLEDGE_IDENTITY_CHANGED');
  seedDocument(root, 'field', netAmount);
  const amount = await read('field', netAmount.id);
  const { changeId: pending } = (await submit('amount', amount)).items[0];
  const using = { ...store.get('asset', 'sales.purchase'), id: 'sales.totals', table_name: 'totals',
    columns: [{ name: 'total', data_type: 'INT', field_id: netAmount.id }] };
  seedDocument(root, 'asset', using);
  const where = e => e.diagnostics.some(d => d.relatedId === using.id && d.path === '/columns/0/field_id');
  assert.ok(where(store.getKnowledgeChange(pending)));
  assert.throws(() => store.reviewDeletion(pending, { by: 'owner' }, 'approved'), where);
  assert.equal(store.getMaintenance(pending).review, undefined);
  store.reviewDeletion(pending, { by: 'owner' }, 'rejected');
  assert.equal(store.retryProposalBatchItem(blocked.id, field.read_ref).items[0].diagnostics[0].code, 'CANDIDATE_SESSION_UNAVAILABLE');
  assert.equal(validateCatalog(root).ok, true);
});

test('batch deletion after verified column and metric migration preserves the retained field', async t => {
  const { root, store, track, order, wrongBinding } = await queryFixture(t);
  const duplicate = { ...store.get('field', order), id: id(52), name: 'old_order_id' };
  seedDocument(root, 'field', duplicate);
  seedDocument(root, 'asset', { ...wrongBinding, columns: [{ name: 'order_id', data_type: 'TEXT', field_id: duplicate.id }] });
  const metric = derived(44, '旧编号成交量', [atomic], group(condition(duplicate, '12')));
  for (const doc of [atomic, metric]) seedDocument(root, 'metric', doc);
  store.saveAutoReviewPolicy({ enabled: true }, null, { owner: true, by: 'owner' });
  const uses = view => track('get_knowledge', { kind: 'field', id: duplicate.id, expand: 'referenced_by', ...(view && { view }) });
  const summary = await uses();
  assert.equal(summary.items.length, 3);
  assert.ok(summary.items.every(item => !item.read_ref));
  const { items } = await uses('full');
  const read = kind => items.find(x => x.kind === kind).read_ref;
  const retained = await track('get_knowledge', { kind: 'field', id: order });
  const audit = { rationale: '合并重复订单编号', evidence: [{ source: 'user', detail: '用户确认原编号和订单编号含义相同' }] };
  const edits = await track('submit_proposal_batch', { batch_key: 'migrate', entries: [
    { ...audit, read_ref: read('asset'), column_patch: [{ name: 'order_id', property: 'field_id', after: retained.document.name }] },
    { ...audit, read_ref: read('metric'), proposal: { where: group(condition(retained.document, '12')) } },
  ] });
  assert.ok(edits.items.every(row => row.verification?.verified), JSON.stringify(edits.items));
  assert.equal((await uses()).items.length, 1);
  const { items: [removed] } = await track('submit_proposal_batch', { batch_key: 'clean',
    entries: [{ ...deletion(read('field')), ...audit }] });
  assert.equal(removed.verification.verified, true);
  assert.equal(store.get('asset', wrongBinding.id).columns[0].field_id, order);
  assert.equal(store.get('metric', metric.id).where.conditions[0].field_id, order);
  assert.equal(validateCatalog(root).ok, true);
  const recreated = await track('submit_proposal_batch', { batch_key: 'restore', entries: [
    { key: 'new', operation: 'create', kind: 'field', field: duplicate, rationale: '独立重建' },
  ] });
  assert.equal(recreated.items[0].status, 'automatic-applied');
  unlinkSync(join(root, 'fields', duplicate.id + '.yaml'));
  const result = store.verifyKnowledgeChanges([removed.changeId]).items[0];
  assert.equal(result.verified, false);
  assert.deepEqual(result.approved[0].later, [recreated.items[0].changeId]);
});

test('deletion intents survive interruption, missing batch receipts and divergent staged snapshots', async t => {
  const { root, store, track, run, host } = await queryFixture(t);
  seedDocument(root, 'metric', atomic);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const item = deletion((await track('get_knowledge', { kind: 'metric', id: atomic.id })).read_ref);
  const submit = () => run('submit_proposal_batch', { batch_key: 'crash', entries: [item] });
  const publish = CatalogCore.prototype.publish;
  const stop = t.mock.method(CatalogCore.prototype, 'publish', function (write, operation) {
    if (write.kind === 'change' && parse(write.text).status === 'applied') throw new Error('interrupted after removal');
    return publish.call(this, write, operation);
  });
  const { items: [receipt], id: batchId } = await submit();
  stop.mock.restore();
  assert.equal(receipt.status, 'applying', JSON.stringify(receipt));
  const changeId = receipt.changeId;
  const first = store.getMaintenance(changeId);
  const restarted = new KnowledgeStore(root);
  assert.equal(restarted.get('metric', atomic.id), undefined);
  assert.equal(restarted.verifyKnowledgeChanges([changeId]).items[0].verified, false);
  const file = join(root, 'changes', changeId + '.yaml');
  const original = readFileSync(file);
  const wrong = structuredClone(first);
  wrong.apply.before.name = wrong.proposal_base.name = '其他口径';
  writeFileSync(file, stringify(wrong, { aliasDuplicateObjects: false }));
  assert.throws(() => restarted.resumeMaintenance(changeId), e => e.diagnostics[0].code === 'MAINTENANCE_RECOVERY_CONFLICT');
  writeFileSync(file, original);
  const batchPath = join(root, '.proposal-batches', batchId + '.json');
  const lost = JSON.parse(readFileSync(batchPath));
  delete lost.entries[0].accepted;
  writeFileSync(batchPath, JSON.stringify(lost));
  host.sessions = () => undefined;
  restarted.saveAutoReviewPolicy({ enabled: false }, first.review.policy.version, { by: 'another', owner: true });
  assert.equal((await submit()).items[0].status, 'applying');
  assert.deepEqual(restarted.reviewDeletion(changeId, { by: 'another' }, 'approved'), { ...first, status: 'applied' });
  assert.equal(restarted.resumeMaintenance(changeId).review.by, first.review.by);
  assert.equal(restarted.list('change').length, 1);
  assert.equal((await submit()).items[0].status, 'automatic-applied');
  assert.equal(validateCatalog(root).ok, true);
});

test('read baselines cannot cross deletion and recreation of an identical metric', async t => {
  const { root, store, track, run } = await queryFixture(t);
  seedDocument(root, 'metric', atomic);
  const { read_ref } = await track('get_knowledge', { kind: 'metric', id: atomic.name });
  const target = { kind: 'metric', documentId: atomic.id };
  const { revision } = store.previewMaintenance(target);
  store.applyMaintenance({ ...target, id: id(92), revision, by: 'owner', reason: '重建' });
  seedDocument(root, 'metric', atomic);
  await assert.rejects(run('submit_metric_proposal', { read_ref, proposal: { description: '过期' }, rationale }), /KNOWLEDGE_IDENTITY_CHANGED/u);
  const replay = await run('submit_proposal_batch', { batch_key: 'obsolete', entries: [deletion(read_ref)] });
  assert.equal(replay.items[0].diagnostics[0].code, 'KNOWLEDGE_IDENTITY_CHANGED');
  assert.deepEqual(store.get('metric', atomic.id), atomic);
});

test('lost source for one inspected patch does not invalidate other candidates from its preflight', async t => {
  const { track, validate, run, view, store, order } = await queryFixture(t);
  const { read_ref } = await track('get_knowledge', { kind: 'field', id: order });
  const read = view.events.at(-1);
  const { items } = await validate({ entries: [
    { key: 'order', read_ref, proposal: { aliases: ['销售订单'] } }, entries[0],
  ] });
  assert.ok(items.every(item => item.candidate_ref));
  delete read.data.meta;
  const batch = await run('submit_proposal_batch', { batch_key: 'partial-read',
    entries: items.map(({ candidate_ref }) => ({ candidate_ref, rationale })) });
  assert.deepEqual(batch.items.map(x => x.status), ['failed', 'pending']);
  assert.equal(store.get('change', batch.items[1].changeId).document.id, entries[0].field.id);
});

test('an unchanged dependency name in a structural patch cannot silently move to a replacement field', async t => {
  const { track, store, root, order, run } = await queryFixture(t);
  const { read_ref, document } = await track('get_knowledge', { kind: 'asset', id: asset_id });
  const before = store.get('field', order);
  store.editKnowledgeObject({ id: id(86), kind: 'field', documentId: order, before, after: { ...before, name: 'sales_order' }, by: 'owner' });
  seedDocument(root, 'field', { ...before, id: id(89) });
  const proposal = { columns: [...document.columns].reverse() };
  const { items: [receipt] } = await run('submit_proposal_batch', { batch_key: 'reorder', entries: [{ read_ref, proposal, rationale }] });
  assert.equal(store.get('change', receipt.changeId).proposal.columns[1].field_id, order);
});

test('an explicit preflight cannot update a replacement asset through a keyless candidate', async t => {
  const { store, root, run, validate } = await queryFixture(t);
  const old = store.get('asset', asset_id);
  const { candidate_ref } = await validate({ kind: 'asset', operation: 'update', asset_id,
    before: { description: null }, proposal: { description: '按销售订单明细行记录的下单快照' } });
  assert.ok(candidate_ref);
  const request = { kind: 'asset', documentId: asset_id };
  const { revision } = store.previewMaintenance(request);
  store.applyMaintenance({ ...request, id: id(87), revision, by: 'owner', reason: '重建' });
  seedDocument(root, 'asset', old);
  const batch = await run('submit_proposal_batch', { batch_key: 'old-asset', entries: [{ candidate_ref, rationale }] });
  assert.equal(batch.items[0].diagnostics[0]?.code, 'KNOWLEDGE_IDENTITY_CHANGED');
  await assert.rejects(run('submit_asset_proposal', { candidate_ref, rationale }), /KNOWLEDGE_IDENTITY_CHANGED/u);
  assert.equal(store.list('change').length, 1);
});

test('read patch keeps an unrelated rebind after the original dependency was retired', async t => {
  const { store, root, track, run, order, payment } = await queryFixture(t);
  const { read_ref } = await track('get_knowledge', { kind: 'asset', id: asset_id });
  const before = store.get('asset', asset_id);
  const after = { ...before, columns: [{ ...before.columns[0], field_id: payment }, before.columns[1]] };
  store.editAsset({ id: id(93), assetId: asset_id, before, after, by: 'owner' });
  const target = { kind: 'field', documentId: order };
  const { revision } = store.previewMaintenance(target);
  store.applyMaintenance({ ...target, id: id(94), revision, by: 'owner', reason: '停用' });
  const receipt = await run('submit_asset_proposal', { read_ref, proposal: { description: '按销售订单明细行记录的下单快照' }, rationale });
  assert.deepEqual(store.get('change', receipt.id).proposal_base, after);
  assert.equal(validateCatalog(root).ok, true);
});

test('a retryable read batch preserves new dependency bindings through repeated failures and a name change', async t => {
  const { store, root, track, run, host, query } = await queryFixture(t);
  const dependency = { id: id(91), name: 'invoice_code', semantic_type: 'identifier' };
  seedDocument(root, 'field', dependency);
  const { read_ref } = await track('get_knowledge', { kind: 'asset', id: asset_id });
  const evidence = [queryLog(await query('SELECT COUNT(*) FROM orders'))];
  const entry = { read_ref, rationale, evidence, column_patch: [{ name: 'order_id', property: 'field_id', after: dependency.name }] };
  const replay = async () => (await run('submit_proposal_batch', { batch_key: 'new-dependency', entries: [entry] })).items[0];
  host.allowed = () => false;
  assert.equal((await replay()).retryable, true);
  store.editKnowledgeObject({ id: id(92), kind: 'field', documentId: dependency.id, before: dependency,
    after: { ...dependency, name: 'original_invoice_code' }, by: 'owner' });
  seedDocument(root, 'field', { ...dependency, id: id(93) });
  assert.equal((await replay()).retryable, true);
  host.allowed = () => true;
  const accepted = await replay();
  assert.equal(accepted.status, 'pending', JSON.stringify(accepted.diagnostics));
  assert.equal(store.get('change', accepted.changeId).column_patch[0].after, dependency.id);
});
