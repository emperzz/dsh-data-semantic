import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { KnowledgeStore } from 'dsh-semantic-core';
import { hostFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';
import { atomic, brand, branded, city, condition, derived, group, id, ratio, resultAsset, seedMetrics, urban } from './support/metric-discovery.mjs';
import { seedDocument } from './support/seed-document.mjs';

test('locked DSH matches metric drafts, rechecks binding, preserves conflicts and navigates saved relationships', { timeout: 150_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const catalogRoot = join(home, 'catalog');
  const store = new KnowledgeStore(catalogRoot);
  const ranking = { ...atomic, id: id(17), name: '城市排名', calculation: {
    type: 'window', expression: { function_id: 'row_number', operands: [] },
    window: { partition_by: [brand.id], order_by: { field_id: city.id, direction: 'DESC' } },
  } };
  seedMetrics(catalogRoot, [atomic, branded, urban, ratio, ranking]);
  seedDocument(catalogRoot, 'asset', resultAsset);
  const model = await proposalModel(t, { 'match-scope': { draft: { parent_metric_ids: [atomic.id], where: branded.where } } }, 'match_metric');
  const host = start(0, { SEMANTIC_CATALOG_ROOT: catalogRoot, DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'metric-test-key' });
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage({ colorScheme: 'light', locale: 'en-US', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(12_000);
  const evidence = process.env.SEMANTIC_METRIC_EVIDENCE_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });
  async function capture(label, focus) {
    if (!evidence) return;
    await focus?.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: join(evidence, `dsh-${label}.png`), animations: 'disabled' });
  }

  await page.goto((await host.ready).href);
  await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: 'New session', exact: true }).last().click();
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
  await composer.fill('match-scope');
  await composer.press('Enter');
  await page.getByText('Synthetic model turn finished.', { exact: true }).waitFor();
  const receipt = model.results.find(({ tool_use_id }) => tool_use_id === 'semantic-match-scope');
  assert.match(JSON.stringify(receipt.content), new RegExp(branded.id, 'u'));
  assert.match(JSON.stringify(receipt.content), /同口径指标/u);
  assert.deepEqual(model.errors, []);
  assert.ok(model.turns.every(({ declared }) => declared));
  await page.locator('.sw-native-sidebar').getByRole('button', { name: '语义工作台', exact: true }).click();
  const collapse = page.getByRole('button', { name: '收起会话', exact: true });
  await collapse.or(page.getByRole('button', { name: '展开会话', exact: true })).waitFor();
  if (await collapse.isVisible()) await collapse.click();
  await page.getByRole('navigation', { name: '语义工作台导航' }).getByRole('button', { name: '指标', exact: true }).click();
  const list = page.getByRole('table', { name: '指标列表' });
  const detail = page.getByRole('region', { name: '指标详情', exact: true });
  const editor = page.getByRole('region', { name: '指标编辑', exact: true });
  const match = editor.getByRole('region', { name: '指标口径匹配' });
  const name = editor.getByLabel('指标名', { exact: true });
  const terms = editor.getByLabel('筛选值', { exact: true });
  const literal = terms.first();
  const empty = match.getByText('未找到同口径指标或可证明的上级。', { exact: true });
  const valid = editor.getByText('结构和目录校验通过。', { exact: true });

  await page.getByRole('button', { name: '新建指标', exact: true }).click();
  await editor.getByLabel('指标类型', { exact: true }).selectOption('derived');
  await match.getByText('当前草稿口径无法解析。请检查来源和本层条件。').waitFor();
  await editor.getByRole('button', { name: '添加父指标', exact: true }).click();
  await editor.getByLabel('父指标', { exact: true }).fill(atomic.id);
  await editor.getByRole('button', { name: '设置筛选条件', exact: true }).click();
  await editor.getByLabel('筛选字段', { exact: true }).fill(brand.id);
  await literal.fill('星河');
  const identical = editor.getByRole('region', { name: '同口径指标', exact: true });
  await identical.getByText(branded.id, { exact: true }).waitFor();
  assert.equal(await name.inputValue(), '');
  await capture('equivalent', identical);
  await identical.getByRole('button', { name: branded.name }).click();
  await detail.getByRole('heading', { name: branded.name, exact: true }).waitFor();
  await page.getByRole('button', { name: '返回指标草稿' }).click();
  assert.equal(await literal.inputValue(), '星河');

  await literal.fill('银河');
  await empty.waitFor();
  await capture('empty', match);
  const oldReady = Promise.withResolvers();
  const releaseOld = Promise.withResolvers();
  const oldFinished = Promise.withResolvers();
  await page.route('**/api/semantic-workbench.metric-match', async (route) => {
    if (route.request().postDataJSON().draft.where?.conditions?.[0]?.value?.literal !== '星河') return route.continue();
    const response = await route.fetch();
    oldReady.resolve();
    await releaseOld.promise;
    await route.fulfill({ response }).catch(() => {});
    oldFinished.resolve();
  });
  await literal.fill('星河');
  await oldReady.promise;
  await literal.fill('更新后的品牌');
  await empty.waitFor();
  releaseOld.resolve();
  await oldFinished.promise;
  await page.unroute('**/api/semantic-workbench.metric-match');
  assert.equal(await identical.count(), 0);
  await capture('stale', match);

  await name.fill('星河城市成交量');
  await literal.fill('星河');
  await editor.getByRole('button', { name: '添加条件', exact: true }).click();
  await editor.getByLabel('筛选字段', { exact: true }).nth(1).fill(city.id);
  await terms.nth(1).fill('北京');
  const choose = match.getByRole('button', { name: `选择上级 ${branded.name}` });
  await choose.click();
  const confirmation = match.getByRole('region', { name: '确认上级口径' });
  await confirmation.getByText(/本层保留/u).waitFor();
  await capture('parent-confirmation', confirmation);

  const changed = { ...branded, where: group(condition(brand, '银河')) };
  store.editKnowledgeObject({ kind: 'metric', id: id(30), documentId: branded.id, before: branded, after: changed, by: 'owner' });
  await confirmation.getByRole('button', { name: '确认绑定' }).click();
  await match.getByRole('alert').getByText(/来源口径已更新/u).waitFor();
  assert.equal(await literal.inputValue(), '星河');
  assert.equal(await editor.getByLabel('父指标', { exact: true }).count(), 1);
  store.editKnowledgeObject({ kind: 'metric', id: id(31), documentId: branded.id, before: changed, after: branded, by: 'owner' });
  await editor.getByRole('button', { name: '重新校验', exact: true }).click();
  await choose.click();
  await confirmation.getByRole('button', { name: '确认绑定' }).click();
  const inherited = editor.getByRole('region', { name: '继承条件' });
  await inherited.getByText(/brand = '星河'/u).waitFor();
  await valid.waitFor();
  assert.equal(await terms.count(), 1);
  assert.equal(await literal.inputValue(), '北京');
  assert.deepEqual(await editor.getByLabel('父指标', { exact: true }).evaluateAll((inputs) => inputs.map(({ value }) => value)),
    [atomic.id, branded.id]);
  await capture('parent-bound', inherited);

  const conflict = derived(20, '抢先发布的口径', [atomic], group(condition(brand, '星河'), condition(city, '北京')));
  store.editKnowledgeObject({ kind: 'metric', id: id(32), documentId: conflict.id, after: conflict, by: 'owner' });
  await editor.getByRole('button', { name: '保存指标', exact: true }).click();
  const existing = editor.getByRole('button', { name: /^打开同口径指标/u });
  await existing.waitFor();
  assert.equal(await name.inputValue(), '星河城市成交量');
  assert.equal(await literal.inputValue(), '北京');
  await capture('save-conflict', existing);
  await existing.click();
  await detail.getByRole('heading', { name: conflict.name, exact: true }).waitFor();
  await page.getByRole('button', { name: '返回指标草稿' }).click();
  await literal.fill('杭州');
  await valid.waitFor();
  await editor.getByRole('button', { name: '保存指标', exact: true }).click();
  await detail.getByText('指标已保存。', { exact: true }).waitFor();
  const saved = store.list('metric').find(({ name }) => name === '星河城市成交量');
  assert.deepEqual(saved.parent_metric_ids, [atomic.id, branded.id]);
  assert.deepEqual(saved.where, group(condition(city, '杭州')));
  assert.equal(store.listDocumentHistory('metric', saved.id)[0].status, 'applied');
  await capture('saved', detail.getByRole('region', { name: '指标历史' }));

  await detail.getByRole('button', { name: '编辑指标', exact: true }).click();
  await editor.getByRole('button', { name: '移除父指标 2', exact: true }).click();
  await editor.getByLabel('父指标', { exact: true }).fill(ranking.id);
  await editor.getByRole('region', { name: '有效口径', exact: true })
    .getByText('ROW_NUMBER() OVER (PARTITION BY brand ORDER BY city DESC)', { exact: true }).first().waitFor();
  await editor.getByRole('button', { name: '取消编辑', exact: true }).click();

  await list.getByRole('button', { name: ratio.name, exact: true }).click();
  const tree = detail.getByRole('region', { name: '依赖结构' });
  await tree.getByRole('button', { name: `展开 ${branded.name} 的依赖` }).click();
  assert.deepEqual(await tree.getByRole('button', { name: atomic.name, exact: true }).count(), 2);
  assert.deepEqual(await tree.locator('code').allTextContents(), ['/formula/left/metric_id', '/parent_metric_ids/0', '/formula/right/metric_id']);
  await capture('structure', tree);
  await detail.getByRole('button', { name: `${resultAsset.id} · brand_share` }).click();
  await page.getByRole('region', { name: '资产详情', exact: true }).getByText(resultAsset.id, { exact: true }).first().waitFor();

  await page.getByRole('navigation', { name: '语义工作台导航' }).getByRole('button', { name: '指标', exact: true }).click();
  await list.getByRole('button', { name: branded.name, exact: true }).click();
  await detail.getByRole('region', { name: '口径推断' }).getByRole('button', { name: conflict.name }).waitFor();
  await detail.getByRole('region', { name: '被其他指标引用' }).getByRole('button', { name: saved.name }).waitFor();
  const blockers = store.previewMaintenance({ kind: 'metric', documentId: branded.id });
  assert.ok(blockers.blockers.some(({ id, path }) => id === ratio.id && path === '/formula/left/metric_id'));
  const path = join(catalogRoot, 'metrics', `${branded.id}.yaml`);
  await writeFile(path, JSON.stringify({ ...branded, where: group(condition(brand, '银河')) }));
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await detail.getByRole('region', { name: '口径推断' }).getByRole('button', { name: conflict.name }).waitFor({ state: 'hidden' });
  await detail.getByRole('region', { name: '被其他指标引用' }).getByRole('button', { name: saved.name }).waitFor();
  await capture('direct-use', detail.getByRole('region', { name: '被其他指标引用' }));

  await list.getByRole('button', { name: ratio.name, exact: true }).click();
  await writeFile(path, JSON.stringify({ ...branded, parent_metric_ids: [id(99)] }));
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await tree.getByRole('button', { name: `展开 ${branded.name} 的依赖` }).click();
  await tree.getByText(/不存在或无法读取/u).waitFor();
  await tree.getByRole('button', { name: atomic.name, exact: true }).waitFor();
  await capture('broken-edge', tree);

  const looping = derived(21, '环中的下游', [branded], urban.where);
  await writeFile(join(catalogRoot, 'metrics', `${looping.id}.yaml`), JSON.stringify(looping));
  await writeFile(path, JSON.stringify({ ...branded, parent_metric_ids: [looping.id] }));
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await tree.getByRole('button', { name: `展开 ${branded.name} 的依赖` }).click();
  await tree.getByRole('button', { name: `展开 ${looping.name} 的依赖` }).click();
  await tree.getByText(/^依赖循环 ·/u).waitFor();
  await tree.getByRole('button', { name: atomic.name, exact: true }).waitFor();
  await capture('cycle', tree);
});
