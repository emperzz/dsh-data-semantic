import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { KnowledgeStore } from 'dsh-semantic-core';
import { openWorkbenchPage } from './support/workbench.mjs';
import { hostFixture } from './support/dev-host.mjs';
import { grossThousands, netAmount } from './support/metric-discovery.mjs';
import { proposalModel } from './support/proposal-model.mjs';
import { seedDocument } from './support/seed-document.mjs';

function capturePage(page) {
  const directory = process.env.SEMANTIC_KNOWLEDGE_EVIDENCE_DIR;
  return async (name) => {
    if (!directory) return;
    await mkdir(directory, { recursive: true });
    await page.screenshot({ path: join(directory, `dsh-${name}.png`), animations: 'disabled' });
  };
}

test('DSH preflights, edits and displays nested row constants without adding field references', { timeout: 120_000 }, async t => {
  const { home, start } = await hostFixture(t);
  const root = join(home, 'catalog');
  const store = new KnowledgeStore(root);
  seedDocument(root, 'field', netAmount);
  const metric = grossThousands('+1.130');
  const model = await proposalModel(t, { 'check-row': {
    kind: 'metric', operation: 'create', metric, include_candidate: true,
  } }, 'validate_knowledge_candidate');
  const host = start(0, { SEMANTIC_CATALOG_ROOT: root, DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'fixture' });
  const page = await openWorkbenchPage(t, await host.ready, { timeout: 12_000 });
  const capture = capturePage(page);
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  await button(page, 'New session').last().click();
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
  await composer.fill('check-row');
  await composer.press('Enter');
  await page.getByText('Synthetic model turn finished.', { exact: true }).waitFor();
  const receipt = model.results.find(item => item.tool_use_id === 'semantic-check-row');
  assert.match(JSON.stringify(receipt.content), /预检通过.*\+1\.130/u);
  await button(page.locator('.sw-native-sidebar'), '语义工作台').click();
  await button(page, '收起会话').or(button(page, '展开会话')).waitFor();
  if (await button(page, '收起会话').isVisible()) await button(page, '收起会话').click();
  await button(page.getByRole('navigation', { name: '语义工作台导航' }), '指标').click();
  await button(page, '新建指标').click();
  const editor = page.getByRole('region', { name: '指标编辑', exact: true });
  const input = name => editor.getByLabel(name, { exact: true });
  const add = button(editor, '添加参数');
  const select = input('参数类型');
  const constants = input('数值常量');
  await input('指标名').fill(metric.name);
  for (const type of ['aggregate', 'window']) {
    await input('计算类型').selectOption(type);
    await input('计算函数').selectOption('sum');
    await add.click();
    await input('逻辑字段').waitFor();
    assert.equal(await select.count(), 0);
  }
  await input('计算类型').selectOption('row');
  await input('计算函数').selectOption('divide');
  await add.click();
  await add.click();
  await select.last().selectOption('number');
  await constants.fill('1000');
  await select.first().selectOption('expression');
  await input('计算函数').last().selectOption('multiply');
  await add.last().click();
  await input('逻辑字段').fill(netAmount.id);
  await add.last().click();
  await select.nth(2).selectOption('number');
  const locateConstant = button(editor, '定位 /calculation/expression/operands/0/operands/1/value').first();
  await locateConstant.waitFor();
  await constants.first().fill('1e309');
  await button(editor, '保存指标').click();
  await locateConstant.click();
  await constants.first().and(page.locator(':focus')).waitFor();
  assert.deepEqual(store.list('change'), []);
  const detail = page.getByRole('region', { name: '指标详情', exact: true });
  for (const factor of ['+1.130', '1.15']) {
    await constants.first().fill(factor);
    const preview = '((net_amount * ' + factor + ') / 1000)';
    await editor.getByText(preview, { exact: true }).waitFor();
    await editor.getByText('结构和目录校验通过。', { exact: true }).waitFor();
    if (factor === '+1.130') await capture('row-constant-editor');
    await button(editor, '保存指标').click();
    await detail.getByText('行级计算 · ' + preview, { exact: true }).waitFor();
    await page.getByRole('table', { name: '指标列表' }).getByText(preview, { exact: true }).waitFor();
    assert.deepEqual(await detail.getByRole('region', { name: '引用字段' }).locator('code').allTextContents(), [netAmount.id]);
    const saved = store.list('metric');
    assert.deepEqual(saved, [{ ...grossThousands(factor), id: saved[0].id }]);
    if (factor === '+1.130') {
      await capture('row-constant-catalog');
      await button(detail, '编辑指标').click();
      assert.equal(await constants.first().inputValue(), factor);
      assert.equal(await constants.last().inputValue(), '1000');
    }
  }
});

test('DSH object navigation connects specialized forms, diagnostic locations and edit history', { timeout: 150_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const catalogRoot = join(home, 'catalog');
  const store = new KnowledgeStore(catalogRoot);
  const field = {
    id: '01K00000000000000000000001', name: 'order_state', semantic_type: 'enum',
    aliases: ['status_code'], enum_values: [{ value: 'P', label: 'Pending' }],
  };
  const related = { id: '01K00000000000000000000004', title: '支付术语',
    summary: '支付和收款的定义', status: 'active', body: '支付成功后确认收款。' };
  const card = {
    id: '01K00000000000000000000002', title: '结算流程',
    summary: '订单支付后的结算约定', status: 'active', domain: 'commerce', tags: ['billing'], body: '## 范围\n\n订单支付后结算。',
    related_cards: [related.id],
  };
  const metric = {
    id: '01K00000000000000000000003', name: '订单总数', type: 'atomic',
    calculation: { type: 'aggregate', expression: { function_id: 'count_rows', operands: [] } },
  };
  seedDocument(catalogRoot, 'field', field);
  seedDocument(catalogRoot, 'domain', related);
  seedDocument(catalogRoot, 'domain', card);
  const orderId = { id: '01K00000000000000000000006', name: 'order_id', semantic_type: 'identifier' };
  const bundle = store.submitAssetImport({
    asset: { id: 'commerce.order_totals', kind: 'table', database: 'commerce',
      table_name: 'order_totals', source_system: 'mysql', columns: [
        { name: 'id', data_type: 'bigint', field_id: orderId.id }, { name: 'total', data_type: 'bigint', metric_id: metric.id },
      ] },
    fields: [orderId], metrics: [metric], rationale: '登记订单汇总', dshSessionId: 'package-session',
  });
  store.reviewAssetImport(bundle.id, 'approve', { by: 'owner' });
  seedDocument(catalogRoot, 'asset', {
    id: 'commerce.orders', kind: 'table', database: 'commerce',
    table_name: 'orders', source_system: 'mysql', columns: [{ name: ' state ', data_type: 'varchar', field_id: field.id }],
  });
  const model = await proposalModel(t, { 'review-order-state': {
    operation: 'update', field_id: field.id, before: { description: field.description ?? null }, proposal: { description: '补充订单支付和结算状态。' },
    rationale: '核对字段含义', evidence: [{ source: 'ddl', locator: 'orders.sql#L1' }],
  } }, 'submit_field_proposal');
  const host = start(0, { SEMANTIC_CATALOG_ROOT: catalogRoot, DEEPSEEK_BASE_URL: model.baseURL,
    DEEPSEEK_API_KEY: 'semantic-object-browser-test-key' });
  const page = await openWorkbenchPage(t, await host.ready, { timeout: 7000, timezoneId: 'Asia/Shanghai' });
  const capture = capturePage(page);
  await page.getByRole('button', { name: 'New session', exact: true }).last().click();
  const native = page.locator('.sw-native-sidebar');
  await native.getByRole('button', { name: '语义工作台', exact: true }).click();
  const collapse = page.getByRole('button', { name: '收起会话', exact: true });
  await collapse.or(page.getByRole('button', { name: '展开会话', exact: true })).waitFor();
  if (await collapse.isVisible()) await collapse.click();
  const navigation = page.getByRole('navigation', { name: '语义工作台导航' });
  const open = (name) => navigation.getByRole('button', { name, exact: true }).click();
  const evidenceName = { 字段: 'field', 领域卡: 'domain', 指标: 'metric' };
  async function edit(kind, name, takeScreenshot = true) {
    const list = page.getByRole('table', { name: `${kind}列表` });
    await list.getByRole('button', { name, exact: true }).click();
    const inspector = page.getByRole('region', { name: `${kind}详情`, exact: true });
    await inspector.getByRole('heading', { name }).waitFor();
    if (takeScreenshot) await capture(`${evidenceName[kind]}-catalog`);
    await inspector.getByRole('button', { name: `编辑${kind}`, exact: true }).click();
    return page.getByRole('region', { name: `${kind}编辑`, exact: true });
  }
  async function save(editor, kind) {
    await editor.getByText('结构和目录校验通过。', { exact: true }).waitFor();
    const section = { 字段: '语义', 领域卡: '正文', 指标: '计算口径' }[kind];
    await editor.getByRole('navigation', { name: '编辑分组' }).getByRole('button', { name: section, exact: true }).click();
    await capture(`${evidenceName[kind]}-editor`);
    if (kind === '领域卡') {
      await editor.getByRole('region', { name: '正文预览' }).getByRole('heading', { name: '范围', exact: true }).waitFor();
      await editor.getByRole('navigation', { name: '编辑分组' }).getByRole('button', { name: '关联', exact: true }).click();
      await editor.getByRole('region', { name: '本卡声明', exact: true }).getByText('支付术语', { exact: true }).waitFor();
      await capture('domain-editor-related');
    }
    await editor.getByRole('button', { name: `保存${kind}`, exact: true }).click();
    const inspector = page.getByRole('region', { name: `${kind}详情`, exact: true });
    await inspector.getByText(`${kind}已保存。`, { exact: true }).waitFor();
    await inspector.getByRole('button', { name: '查看变更', exact: true }).first().click();
    const review = page.getByRole('region', { name: '提案详情' });
    await review.getByText('已保存', { exact: true }).waitFor();
    await review.getByText('完整前后像', { exact: true }).click();
    await review.getByRole('region', { name: '编辑前', exact: true }).waitFor();
    if (kind === '指标') await review.getByRole('region', { name: '编辑前', exact: true }).scrollIntoViewIfNeeded();
    await capture(`${evidenceName[kind]}-change`);
  }

  await open('字段');
  await page.getByRole('searchbox', { name: '搜索字段' }).fill('status_code');
  const fieldEditor = await edit('字段', field.name);
  await fieldEditor.getByLabel('标签', { exact: true }).fill('Awaiting payment');
  await save(fieldEditor, '字段');
  assert.deepEqual(store.get('field', field.id), { ...field, enum_values: [{ value: 'P', label: 'Awaiting payment' }] });
  await open('字段');
  await page.getByRole('region', { name: '字段详情' }).getByRole('button', { name: 'commerce.orders · state' }).waitFor();
  assert.equal(await page.getByRole('table', { name: '资产物理列' }).locator('code').innerText(), ' state ');

  await open('领域知识');
  const domainEditor = await edit('领域卡', card.title);
  await domainEditor.getByLabel('正文（Markdown）').fill(`${card.body}\n\n由账务团队维护。`);
  await save(domainEditor, '领域卡');
  assert.equal(store.get('domain', card.id).body, `${card.body}\n\n由账务团队维护。`);

  await open('指标');
  const metricEditor = await edit('指标', metric.name);
  await metricEditor.getByLabel('描述', { exact: true }).fill('所有订单行');
  await save(metricEditor, '指标');
  assert.deepEqual(store.get('metric', metric.id), { ...metric, description: '所有订单行' });

  await open('指标');
  await page.getByRole('button', { name: '新建指标', exact: true }).click();
  const newMetric = page.getByRole('region', { name: '指标编辑', exact: true });
  await newMetric.getByLabel('指标名', { exact: true }).fill('缺失依赖');
  await newMetric.getByLabel('指标类型', { exact: true }).selectOption('derived');
  await newMetric.getByRole('button', { name: '添加父指标', exact: true }).click();
  await newMetric.getByLabel('父指标', { exact: true }).fill('01K00000000000000000000099');
  await newMetric.getByRole('button', { name: '设置筛选条件', exact: true }).click();
  await newMetric.getByLabel('筛选字段', { exact: true }).fill(field.id);
  const emptyText = newMetric.getByRole('checkbox', { name: '空字符串', exact: true });
  assert.equal(await emptyText.count(), 1);
  await newMetric.getByText('未填写', { exact: true }).waitFor();
  await emptyText.check();
  await newMetric.getByText('未填写', { exact: true }).waitFor({ state: 'detached' });
  await emptyText.uncheck();
  await newMetric.getByLabel('筛选值', { exact: true }).fill('P');
  await newMetric.getByRole('button', { name: /^定位 \/parent_metric_ids/u }).first().click();
  await page.locator('input[data-field-path="/parent_metric_ids/0"]:focus').waitFor();
  assert.equal(store.list('metric').length, 1);
  await newMetric.getByLabel('指标名', { exact: true }).fill('成交单量');
  await newMetric.getByLabel('父指标', { exact: true }).fill(metric.id);
  const operator = newMetric.getByLabel('运算符', { exact: true });
  await operator.selectOption('IN');
  const values = newMetric.getByLabel('筛选值', { exact: true });
  assert.equal(await values.first().inputValue(), 'P');
  await newMetric.getByRole('button', { name: '添加筛选值', exact: true }).click();
  await values.nth(1).fill("O'Brien, Inc.");
  await newMetric.getByRole('button', { name: '添加筛选值', exact: true }).click();
  await newMetric.getByText('未填写', { exact: true }).waitFor();
  await newMetric.getByRole('button', { name: /定位 .*literals\/2/u }).first().waitFor();
  await emptyText.last().check();
  const preview = /IN \('P', 'O''Brien, Inc\.', ''\)/u;
  await newMetric.getByText(preview).first().waitFor();
  await newMetric.getByText('结构和目录校验通过。', { exact: true }).waitFor();
  await newMetric.getByRole('navigation', { name: '编辑分组' }).getByRole('button', { name: '计算口径', exact: true }).click();
  await capture('derived-editor');
  await newMetric.getByRole('button', { name: '保存指标', exact: true }).click();
  await page.getByRole('table', { name: '指标列表' }).getByRole('button', { name: '成交单量', exact: true }).waitFor();
  await capture('derived-catalog');
  const derived = store.list('metric').find(({ name }) => name === '成交单量');
  assert.deepEqual(derived?.parent_metric_ids, [metric.id]);
  assert.deepEqual(derived?.where?.conditions, [
    { field_id: field.id, operator: 'IN', value: { type: 'text', literals: ['P', "O'Brien, Inc.", ''] } },
  ]);
  const reopened = await edit('指标', derived.name, false);
  assert.deepEqual(await reopened.getByLabel('筛选值', { exact: true }).evaluateAll((inputs) => inputs.map((input) => input.value)),
    ['P', "O'Brien, Inc.", '']);
  assert.equal(await reopened.getByRole('checkbox', { name: '空字符串', exact: true }).last().isChecked(), true);
  await reopened.getByLabel('字面量类型', { exact: true }).selectOption('number');
  await reopened.getByRole('button', { name: /定位 .*literals\/2/u }).first().waitFor();
  await reopened.getByLabel('字面量类型', { exact: true }).selectOption('text');
  await reopened.getByLabel('运算符', { exact: true }).selectOption('=');
  await reopened.getByText('未填写', { exact: true }).waitFor();
  await reopened.getByLabel('筛选值', { exact: true }).fill('P');
  await reopened.getByLabel('筛选值', { exact: true }).clear();
  await reopened.getByRole('button', { name: /定位 .*value\/literal$/u }).first().waitFor();
  await reopened.getByRole('button', { name: '取消编辑', exact: true }).click();

  await open('字段');
  await page.getByRole('button', { name: '新建字段', exact: true }).click();
  const newField = page.getByRole('region', { name: '字段编辑', exact: true });
  await newField.getByLabel('字段名', { exact: true }).fill('payment_id');
  await newField.getByText('结构和目录校验通过。', { exact: true }).waitFor();
  await newField.getByRole('button', { name: '保存字段', exact: true }).click();
  await page.getByRole('region', { name: '字段详情', exact: true }).getByRole('heading', { name: 'payment_id', exact: true }).waitFor();
  assert.equal(store.list('field').find(({ name }) => name === 'payment_id')?.semantic_type, 'identifier');

  await open('领域知识');
  await page.getByRole('button', { name: '新建领域卡', exact: true }).click();
  const newCard = page.getByRole('region', { name: '领域卡编辑', exact: true });
  await newCard.getByLabel('标题', { exact: true }).fill('退款流程');
  await newCard.getByLabel('摘要', { exact: true }).fill('订单退款约定');
  await newCard.getByLabel('正文（Markdown）').fill('## 退款\n\n退款审核通过后入账。');
  await newCard.getByText('结构和目录校验通过。', { exact: true }).waitFor();
  await newCard.getByRole('button', { name: '保存领域卡', exact: true }).click();
  await page.getByRole('region', { name: '领域卡详情', exact: true }).getByRole('heading', { name: '退款流程', exact: true }).waitFor();
  assert.equal(store.list('domain').find(({ title }) => title === '退款流程')?.status, 'active');

  await open('字段');
  await page.getByRole('button', { name: '发起字段提案', exact: true }).click();
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
  await composer.fill('review-order-state');
  await composer.press('Enter');
  await page.getByText('Synthetic model turn finished.', { exact: true }).waitFor();
  await collapse.click();
  await open('变更');
  const changes = page.getByRole('region', { name: '变更', exact: true });
  await changes.getByRole('button', { name: '返回变更列表', exact: true }).click();
  await changes.getByLabel('文档类型').selectOption('field');
  await changes.getByRole('button', { name: `审核 ${field.id}`, exact: true }).click();
  const review = page.getByRole('region', { name: '提案详情' });
  await review.getByText('orders.sql#L1', { exact: true }).waitFor();
  await review.getByRole('region', { name: '当前字段引用范围', exact: true }).getByRole('button', { name: 'commerce.orders · state' }).waitFor();
  await review.getByRole('button', { name: '描述', exact: true }).click();
  await review.getByRole('complementary', { name: '审阅检查' }).getByText('补充订单支付和结算状态。', { exact: true }).waitFor();
  await capture('field-proposal');
  await review.getByRole('button', { name: '批准更新', exact: true }).click();
  await review.getByRole('button', { name: '确认批准', exact: true }).click();
  await review.getByText('已批准', { exact: true }).waitFor();
  assert.equal(store.get('field', field.id).description, '补充订单支付和结算状态。');

  const nestedFilter = {
    conjunction: 'OR', conditions: [...derived.where.conditions, {
      conjunction: 'AND', conditions: [
        { field_id: field.id, operator: 'IS NOT NULL' },
        { field_id: field.id, operator: '<>', value: { type: 'text', literal: 'P' } },
      ],
    }],
  };
  const nested = { id: '01K00000000000000000000005', name: '分组状态订单',
    type: 'derived', parent_metric_ids: [metric.id], where: nestedFilter };
  seedDocument(catalogRoot, 'metric', nested);
  await open('指标');
  const nestedEditor = await edit('指标', nested.name, false);
  await nestedEditor.getByLabel('组合条件', { exact: true }).nth(1).selectOption('OR');
  await nestedEditor.getByText('结构和目录校验通过。', { exact: true }).waitFor();
  await nestedEditor.getByRole('button', { name: '保存指标', exact: true }).click();
  await page.getByRole('region', { name: '指标详情', exact: true }).getByText('指标已保存。', { exact: true }).waitFor();
  assert.deepEqual(store.get('metric', nested.id), { ...nested, where: { ...nestedFilter,
    conditions: [nestedFilter.conditions[0], { ...nestedFilter.conditions[1], conjunction: 'OR' }] } });

  await page.getByRole('table', { name: '指标列表' }).getByRole('button', { name: metric.name, exact: true }).click();
  await page.getByRole('region', { name: '指标历史', exact: true }).getByRole('button', { name: '查看资产依赖包', exact: true }).click();
  const members = review.getByRole('region', { name: '拟新增指标', exact: true });
  await members.getByText(metric.name, { exact: true }).click();
  await members.getByText(/count_rows/u).waitFor();
  assert.equal(await review.getByRole('button', { name: /批准|继续/u }).count(), 0);
  await capture('metric-asset-package');

  await page.setViewportSize({ width: 390, height: 850 });
  await open('字段');
  // A narrow viewport replaces the catalog list with the open inspector, so the list is reached again first.
  await page.getByRole('region', { name: '字段详情', exact: true })
    .getByRole('button', { name: '返回字段列表', exact: true }).click();
  const fieldChoice = page.getByRole('table', { name: '字段列表' }).getByRole('button', { name: field.name, exact: true });
  await fieldChoice.focus();
  await page.keyboard.press('Enter');
  const fieldInspector = page.getByRole('region', { name: '字段详情', exact: true });
  await fieldInspector.getByRole('button', { name: '返回字段列表', exact: true }).and(page.locator(':focus')).waitFor();
  await capture('field-narrow-detail');
  await page.keyboard.press('Enter');
  await fieldChoice.and(page.locator(':focus')).waitFor();
});
