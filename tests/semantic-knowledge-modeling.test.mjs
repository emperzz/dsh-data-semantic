import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { validateCatalog } from 'dsh-semantic-core';
import { knowledgeDiscoveryTools } from '../packages/semantic-plugin/src/knowledge-discovery-tools.ts';
import { metricProposalTool } from '../packages/semantic-plugin/src/metric-proposal-tool.ts';
import { hostFixture } from './support/dev-host.mjs';
import { ordersFixture } from './support/orders-fixture.mjs';
import { atomic, condition, derived, group, id, ratio } from './support/metric-discovery.mjs';
import { seedDocument } from './support/seed-document.mjs';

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
  const refund = { id: id(5), name: 'full_refund', schema_version: '4.1', semantic_type: 'text' };
  const refunded = derived(22, '全额退款订单数', [paid], group(condition(refund, 'Y')));
  const rate = { ...ratio, id: id(23), name: '退款率', formula: { ...ratio.formula,
    left: { kind: 'metric', metric_id: refunded.id }, right: { kind: 'metric', metric_id: paid.id } } };
  seedDocument(root, 'field', refund);
  for (const metric of [rows, orders]) seedDocument(root, 'metric', metric);
  const { id: paidId, ...noId } = paid;
  assert.equal((await preview(noId)).ok, false);
  const rationale = '按已确认的完整订单编号去重';
  const evidence = [{ source: 'documentation', locator: '统计规范 v3 §1', detail: '支付成功按订单编号去重' }];
  const submit = (metric) => run('submit_metric_proposal', { operation: 'create', metric, rationale, evidence });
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
  assert.deepEqual(result.parents[0].binding.where, refunded.where);
  assert.equal((await preview(rate)).ok, false);
  seedDocument(root, 'metric', refunded);
  assert.equal((await match(refunded, paid.where, paidId)).status, 'unresolved');
  const cycle = await run('validate_knowledge_candidate', { kind: 'metric', operation: 'update', metric_id: paidId,
    proposal: { parent_metric_ids: [refunded.id] } });
  assert.ok(cycle.diagnostics.some(({ code }) => code === 'METRIC_DEPENDENCY_CYCLE'));
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const approved = await run('submit_metric_proposal', { operation: 'create', metric: (await preview(rate)).candidate,
    rationale: '全额退款订单数除以已支付订单数' });
  assert.equal(approved.status, 'automatic-applied');
  const { change: record } = await run('get_knowledge_change', { id: approved.id });
  assert.equal(record.review.automatic, true);
  assert.equal(record.status, 'applied');
  assert.deepEqual(record.apply.after, rate);
  assert.deepEqual(store.get('metric', rate.id), rate);
  assert.equal(validateCatalog(root).ok, true);
});
