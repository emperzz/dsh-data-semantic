import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { openWorkbenchPage } from './support/workbench.mjs';
import { hostFixture } from './support/dev-host.mjs';
import { ordersFixture } from './support/orders-fixture.mjs';
import { proposalModel } from './support/proposal-model.mjs';
import { seedDocument } from './support/seed-document.mjs';

test('Semantic reads the instance and only sent references through native DSH', { timeout: 210_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const { root, sources, store, payment } = ordersFixture(home);
  const card = { id: '01K00000000000000000000004', title: '订单归属', summary: '按 {{归属日}} 统计',
    status: 'active', body: 'ORDER_DOMAIN_BODY' };
  seedDocument(root, 'domain', card);
  const { databases: [{ id }] } = await sources.list();
  const requests = [];
  const calls = {
    profile: ['skill', { name: 'semantic-source-profiling' }],
    modeling: ['skill', { name: 'semantic-field-modeling' }],
    discover: ['list_sqlite_databases', {}],
    schema: ['get_sqlite_schema', { database_id: id }],
    grain: ['query_sqlite', { database_id: id, sql: 'SELECT count(*), count(distinct order_id) FROM orders' }],
    lookup: ['search_knowledge', { kind: 'asset', query: 'orders' }],
    resolve: ['search_knowledge', { kind: 'field', queries: [{ key: 's', query: 'status' }] }],
    detail: ['get_knowledge', { kind: 'field', id: payment }],
    domain: ['get_knowledge', { kind: 'domain', id: card.id }],
  };
  const model = await proposalModel(t, Object.fromEntries(Object.entries(calls).map(([key, [, args]]) => [key, args])),
    (key) => calls[key]?.[0], undefined, (body) => {
      if (body.tools?.length) requests.push(JSON.stringify(body.messages));
    });
  const snapshot = async () => Promise.all((await readdir(root, { recursive: true })).filter((file) => file.endsWith('.yaml'))
    .sort().map(async (file) => [file, await readFile(join(root, file), 'utf8')]));
  const before = await snapshot();
  // Observe recursive discovery at its filesystem boundary in the real child.
  const empty = join(await realpath(home), 'empty');
  const trace = join(home, 'scans.txt');
  const monitor = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { relative } from 'node:path';
    const open = fs.promises.opendir;
    fs.promises.opendir = function (path, ...args) {
      if (typeof path === 'string' && !relative(${JSON.stringify(empty)}, path)) {
        fs.appendFileSync(${JSON.stringify(trace)}, 'x');
      }
      return open.call(this, path, ...args);
    };
    syncBuiltinESMExports();`;
  const host = start(0, { NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(monitor),
    SEMANTIC_CATALOG_ROOT: root, DEEPSEEK_BASE_URL: model.baseURL,
    DEEPSEEK_API_KEY: 'semantic-browser-test-key' });
  const url = await host.ready;
  const page = await openWorkbenchPage(t, url, { timeout: 18_000 });
  const button = (name) => page.getByRole('button', { name, exact: true }).last();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  await button('新建 Semantic').click();
  await button('Semantic').waitFor();
  const session = () => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current')).sessionId);
  const current = await session();
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
  let index = 0;
  async function send(text) {
    if (text !== undefined) await composer.fill(text);
    await composer.press('Enter');
    await page.getByText('Synthetic model turn finished.', { exact: true }).nth(index++).waitFor();
    await button('Stop generating').waitFor({ state: 'hidden' });
    return requests.at(-1);
  }
  const latest = () => requests.at(-1).split('当前语义实例。').at(-1).split('"')[0];
  await composer.fill('/semantic-source-profiling');
  await page.getByRole('option', { name: /semantic-source-profiling/u }).waitFor();
  await composer.fill('请核对已发布定义');
  await button('收起会话').click();
  await page.getByRole('navigation', { name: '语义工作台导航' }).getByRole('button', { name: '资产', exact: true }).click();
  await page.getByRole('table', { name: '资产列表' }).getByRole('button', { name: 'sales.orders', exact: true }).click();
  await page.getByRole('region', { name: '资产详情' }).getByRole('button', { name: '询问助手', exact: true }).click();
  await composer.getByText('知识对象 asset: sales.orders', { exact: true }).first().waitFor();
  await send();
  assert.match(latest(), /SQLite 已配置.*自动审批=关闭.*资产=1，字段=2.*引用（请核实）=asset:sales.orders/u);
  assert.doesNotMatch(requests[0], /从来源到行粒度|逐列核对业务含义/u);
  for (const term of [card.id, card.title, card.summary, 'get_knowledge', '<available_skills>']) {
    assert.ok(requests[0].includes(term), term);
  }
  assert.ok(!requests[0].includes(card.body));
  // A second tab has its own session and an unsent draft, on the same DSH instance.
  const other = await page.context().browser().newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  await other.context().addCookies(await page.context().cookies());
  await other.goto(page.url());
  const notice = other.getByRole('dialog', { name: 'Preview Notice' });
  await notice.or(other.getByRole('button', { name: '新建 Semantic', exact: true })).first().waitFor();
  if (await notice.isVisible()) await notice.getByRole('button', { name: 'Continue', exact: true }).click();
  await other.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  await other.getByRole('button', { name: '新建 Semantic', exact: true }).click();
  await other.getByRole('button', { name: 'Semantic', exact: true }).last().waitFor();
  assert.notEqual(await other.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current')).sessionId), current);
  const draft = other.locator('[data-composer-input][contenteditable="true"]').first();
  await draft.fill('另一个标签页');
  await draft.press('Enter');
  await other.getByText('Synthetic model turn finished.', { exact: true }).first().waitFor();
  assert.match(latest(), /引用（请核实）=无/u);
  assert.ok(!requests.at(-1).includes('sales.orders'));
  await draft.fill('知识对象 asset: unsent.draft');
  await send('知识对象 field: ' + payment);
  assert.ok(!requests.at(-1).includes('unsent.draft'));
  await other.close();
  assert.ok(latest().includes('field:' + payment) && !latest().includes('asset:'));
  await composer.fill('知识对象 asset: sales.orders');
  await send('profile');
  assert.match(latest(), /引用（请核实）=无/u);
  assert.match(requests.at(-1), /从来源到行粒度/u);
  const stable = requests.at(-1).split('当前语义实例。').length;
  await send('modeling');
  assert.match(requests.at(-1), /逐列核对业务含义/u);
  assert.equal(requests.at(-1).split('当前语义实例。').length, stable);
  await send('discover');
  assert.match(latest(), /库数.*=1/u);
  for (const key of ['schema', 'grain', 'lookup', 'resolve', 'detail', 'domain']) await send(key);
  assert.equal(model.results.length, 9);
  assert.ok(JSON.stringify(model.results.at(-1)).includes(card.body));
  for (const result of model.results) assert.ok(!result.is_error, JSON.stringify(result));
  const grain = model.results.find(result => result.tool_use_id === 'semantic-grain');
  assert.deepEqual(JSON.parse(grain.content[0].text).pairs, [['count(*)', 3], ['count(distinct order_id)', 2]]);
  for (const term of ['shipments', 'sales.orders', 'binding', 'payment_status']) {
    assert.ok(JSON.stringify(model.results).includes(term), term);
  }
  await button('收起会话').click();
  await page.locator('.sw-native-sidebar').getByRole('button', { name: '语义工作台', exact: true }).click();
  await button('展开会话').click();
  assert.equal(await session(), current);
  await mkdir(empty);
  sources.configure({ kind: 'directory', path: empty });
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  assert.deepEqual(await snapshot(), before);
  seedDocument(root, 'field', { id: '01K00000000000000000000003', name: 'other_id',
    semantic_type: 'identifier' });
  seedDocument(root, 'domain', { ...card, id: '01K00000000000000000000005', title: '跨期订单' });
  const updated = await snapshot();
  await page.reload();
  await composer.waitFor();
  assert.equal(await session(), current);
  await send('refresh');
  assert.match(latest(), /未知.*自动审批=开启.*字段=3.*指标=0/u);
  assert.ok(requests.at(-1).split('当前语义实例。').at(-1).includes('跨期订单'));
  await assert.rejects(readFile(trace), { code: 'ENOENT' });
  await send('discover');
  assert.match(latest(), /库数.*=0/u);
  assert.equal(await readFile(trace, 'utf8'), 'x');
  assert.deepEqual(await snapshot(), updated);
  assert.deepEqual(store.listWorkbenchChanges(), []);
  assert.deepEqual(model.errors, []);
});
