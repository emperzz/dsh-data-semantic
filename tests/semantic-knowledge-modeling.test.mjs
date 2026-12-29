import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { validateCandidate, validateCatalog } from 'dsh-semantic-core';
import { knowledgeDiscoveryTools } from '../packages/semantic-plugin/src/knowledge-discovery-tools.ts';
import { knowledgeProposalTool } from '../packages/semantic-plugin/src/knowledge-proposal-tool.ts';
import { metricProposalTool } from '../packages/semantic-plugin/src/metric-proposal-tool.ts';
import { hostFixture } from './support/dev-host.mjs';
import { ordersFixture } from './support/orders-fixture.mjs';
import { atomic, condition, derived, group, id, ratio } from './support/metric-discovery.mjs';
import { seedDocument } from './support/seed-document.mjs';

test('field tools preserve code text and normalize safe integers on create and list-only updates', async t => {
  const { home } = await hostFixture(t);
  const { store, root } = ordersFixture(home);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const preflight = knowledgeDiscoveryTools(store).find(tool => tool.name === 'validate_knowledge_candidate');
  const submit = knowledgeProposalTool(store, 'field');
  const context = { agent: { session: { id: 'codes' } }, signal: new AbortController().signal };
  const check = args => preflight.execute({ kind: 'field', include_candidate: true, ...args }, context);
  const evidence = [{ source: 'user', detail: '01 和 1 是两个编码' }];
  const send = args => submit.execute({ ...args, rationale: '按完整码表登记', evidence }, context);
  const field = { name: 'district_code', semantic_type: 'enum', aliases: { item: '001' },
    enum_values: [{ value: '00' }, { value: '08' }, { value: 31, label: '特殊学校' }, { value: '9007199254740993' }] };
  const original = structuredClone(field);
  const created = await check({ operation: 'create', field });
  assert.ok(created.ok, JSON.stringify(created.diagnostics));
  const { id } = created.document;
  assert.deepEqual(created.candidate.enum_values, [
    { value: '00' }, { value: '08' }, { value: '31', label: '特殊学校' }, { value: '9007199254740993' },
  ]);
  assert.deepEqual(created.candidate.aliases, ['001']);
  assert.equal(validateCandidate('field', { ...created.candidate, enum_values: field.enum_values }).ok, false);
  const receipt = await send({ operation: 'create', field: { ...field, id } });
  assert.equal(receipt.verification.verified, true);
  assert.deepEqual(store.get('field', id), created.candidate);
  assert.deepEqual(store.get('change', receipt.id).evidence, evidence);
  assert.deepEqual(field, original);

  const update = (proposal, before) => ({ operation: 'update', field_id: id, before, proposal });
  const edit = update({ enum_values: [{ value: 0 }, { value: 1 }, { value: '01' }] }, { enum_values: created.candidate.enum_values });
  const revised = await check(edit);
  assert.deepEqual(revised.candidate.enum_values, [{ value: '0' }, { value: '1' }, { value: '01' }]);
  const changed = await send(edit);
  assert.deepEqual(store.get('change', changed.id).proposal, { enum_values: revised.candidate.enum_values });
  assert.deepEqual(store.get('field', id), revised.candidate);
  await send(update({ semantic_type: 'dimension', enum_values: null },
    { semantic_type: revised.candidate.semantic_type, enum_values: revised.candidate.enum_values }));
  assert.equal('enum_values' in store.get('field', id), false);
  assert.ok(validateCatalog(root).ok);
});

test('an alias update preserves the definition and resolves business terms and the physical column together', async t => {
  const { home } = await hostFixture(t);
  const { store, order } = ordersFixture(home);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const exec = { agent: { session: { id: 'terms' } }, signal: new AbortController().signal };
  const submit = knowledgeProposalTool(store, 'field');
  const original = store.get('field', order);
  const aliases = ['销售订单号', 'SO Number'];
  const send = (value, before) => submit.execute({ operation: 'update', field_id: order, proposal: { aliases: value }, before,
    rationale: '补充业务检索词', evidence: [{ source: 'user', detail: '销售订单号也称 SO Number' }] }, exec);
  await assert.rejects(send(aliases, {}), /before/u);
  await assert.rejects(send({ item: aliases }, { aliases: null }), /aliases/u);
  assert.deepEqual(store.list('change'), []);
  await send(aliases, { aliases: null });
  assert.deepEqual(store.get('field', order), { ...original, aliases });
  const resolve = knowledgeDiscoveryTools(store).find(tool => tool.name === 'search_knowledge');
  const { items } = await resolve.execute({ kind: 'field', queries: [...aliases, 'order_id'].map(query => ({ key: query, query })) }, exec);
  for (const { candidates } of items) {
    assert.equal(candidates[0].id, order);
    assert.equal(candidates[0].bindings[0].assetId, 'sales.orders');
  }
});

test('invalid and duplicate field codes keep their diagnostic paths and cannot be proposed', async t => {
  const { home } = await hostFixture(t);
  const { store } = ordersFixture(home);
  const preflight = knowledgeDiscoveryTools(store).find(tool => tool.name === 'validate_knowledge_candidate');
  const submit = knowledgeProposalTool(store, 'field');
  const context = { agent: { session: { id: 'codes' } }, signal: new AbortController().signal };
  const field = enum_values => ({ name: 'status_code', semantic_type: 'enum', enum_values });
  const invalid = field([true, null, 1.5, 9007199254740992].map(value => ({ value })).concat({ value: 0, label: 1 }));
  const result = await preflight.execute({ kind: 'field', operation: 'create', field: invalid }, context);
  assert.deepEqual(result.diagnostics.map(item => item.path), [
    '/enum_values/0/value', '/enum_values/1/value', '/enum_values/2/value', '/enum_values/3/value', '/enum_values/4/label',
  ]);
  const duplicate = field([{ value: 1 }, { value: '1' }]);
  const repeated = await preflight.execute({ kind: 'field', operation: 'create', field: duplicate }, context);
  assert.ok(repeated.diagnostics.some(d => d.code === 'FIELD_ENUM_DUPLICATE_VALUE' && d.path === '/enum_values/1/value'));
  for (const input of [invalid, duplicate]) {
    await assert.rejects(submit.execute({ operation: 'create', field: input, rationale: '编码校验' }, context), /enum_values/u);
  }
  assert.deepEqual(store.list('change'), []);
});

test('formula preflight explains numeric literals without converting them or hiding dependency errors', async t => {
  const { home } = await hostFixture(t);
  const { store, root, payment } = ordersFixture(home);
  const paid = derived(21, '已支付明细行数', [atomic], group(condition({ id: payment }, 'paid')));
  for (const metric of [atomic, paid]) seedDocument(root, 'metric', metric);
  const tool = knowledgeDiscoveryTools(store).find(tool => tool.name === 'validate_knowledge_candidate');
  const context = { agent: { session: { id: 'formula' } }, signal: new AbortController().signal };
  const scale = (key, value, left) => ({ key, kind: 'metric', operation: 'create',
    metric: { name: key, type: 'composite', formula: { kind: 'binary', operator: '*', left, right: { kind: 'number', value } } } });
  const share = { kind: 'binary', operator: '/', left: { kind: 'metric', metric_id: paid.id },
    right: { kind: 'metric', metric_id: atomic.id } };
  const args = { entries: [scale('bad', 12.5, share), scale('one', '12.5', share.left), scale('ok', '12.5', share)],
    include_candidate: true };
  const result = await tool.execute(args, context);
  const [bad, one, ok] = result.items;
  assert.equal(bad.ok, false);
  assert.equal(bad.candidate_ref, undefined);
  assert.equal(args.entries[0].metric.formula.right.value, 12.5);
  assert.ok(bad.diagnostics.some(d => d.code === 'if'));
  const [summary, json] = tool.output.render(args, result)[0].text.split('\n');
  assert.doesNotMatch(summary, /must match.*schema/u);
  const issue = JSON.parse(json).items.find(item => item.key === 'bad').diagnostics
    .find(d => d.code === 'type' && d.path === '/formula/right/value');
  assert.match(issue.message, /number 12\.5.*字符串.*"value":"\+100"/u);
  assert.equal(one.diagnostics[0].code, 'METRIC_FORMULA_INPUT_COUNT');
  assert.ok(ok.ok && ok.candidate_ref);
  assert.equal(ok.candidate.formula.right.value, '12.5');
  assert.deepEqual(store.list('change'), []);
});

test('metric creation keeps the preflight scope, distinguishes detail counts and checks ratio inputs', async (t) => {
  const { home } = await hostFixture(t);
  const { store, order, payment, root, path } = ordersFixture(home);
  const tools = [...knowledgeDiscoveryTools(store), metricProposalTool(store)];
  const context = { agent: { session: { id: 'modeling' } }, signal: new AbortController().signal };
  const run = (name, args) => tools.find((tool) => tool.name === name).execute(args, context);
  const preview = (metric) => run('validate_knowledge_candidate', { kind: 'metric', operation: 'create', metric, include_candidate: true });
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assert.deepEqual(Object.values(db.prepare("SELECT count(*), count(distinct order_id) FROM orders WHERE status='paid'").get()), [2, 1]);
  } finally { db.close(); }

  const rows = { ...atomic, name: '明细行数' };
  const orders = { ...atomic, id: id(20), name: '订单数', calculation: { type: 'aggregate',
    expression: { function_id: 'count_distinct', operands: [{ field_id: order }] } } };
  const paid = derived(21, '已支付订单数', [orders], group(condition({ id: payment }, 'paid')));
  const refund = { id: id(5), name: 'full_refund', semantic_type: 'text' };
  const refunded = derived(22, '全额退款订单数', [paid], group(condition(refund, 'Y')));
  const rate = { ...ratio, id: id(23), name: '退款率', formula: { ...ratio.formula,
    left: { kind: 'metric', metric_id: refunded.id }, right: { kind: 'metric', metric_id: paid.id } } };
  seedDocument(root, 'field', refund);
  for (const metric of [rows, orders]) seedDocument(root, 'metric', metric);
  const { id: paidId, ...noId } = paid;
  const allocated = await preview(noId);
  assert.equal(allocated.ok, true);
  assert.match(allocated.document.id, /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/u);
  assert.deepEqual(allocated.candidate, { ...noId, id: allocated.document.id });
  const evidence = [{ source: 'documentation', locator: '统计规范 v3 §1',
    detail: '退款率为已支付且全额退款的订单数除以已支付订单数，均按订单编号去重。' }];
  const submit = (metric, rationale = '复用订单数的去重口径，按支付状态筛选退款率分母') =>
    run('submit_metric_proposal', { operation: 'create', metric, rationale, evidence });
  assert.equal((await preview({ ...noId, id: '' })).ok, false);
  await assert.rejects(submit({ ...noId, id: 'bad' }), /\/id/u);
  const malformed = { ...paid, parent_metric_ids: { item: orders.id }, where: {
    conjunction: 'AND', conditions: { item: paid.where.conditions[0] } } };
  await assert.rejects(submit(malformed), /metric\.parent_metric_ids.*must be an array.*metric\.where\.conditions.*must be an array/u);
  assert.deepEqual(store.list('change'), []);
  const check = await preview(paid);
  assert.equal(check.ok, true);
  const receipt = await submit(check.candidate);
  assert.equal(receipt.status, 'pending');
  assert.equal(receipt.metric_id, paidId);
  const detail = () => run('get_knowledge_change', { id: receipt.id });
  const { change, candidate } = await detail();
  assert.deepEqual(candidate, paid);
  assert.equal(change.dsh_session_id, 'modeling');
  assert.deepEqual(change.evidence, evidence);
  assert.equal((await preview(refunded)).ok, false);
  assert.equal(store.get('metric', paidId), undefined);
  store.approveMetricProposal(receipt.id, { by: 'owner' });
  assert.deepEqual((await detail()).change.apply.after, store.get('metric', paidId));

  const match = (parent, where, editing_id) => run('match_metric', {
    draft: { parent_metric_ids: [parent.id], where }, ...(editing_id && { editing_id }),
  });
  assert.deepEqual((await match(orders, paid.where)).identical.map(({ id }) => id), [paidId]);
  assert.deepEqual((await match(rows, paid.where)).identical, []);
  assert.deepEqual((await match(orders, paid.where, paidId)).identical, []);
  const result = await match(orders, group(...paid.where.conditions, ...refunded.where.conditions));
  assert.equal(result.parents[0].id, paidId);
  assert.deepEqual(result.parents[0].binding.where, group(condition({ id: refund.name }, 'Y')));
  assert.equal((await preview(rate)).ok, false);
  const numerator = await submit((await preview(refunded)).candidate, '在已支付订单中筛选全额退款订单，作为退款率分子');
  assert.equal(numerator.status, 'pending');
  assert.equal((await preview(rate)).ok, false);
  store.approveMetricProposal(numerator.id, { by: 'owner' });
  assert.deepEqual(store.get('metric', refunded.id), refunded);
  assert.equal((await match(refunded, paid.where, paidId)).status, 'unresolved');
  const cycle = await run('validate_knowledge_candidate', { kind: 'metric', operation: 'update', metric_id: paidId,
    before: { parent_metric_ids: paid.parent_metric_ids }, proposal: { parent_metric_ids: [refunded.id] } });
  assert.ok(cycle.diagnostics.some(({ code }) => code === 'METRIC_DEPENDENCY_CYCLE'));
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const approved = await submit((await preview(rate)).candidate, '全额退款订单数除以已支付订单数');
  assert.equal(approved.status, 'automatic-applied');
  const { change: record } = await run('get_knowledge_change', { id: approved.id });
  assert.equal(record.review.automatic, true);
  assert.equal(record.status, 'applied');
  assert.deepEqual(record.evidence, evidence);
  assert.deepEqual(record.apply.after, rate);
  assert.deepEqual(store.get('metric', rate.id), rate);
  assert.equal(validateCatalog(root).ok, true);
});

test('a single text alias survives metric preflight, resubmission and approval with all evidence', async (t) => {
  const { home } = await hostFixture(t);
  const { store, root, order, payment } = ordersFixture(home);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const orders = { ...atomic, name: '订单数', calculation: { type: 'aggregate',
    expression: { function_id: 'count_distinct', operands: [{ field_id: order }] } } };
  seedDocument(root, 'metric', orders);
  const preview = knowledgeDiscoveryTools(store).find(tool => tool.name === 'validate_knowledge_candidate');
  const tool = metricProposalTool(store);
  const context = { agent: { session: { id: 'paid' } }, signal: new AbortController().signal };
  const metric = { name: '已支付订单数', type: 'derived', aliases: { item: '支付成功订单量' },
    parent_metric_ids: [orders.id], where: group(condition({ id: payment }, 'paid')) };
  const evidence = [{ source: 'documentation', locator: '统计规范 §1' },
    { source: 'ddl', detail: '订单编号按文本读取' }, { source: 'user', detail: '0012 与 12' }];
  const args = { operation: 'create', rationale: '按订单编号去重', evidence };
  const check = await preview.execute({ kind: 'metric', operation: 'create', metric, include_candidate: true }, context);
  assert.ok(check.ok, JSON.stringify(check));
  const id = check.document.id;
  const expected = { ...metric, id, aliases: ['支付成功订单量'] };
  assert.deepEqual(check.candidate, expected);
  assert.deepEqual(store.list('change'), []);
  assert.deepEqual(metric.aliases, { item: '支付成功订单量' });
  assert.equal(Object.hasOwn(metric, 'id'), false);
  assert.equal(validateCandidate('metric', { ...metric, id }).ok, false);
  for (const aliases of [{ item: 12 }, { item: 'a', extra: 'b' }, { item: ['a'] }, 'a']) {
    await assert.rejects(tool.execute({ ...args, metric: { ...metric, id, aliases } }, context), /aliases/u);
  }
  await assert.rejects(tool.execute({ ...args, metric: expected, evidence: { item: evidence[0] } }, context), /evidence/u);
  assert.deepEqual(store.list('change'), []);
  await assert.rejects(tool.execute({ ...args, metric: expected, evidence: [{ source: 'query_log', detail: '0012 与 12' }] },
    context), /evidence\/0\/query_ref/u);
  const receipt = await tool.execute({ ...args, metric: { ...metric, id } }, context);
  assert.equal(receipt.metric_id, id);
  const record = store.get('change', receipt.id);
  assert.deepEqual(record.evidence, evidence);
  assert.deepEqual(record.apply.after, expected);
  assert.deepEqual(store.get('metric', id), expected);
  await assert.rejects(tool.execute({ operation: 'update', metric_id: id, before: { aliases: expected.aliases }, proposal: { aliases: metric.aliases },
    rationale: '补充别名' }, context), /aliases/u);
  const next = { ...metric, name: '指定订单数', aliases: ['0012', '12'], where: group(condition({ id: order }, '0012')) };
  const direct = await tool.execute({ ...args, metric: next }, context);
  assert.match(direct.metric_id, /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/u);
  assert.deepEqual(store.get('metric', direct.metric_id), { ...next, id: direct.metric_id });
  assert.ok(validateCatalog(root).ok);
});
