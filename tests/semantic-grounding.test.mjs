import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { SQLiteSources, validateCatalog } from 'dsh-semantic-core';
import { instanceSummary } from '../packages/semantic-plugin/src/instance-summary.ts';
import { sqliteTools } from '../packages/semantic-plugin/src/sqlite-host.ts';
import { apply } from '../packages/semantic-fullpage/semantic-context.mjs';
import { hostFixture } from './support/dev-host.mjs';
import { ordersFixture } from './support/orders-fixture.mjs';
import { seedDocument } from './support/seed-document.mjs';

test('profiling skill queries distinguish counts, key violations, truncated groups and conditional counterexamples', async (t) => {
  const skill = fs.readFileSync(new URL('../packages/semantic-plugin/skills/source-profiling.md', import.meta.url), 'utf8');
  const [counts, distribution, condition] = Array.from(skill.matchAll(/^```sql\s+([\s\S]*?)^```/gmu), match => match[1]);
  assert.ok(counts && distribution && condition);
  const { home } = await hostFixture(t);
  const path = join(home, 'readings.sqlite');
  const seed = (sql) => {
    const db = new DatabaseSync(path);
    try { db.exec(sql); } finally { db.close(); }
  };
  seed('CREATE TABLE daily_readings(device_id TEXT, day TEXT, state TEXT)');
  const sources = new SQLiteSources(join(home, 'source.json'));
  sources.configure({ kind: 'file', path });
  const { databases: [{ id: database_id }] } = await sources.list();
  const tool = sqliteTools(sources).find(tool => tool.name === 'query_sqlite');
  const context = { agent: { session: { id: 'profiling' } }, signal: new AbortController().signal };
  const query = (sql, options) => tool.execute({ database_id, sql, ...options }, context);

  const empty = await query(counts);
  assert.deepEqual(empty.columns, ['n', 'id_nulls', 'day_nulls', 'duplicate_groups']);
  assert.deepEqual(empty.rows, [[0, 0, 0, 0]]);
  seed("INSERT INTO daily_readings VALUES ('007','Mon','on'),('007','Tue','on'),('7','Mon',NULL)");
  assert.deepEqual((await query(counts)).rows, [[3, 0, 0, 0]]);
  assert.deepEqual(await query(distribution, { max_rows: 1 }), {
    columns: ['state', 'n'], rows: [['on', 2]], returned_rows: 1, truncated: true, truncation_reason: 'row_limit',
  });
  seed("INSERT INTO daily_readings VALUES (NULL,'Wed',''),('007','Tue','off')");
  assert.deepEqual((await query(counts)).rows, [[5, 1, 0, 1]]);
  // Equal totals for Monday and 'on' hide a violation and an unknown on Monday.
  seed("INSERT INTO daily_readings VALUES ('008','Mon','off'),('009','Tue','on')");
  assert.deepEqual((await query(condition)).rows, [[3, 1, 1]]);
});

test('exact by binding can pass catalog validation despite conflicting shipment semantics', async (t) => {
  const { home } = await hostFixture(t);
  const { root, store, sources, payment, order, wrongBinding } = ordersFixture(home);
  const orders = store.get('asset', 'sales.orders');
  const notes = '以支付流水为准，未支付也保留明细';
  orders.columns[1].notes = notes;
  const assets = join(root, 'assets');
  fs.writeFileSync(join(assets, fs.readdirSync(assets)[0]), JSON.stringify(orders));
  const { items: [result, key] } = store.resolveKnowledgeFields([{ key: 's', query: 'status' }, { key: 'k', query: 'order_id' }]);
  assert.equal(result.status, 'exact');
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].id, payment);
  assert.equal(result.candidates[0].match.by, 'binding');
  assert.deepEqual(result.candidates[0].bindings, [{ assetId: 'sales.orders', column: 'status', fieldName: 'payment_status', fieldId: payment, notes }]);
  assert.deepEqual(store.searchKnowledge('field', 'status').matches, result.candidates);
  assert.equal(store.searchKnowledge('asset', 'status').matches[0].bindings_truncated, true);
  const { items } = store.getPublishedKnowledgeBatch('field', [result.candidates[0].id, key.candidates[0].id]);
  assert.deepEqual(items.map(item => item.id), [payment, order]);
  assert.deepEqual(items[0].document.enum_values.map(entry => entry.value), ['paid', 'unpaid']);
  assert.equal(items[1].document.semantic_type, 'identifier');
  const { databases: [{ id }] } = await sources.list();
  const rows = async (sql) => (await sources.query(id, sql)).rows;
  assert.deepEqual(await rows('SELECT status FROM shipments ORDER BY shipment_id'), [['in_transit'], ['delivered']]);
  assert.deepEqual(await rows('SELECT count(*), count(distinct order_id), count(note) FROM orders'), [[3, 2, 1]]);
  assert.deepEqual(await rows('SELECT order_id,line_no FROM orders GROUP BY order_id,line_no HAVING count(*)>1'), []);
  seedDocument(root, 'asset', wrongBinding);
  assert.equal(validateCatalog(root).ok, true);
});

test('instance facts count directory entries only on change and never trigger discovery', async (t) => {
  const { home } = await hostFixture(t);
  const { root, store, sources, path } = ordersFixture(home);
  const other = new SQLiteSources(join(home, 'other.json'));
  const summary = instanceSummary(root, store, sources);
  fs.rmdirSync(join(root, 'domain'));
  fs.rmdirSync(join(root, 'metrics'));
  const reads = t.mock.method(fs, 'readdirSync');
  const scans = t.mock.method(sources, 'list');
  syncBuiltinESMExports();
  t.after(() => { reads.mock.restore(); syncBuiltinESMExports(); });
  assert.match(summary(), /未发现过.*字段=2.*领域卡=目录缺失/u);
  const initial = reads.mock.callCount();
  assert.equal(initial, 2);
  for (let i = 0; i < 10; i++) summary();
  assert.equal(reads.mock.callCount(), initial);
  assert.equal(scans.mock.callCount(), 0);
  fs.writeFileSync(join(root, 'fields', 'broken.yml'), '[');
  fs.writeFileSync(join(root, 'fields', '.ignored.yaml'), '');
  assert.match(summary(), /字段=3/u);
  assert.equal(reads.mock.callCount(), initial + 1);
  await sources.list();
  assert.match(summary(), /库数.*=1/u);
  assert.match(other.discoverySummary(), /未配置/u);
  assert.match(sources.discoverySummary(Date.now() + 301000), /过期/u);
  fs.unlinkSync(path);
  await sources.list();
  assert.match(summary(), /发现不完整/u);
  fs.writeFileSync(join(home, 'semantic-sqlite-source.json'), 'bad');
  fs.writeFileSync(join(root, '.auto-review.json'), 'bad');
  fs.writeFileSync(join(root, 'metrics'), 'bad');
  assert.match(summary(), /SQLite 未知（读取失败）.*自动审批=未知.*字段=3.*指标=未知/u);
});

test('context providers isolate agents and tabs, ignore non-user text and read facts once per accepted step', async () => {
  let provider, step, reads = 0;
  apply({ semanticInstance: { summary: () => String(++reads) },
    systemPrompt: { section() {}, context(entry) { if (entry.name === 'semantic:instance') provider = entry.text; } },
    on(name, handler) { assert.equal(name, 'agent/pre-step'); step = handler; } });
  const a = {}, b = {};
  const enter = (agent, turn, text, kind = 'user') => step({ agent, turn, signal: AbortSignal.timeout(1000) },
    async () => ({ kind: 'enter', messages: [{ source: { kind }, content: text ? [{ type: 'text', text }] : [] }] }));
  await enter(a, 1, '知识对象 asset: sales.orders');
  await enter(b, 1, '知识对象 asset: sales.shipments');
  for (let i = 0; i < 5; i++) {
    assert.match(provider({ agent: a }), /=asset:sales.orders$/u);
    assert.match(provider({ agent: b }), /=asset:sales.shipments$/u);
  }
  assert.equal(reads, 2);
  await enter(a, 1, '知识对象 asset: hidden', 'runtime-context');
  assert.match(provider({ agent: a }), /=asset:sales.orders$/u);
  await enter(a, 2, '', 'retry');
  assert.match(provider({ agent: a }), /=asset:sales.orders$/u);
  const cold = {};
  await enter(cold, 2, '', 'retry');
  assert.match(provider({ agent: cold }), /原问题/u);
  await enter(a, 3, '知识对象 field: 未发草稿\n知识对象 domain: incomplete\n普通问题');
  assert.match(provider({ agent: a }), /=无$/u);
  await enter(a, 4, Array.from({ length: 1000 }, (_, i) => '知识对象 asset: ref_' + i).join('\n'));
  assert.match(provider({ agent: a }), /asset:ref_0.*原文/u);
  assert.ok(provider({ agent: a }).length < 1200);
  await enter(a, 5, '知识对象 asset: ' + 'x'.repeat(4000));
  assert.match(provider({ agent: a }), /原文/u);
  assert.ok(provider({ agent: a }).length < 1200);
});
