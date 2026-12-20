import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { KnowledgeStore } from 'dsh-semantic-core';
import { hostFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';
import { seedDocument } from './support/seed-document.mjs';
import { isAssetCreation } from '../packages/semantic-core/src/changes/asset-creation.ts';

test('Semantic uses the native session, scoped instructions and lazy Office tools', { timeout: 210_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const root = join(home, 'catalog');
  const id = '01K00000000000000000000001';
  const store = new KnowledgeStore(root);
  seedDocument(root, 'field', { id, name: 'order_key', semantic_type: 'identifier' });
  const requests = [];
  const model = await proposalModel(t, {
    lookup: { kind: 'field', id }, review: { name: 'semantic-semantic-review' }, load: { name: 'office-xlsx' },
    propose: {
      asset: { id: 'analytics.orders', database: 'analytics', table_name: 'orders',
        kind: 'table', source_system: 'mysql', columns: [{ name: 'id', data_type: 'bigint', field_id: id }] },
      rationale: '核对订单表', evidence: [{ source: 'ddl', detail: 'CREATE TABLE orders', locator: 'orders.sql' }],
    },
  }, (key) => ({ lookup: 'get_knowledge', review: 'skill', load: 'skill', propose: 'submit_asset_creation' })[key], undefined, (body) => {
    if (body.tools?.length) requests.push(body);
  });
  // Seed the Standard comparison before the first native skill discovery.
  const workspace = join(home, 'deepseek-harness', 'default-workspace');
  const skill = join(workspace, '.agents', 'skills', 'unrelated');
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, 'SKILL.md'), '---\nname: unrelated\ndescription: UNRELATED_DEVELOPER_SKILL\n---\nSecret body');
  for (const file of ['AGENTS.md', 'CLAUDE.md']) await writeFile(join(workspace, file), 'LOCAL_DEVELOPER_INSTRUCTION_' + file);
  const host = start(0, { SEMANTIC_CATALOG_ROOT: root, DEEPSEEK_BASE_URL: model.baseURL,
    DEEPSEEK_API_KEY: 'semantic-browser-test-key' });
  const url = await host.ready;
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(14_000);
  await page.goto(url.href);
  await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue', exact: true }).click();
  const button = (name) => page.getByRole('button', { name, exact: true }).last();
  const session = () => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
  await page.getByRole('dialog', { name: 'Preview Notice' }).waitFor({ state: 'hidden' });
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  await button('新建 Semantic').press('Enter');
  await button('Semantic').waitFor();
  const semantic = await session();
  assert.ok(semantic);
  await composer.fill('/asset-maintenance');
  await page.getByRole('option', { name: /asset-maintenance/u }).waitFor();
  await composer.fill('/semantic-semantic-review');
  await page.getByRole('option', { name: /semantic-semantic-review/u }).waitFor();
  await composer.fill('/goal');
  await page.getByRole('option', { name: /goal/iu }).waitFor();
  async function send(text, index) {
    await composer.fill(text);
    await composer.press('Enter');
    await page.getByText('Synthetic model turn finished.', { exact: true }).nth(index).waitFor();
    await button('Stop generating').waitFor({ state: 'hidden' });
  }
  await send('lookup', 0);
  const first = requests[0];
  const context = JSON.stringify([first.system, first.messages]);
  assert.ok(context.includes('查找材料限当前工作区'));
  assert.match(context, /当前语义实例。SQLite 未配置.*字段=1/u);
  const identity = JSON.stringify(first.system);
  for (const term of ['你是 Semantic', 'exact', '待结算', '文本键数', '普通问答和只读任务不写入',
    'create_goal', '简单单项维护不主动建目标', '自动续轮不继承', '全库', '按需加载',
    '从启用目录加载「语义知识复核」', '范围外不预检、不提交', '提交前用真实结构和必要查询核实', '复用同范围仍有效的证据',
    '值匹配不能证明实体同一或加工血缘', '无库可依据适用的文档、业务规则或用户确认']) {
    assert.ok(identity.includes(term), term);
  }
  for (const term of ['asset-maintenance', 'office-xlsx', 'semantic-semantic-build', 'semantic-semantic-review']) assert.ok(context.includes(term), term);
  assert.doesNotMatch(context, /在预检前判断是否值得改|从来源到行粒度|先确定交付范围|什么证据能推翻这条结论/u);
  const developer = ['LOCAL_DEVELOPER_INSTRUCTION_AGENTS.md', 'LOCAL_DEVELOPER_INSTRUCTION_CLAUDE.md',
    'UNRELATED_DEVELOPER_SKILL', 'implementation checkout', 'pnpm run dev:web', 'coding agent'];
  for (const term of developer) assert.ok(!context.includes(term), term);
  const names = (request) => request.tools.map(({ name }) => name).sort();
  assert.deepEqual(names(first), [
    'ask_user_question', 'create_goal', 'get_goal', 'get_knowledge', 'get_knowledge_change', 'get_knowledge_schema', 'get_sqlite_schema',
    'glob', 'grep', 'list_knowledge_history', 'list_pending_changes', 'list_sqlite_databases', 'match_metric', 'query_sqlite', 'read',
    'read_image', 'resolve_knowledge_fields', 'search_knowledge', 'skill', 'submit_asset_creation',
    'submit_asset_import', 'submit_asset_update', 'submit_domain_proposal', 'submit_field_proposal',
    'submit_metric_proposal', 'submit_proposal_batch', 'update_goal', 'validate_knowledge_candidate', 'withdraw_asset_update',
    'working_directory',
  ]);
  assert.match(JSON.stringify(model.results.at(-1)?.content), /order_key/u);
  await button('收起会话').click();
  await page.locator('.sw-native-sidebar').getByRole('button', { name: '语义工作台', exact: true }).click();
  await button('展开会话').click();
  assert.equal(await session(), semantic);
  await send('review', 1);
  assert.match(JSON.stringify(model.results.at(-1)?.content), /什么证据能推翻这条结论/u);
  assert.deepEqual(names(requests.at(-1)), names(first));
  await send('load', 2);
  assert.deepEqual(names(requests.at(-2)), names(first));
  assert.deepEqual(names(requests.at(-1)), [...names(first), 'office_convert', 'office_recalculate', 'office_render'].sort());
  await page.reload();
  await composer.waitFor();
  assert.equal(await session(), semantic);
  assert.deepEqual(store.listWorkbenchChanges().filter(isAssetCreation), []);
  await send('propose', 3);
  const [pending] = store.listWorkbenchChanges().filter(isAssetCreation);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.dsh_session_id, semantic);
  assert.ok(JSON.stringify(requests.at(-1).system).includes('你是 Semantic'));
  await button('New session').click();
  await page.waitForFunction((old) => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId !== old, semantic);
  await button('Standard mode').waitFor();
  const standard = await session();
  await composer.fill('standard');
  await button('Standard mode').click();
  await page.getByRole('menuitem', { name: /^Semantic/u }).click();
  await button('Semantic').click();
  await page.getByRole('menuitem', { name: /^Standard/u }).click();
  await button('Standard mode').waitFor();
  assert.equal(await session(), standard);
  assert.equal(await composer.innerText(), 'standard');
  await send('standard', 0);
  const last = requests.at(-1);
  const standardContext = JSON.stringify([last.system, last.messages]);
  assert.ok(!standardContext.includes('你是 Semantic'));
  assert.ok(!standardContext.includes('查找材料限当前工作区'));
  assert.ok(!standardContext.includes('当前语义实例'));
  for (const term of [...developer, 'asset-maintenance']) assert.ok(standardContext.includes(term), term);
  for (const name of ['write', 'edit', 'get_knowledge', 'skill', 'get_goal', 'create_goal', 'update_goal']) {
    assert.ok(names(last).includes(name), name);
  }
  await composer.fill('未发送的 Standard 草稿');
  await page.locator('#sw-conversation input[type=file]').setInputFiles({ name: 'draft.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2wAAAAASUVORK5CYII=', 'base64') });
  const attachment = page.getByRole('group', { name: 'Pending attachments' });
  await attachment.waitFor();
  await page.setViewportSize({ width: 390, height: 850 });
  await button('收起会话').click();
  await button('新建 Semantic').press('Enter');
  await button('Semantic').waitFor();
  assert.notEqual(await session(), standard);
  assert.equal(await page.locator('.sw-top').evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  assert.equal(await composer.innerText().then((text) => text.trim()), '');
  await attachment.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1440, height: 900 });
  const group = page.locator('.sw-native-sidebar [data-row-key^="workspace:"]').first();
  if (await group.getAttribute('aria-expanded') === 'false') await group.click();
  await page.locator('.sw-native-sidebar [data-row-key="session:' + standard + '"]').click();
  await attachment.waitFor();
  assert.equal(await composer.innerText(), '未发送的 Standard 草稿');
  await button('收起会话').click();
  await page.getByRole('navigation', { name: '语义工作台导航' }).getByRole('button', { name: '变更' }).click();
  await page.getByRole('row').filter({ hasText: 'analytics.orders' }).getByRole('button').click();
  await button('打开来源会话').click();
  await page.getByText('Synthetic model turn finished.', { exact: true }).nth(3).waitFor();
  assert.equal(await session(), semantic);
  // With no bound main view the native picker stages a choice for the next blank.
  for (const entry of ['展开会话', '新建 Semantic']) {
    await page.locator('.sw-native-sidebar [data-row-key="session:' + (await session()) + '"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Archive session', exact: true }).click();
    await page.waitForFunction(() => !JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
    await button('Standard mode').click();
    await page.getByRole('menuitem', { name: /^Semantic/u }).click();
    await button('Semantic').click();
    await page.getByRole('menuitem', { name: /^Standard/u }).click();
    await button('收起会话').click();
    await button(entry).click();
    await composer.waitFor();
    await button('Standard mode').waitFor();
    assert.notEqual(await session(), standard);
    await send('staged choice ' + entry, 0);
    assert.ok(JSON.stringify(requests.at(-1).system).includes('coding agent'));
  }
  assert.deepEqual(model.errors, []);
});
