import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { KnowledgeStore, validateCatalog } from 'dsh-semantic-core';
import { hostFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';

const orderId = { schema_version: '4.1', id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
const returnStatus = { schema_version: '4.1', id: '01K00000000000000000000002', name: 'return_status', semantic_type: 'identifier' };
const shipmentId = { schema_version: '4.1', id: '01K00000000000000000000003', name: 'shipment_id', semantic_type: 'identifier' };
const orderCount = {
  schema_version: '3.0', id: '01K00000000000000000000004', name: '订单总数', type: 'atomic',
  calculation: { type: 'aggregate', expression: { function_id: 'count_rows', operands: [] } },
};
const shipmentCount = { ...orderCount, id: '01K00000000000000000000005', name: '发货总数' };
const manifestId = { ...orderId, id: '01K00000000000000000000006', name: 'manifest_id' };
const manifestCount = { ...orderCount, id: '01K00000000000000000000007', name: '清单总数' };

function table(name, columns) {
  return { schema_version: '4.1', id: `analytics.${name}`, database: 'analytics', table_name: name,
    kind: 'table', source_system: 'mysql', columns };
}

const orderColumn = { name: 'order_id', data_type: 'bigint', field_id: orderId.id };
const orders = table('orders', [orderColumn]);
const returns = table('returns', [orderColumn, { name: 'return_status', data_type: 'varchar', field_id: returnStatus.id }]);
const shipments = table('shipments', [orderColumn, { name: 'shipment_id', data_type: 'bigint', field_id: shipmentId.id },
  { name: 'shipment_total', data_type: 'bigint', metric_id: shipmentCount.id },
  { name: 'order_total', data_type: 'bigint', metric_id: orderCount.id }]);
const manifests = table('manifests', [orderColumn, { name: 'manifest_id', data_type: 'bigint', field_id: manifestId.id },
  { name: 'manifest_total', data_type: 'bigint', metric_id: manifestCount.id }]);

test('locked DSH previews both asset import shapes, reconfirms changed dependencies and resumes interrupted publication',
  { timeout: 120_000 }, async (t) => {
    const { home, start } = await hostFixture(t);
    const root = join(home, 'catalog');
    const store = new KnowledgeStore(root);
    store.create('field', orderId);
    store.create('metric', orderCount);
    const model = await proposalModel(t, {
      'returns-import': { asset: returns, fields: [returnStatus], metrics: [], rationale: '登记退货表及逻辑字段' },
      'shipments-import': { asset: shipments, fields: [shipmentId], metrics: [shipmentCount],
        rationale: '登记发货表及其统计口径', evidence: [{ source: 'ddl', locator: 'shipments.sql#L1' }] },
      'manifests-import': { asset: manifests, fields: [manifestId], metrics: [manifestCount], rationale: '登记清单及其统计口径' },
      'orders-create': { asset: orders, rationale: '单独登记已有字段的订单表' },
    }, (key) => key === 'orders-create' ? 'submit_asset_creation' : 'submit_asset_import');
    const host = start(0, { SEMANTIC_CATALOG_ROOT: root, DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'synthetic-import-browser-key' });
    const url = await host.ready;
    const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
    t.after(() => browser.close());
    const page = await browser.newPage({
      colorScheme: 'light', locale: 'en-US', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 },
    });
    page.setDefaultTimeout(12_000);
    const evidence = process.env.SEMANTIC_IMPORT_EVIDENCE_DIR;
    if (evidence) await mkdir(evidence, { recursive: true });
    async function capture(name) {
      if (evidence) await page.screenshot({ path: join(evidence, `dsh-${name}.png`), animations: 'disabled' });
    }

    await page.goto(url.href);
    await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'New session', exact: true }).last().click();
    const readSession = () => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
    const session = await readSession();
    const workbench = page.getByRole('navigation', { name: '语义工作台导航' });
    const changes = page.getByRole('region', { name: '变更', exact: true });
    const detail = changes.getByRole('region', { name: '提案详情', exact: true });
    const input = page.locator('[data-composer-input][contenteditable="true"]').first();
    const collapse = page.getByRole('button', { name: '收起会话', exact: true });
    const expand = page.getByRole('button', { name: '展开会话', exact: true });
    const finished = page.getByText('Synthetic model turn finished.', { exact: true });
    const group = (name) => detail.getByRole('region', { name, exact: true });
    const decision = (name) => detail.getByRole('button', { name, exact: true });
    let turn = 0;

    async function submit(key, asset) {
      if (await expand.isVisible()) await expand.click();
      await input.fill(key);
      await input.press('Enter');
      await finished.nth(turn++).waitFor();
      assert.deepEqual(model.turns.find((entry) => entry.key === key), { key, declared: true }, 'DSH must declare the proposal tool');
      const receipt = model.results.at(-1);
      const record = store.listWorkbenchChanges().find((entry) => entry.document.id === asset.id);
      assert.ok(record && receipt && receipt.is_error !== true, JSON.stringify(receipt ?? model.errors));
      assert.equal(record.status, 'pending');
      assert.equal(record.dsh_session_id, session);
      assert.equal(store.get('asset', asset.id), undefined);
      await collapse.click();
      return record.id;
    }

    async function openProposal(asset, action = '审核') {
      await workbench.getByRole('button', { name: '变更', exact: true }).click();
      if (await detail.isVisible()) await decision('返回变更列表').click();
      await changes.getByRole('button', { name: '刷新', exact: true }).click();
      await changes.getByRole('button', { name: `${action} ${asset.id}`, exact: true }).click();
    }

    async function verifyPublication(id, asset, field, metrics) {
      await detail.getByText('已批准', { exact: true }).first().waitFor();
      await detail.getByText(id, { exact: true }).first().waitFor();
      assert.deepEqual(store.get('asset', asset.id), asset);
      const record = store.get('change', id);
      assert.equal(record.status, 'applied');
      assert.deepEqual(record.apply.after, asset);
      if (field) {
        assert.deepEqual(store.get('field', field.id), field);
        assert.deepEqual(record.apply.fields_after, [field]);
        assert.deepEqual(record.apply.metrics_after, metrics);
        for (const metric of metrics) assert.deepEqual(store.get('metric', metric.id), metric);
        await group('成员结算').getByText(field.name, { exact: true }).waitFor();
      }
      assert.equal(store.listWorkbenchChanges().filter((entry) => entry.document.id === asset.id).length, 1);
      return record;
    }

    const returnsProposal = await submit('returns-import', returns);
    await openProposal(returns);
    await group('目标资产').getByText(returns.id, { exact: true }).waitFor();
    await group('拟新增字段').getByText(returnStatus.name, { exact: true }).waitFor();
    await group('拟新增指标').getByText('该包没有新增指标。', { exact: true }).waitFor();
    await group('复用的依赖').getByText(orderId.name, { exact: true }).waitFor();
    assert.equal(store.get('field', returnStatus.id), undefined);
    await capture('field-only');
    await decision('批准建档').click();
    await decision('确认批准').click();
    await verifyPublication(returnsProposal, returns, returnStatus, []);

    const shipmentsProposal = await submit('shipments-import', shipments);
    await openProposal(shipments);
    await group('目标资产').getByText(shipments.id, { exact: true }).waitFor();
    await group('拟新增字段').getByText(shipmentId.name, { exact: true }).waitFor();
    await group('拟新增指标').getByText(shipmentCount.name, { exact: true }).waitFor();
    await group('复用的依赖').getByText(orderId.name, { exact: true }).waitFor();
    await group('复用的依赖').getByText(orderCount.name, { exact: true }).waitFor();
    await detail.getByText('shipments.sql#L1', { exact: true }).waitFor();
    await capture('field-and-metric');

    const updatedCount = { ...orderCount, description: '复核后更新订单总数定义' };
    store.replace('metric', orderCount.id, updatedCount);
    await decision('批准建档').click();
    const dependency = detail.getByRole('checkbox', { name: '已核对上述依赖变化', exact: true });
    await dependency.waitFor();
    await detail.getByRole('heading', { name: '依赖变化确认', exact: true }).waitFor();
    const changed = group('复用的依赖').getByRole('listitem').filter({ hasText: orderCount.name });
    await changed.getByText('定义已变化', { exact: true }).waitFor();
    assert.equal(await decision('确认批准').isDisabled(), true);
    assert.equal(store.get('change', shipmentsProposal).status, 'pending');
    assert.equal(store.get('field', shipmentId.id), undefined);
    assert.equal(store.get('metric', shipmentCount.id), undefined);
    await capture('changed-dependency');
    const currentDefinition = group('审阅决定').getByText('查看当前指标定义', { exact: true });
    await currentDefinition.click();
    const definition = group('审阅决定').getByRole('region', { name: '当前指标定义', exact: true });
    await definition.getByText(/复核后更新订单总数定义/u).waitFor();
    if (evidence) {
      await definition.scrollIntoViewIfNeeded();
      await capture('current-dependency-definition');
    }
    await currentDefinition.click();
    if (evidence) {
      await decision('确认批准').scrollIntoViewIfNeeded();
      await capture('changed-dependency-confirmation');
    }
    await decision('返回预览').click();
    await group('拟新增指标').getByText(shipmentCount.name, { exact: true }).waitFor();
    await decision('批准建档').click();
    await dependency.check();
    await decision('确认批准').click();
    const applied = await verifyPublication(shipmentsProposal, shipments, shipmentId, [shipmentCount]);
    const previousMetric = applied.import_dependencies.find((entry) => entry.id === orderCount.id);
    const approvedMetric = applied.apply.import_dependencies.find((entry) => entry.id === orderCount.id);
    assert.notEqual(previousMetric.hash, approvedMetric.hash);
    assert.deepEqual(store.get('metric', orderCount.id), updatedCount);
    await capture('settled');
    await decision('打开来源会话').click();
    await collapse.waitFor();
    assert.equal(await readSession(), session);
    await page.getByText('shipments-import', { exact: true }).filter({ visible: true }).first().waitFor();

    const manifestsProposal = await submit('manifests-import', manifests);
    const interrupted = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      import { basename, dirname } from 'node:path';
      import { KnowledgeStore } from 'dsh-semantic-core';
      const [root, id] = process.argv.slice(1);
      const link = fs.linkSync;
      fs.linkSync = (from, to) => {
        if (basename(dirname(to)) === 'assets') process.exit(42);
        return link(from, to);
      };
      syncBuiltinESMExports();
      new KnowledgeStore(root).reviewAssetImport(id, 'approve', { by: 'original-owner' });
    `, root, manifestsProposal], { encoding: 'utf8' });
    assert.equal(interrupted.status, 42, interrupted.stderr);
    await rmdir(join(root, '.write-lock'));
    const original = store.get('change', manifestsProposal);
    assert.equal(original.status, 'applying');
    assert.equal(store.get('asset', manifests.id), undefined);
    const fieldPath = join(root, 'fields', manifestId.id + '.yaml');
    const publishedField = Buffer.concat([Buffer.from('# Published before interruption\n'), await readFile(fieldPath)]);
    await writeFile(fieldPath, publishedField);
    await openProposal(manifests, '查看结算');
    await detail.getByText('待恢复', { exact: true }).waitFor();
    const members = group('成员结算');
    await members.getByRole('listitem').filter({ hasText: manifestId.name }).getByText('已发布 · 待结算', { exact: true }).waitFor();
    await members.getByRole('listitem').filter({ hasText: manifestCount.name }).getByText('已发布 · 待结算', { exact: true }).waitFor();
    await members.getByRole('listitem').filter({ hasText: manifests.id }).getByText('待发布', { exact: true }).waitFor();
    await capture('recovery');
    await decision('继续结算').click();
    const recovered = await verifyPublication(manifestsProposal, manifests, manifestId, [manifestCount]);
    assert.deepEqual(recovered.review, original.review);
    assert.deepEqual(recovered.apply, original.apply);
    assert.deepEqual(await readFile(fieldPath), publishedField);

    const ordersProposal = await submit('orders-create', orders);
    await openProposal(orders);
    await decision('批准创建').click();
    await decision('确认批准').click();
    const single = await verifyPublication(ordersProposal, orders);
    assert.equal(single.import_fields, undefined);

    await workbench.getByRole('button', { name: '资产', exact: true }).click();
    await page.getByRole('table', { name: '资产列表' }).getByRole('button', { name: shipments.id, exact: true }).click();
    const history = page.getByRole('region', { name: '资产历史', exact: true });
    const shipmentEntry = history.locator('details').filter({ hasText: shipmentsProposal });
    await shipmentEntry.locator('summary').click();
    await shipmentEntry.getByRole('button', { name: '查看资产依赖包', exact: true }).click();
    await detail.getByText(shipmentsProposal, { exact: true }).first().waitFor();

    await page.setViewportSize({ width: 390, height: 850 });
    await decision('返回变更列表').press('Enter');
    await changes.getByRole('button', { name: `查看 ${shipments.id}`, exact: true }).press('Enter');
    await group('成员结算').getByText(shipmentCount.name, { exact: true }).waitFor();
    await detail.getByText(shipmentsProposal, { exact: true }).first().waitFor();
    await capture('narrow-settled');
    assert.deepEqual(model.errors, []);
    const validation = validateCatalog(root);
    assert.equal(validation.ok, true, JSON.stringify(validation));
  });
