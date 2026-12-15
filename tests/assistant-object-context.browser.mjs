import assert from 'node:assert/strict';
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { KnowledgeStore } from 'dsh-semantic-core';
import { hostFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';
import { seedDocument } from './support/seed-document.mjs';

const objects = {
  asset: { schema_version: '4.1', id: 'analytics.orders', database: 'analytics', table_name: 'orders',
    kind: 'table', source_system: 'mysql', columns: [{ name: 'order_key', data_type: 'bigint', field_id: '01K00000000000000000000001' }] },
  field: { schema_version: '4.1', id: '01K00000000000000000000001', name: 'order_key', semantic_type: 'identifier' },
  domain: { schema_version: '1.0', id: '01K00000000000000000000002', title: '结算约定',
    summary: '订单支付后结算', status: 'active', body: '只计算已支付订单。' },
  metric: { schema_version: '3.0', id: '01K00000000000000000000003', name: '订单总数', type: 'atomic',
    calculation: { type: 'aggregate', expression: { function_id: 'count_rows', operands: [] } } },
};
const reference = (kind) => `知识对象 ${kind}: ${objects[kind].id}`;
const navLabels = { asset: '资产', field: '字段', domain: '领域知识', metric: '指标' };
const labels = { ...navLabels, domain: '领域卡' };
const ask = (scope) => scope.getByRole('button', { name: '询问助手', exact: true });
const readSession = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);

async function setup(t) {
  const { home, start } = await hostFixture(t);
  const root = join(home, 'catalog');
  const store = new KnowledgeStore(root);
  for (const kind of ['field', 'asset', 'domain', 'metric']) seedDocument(root, kind, objects[kind]);
  const model = await proposalModel(t, Object.fromEntries(Object.entries(objects).map(([kind, { id }]) =>
    [reference(kind), { kind, id }])), 'get_knowledge', (text, key) => text?.trimEnd().endsWith(key));
  const host = start(0, { SEMANTIC_CATALOG_ROOT: root, DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'semantic-browser-test-key' });
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage({ colorScheme: 'light', locale: 'en-US', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10_000);
  const evidence = process.env.SEMANTIC_OBJECT_CONTEXT_EVIDENCE_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });
  const capture = async (name) => {
    if (evidence) await page.screenshot({ path: join(evidence, `dsh-${name}.png`), animations: 'disabled' });
  };
  await page.goto((await host.ready).href);
  const notice = page.getByRole('dialog', { name: 'Preview Notice' });
  await notice.getByRole('button', { name: 'Continue', exact: true }).click();
  await notice.waitFor({ state: 'hidden' });
  const nav = page.getByRole('navigation', { name: '语义工作台导航' });
  const collapse = page.getByRole('button', { name: '收起会话', exact: true });
  async function detail(kind) {
    await nav.getByRole('button', { name: navLabels[kind], exact: true }).click();
    const object = objects[kind];
    const row = page.getByRole('table', { name: `${labels[kind]}列表` });
    await row.getByRole('button', { name: object.title ?? object.name ?? object.id, exact: true }).click();
    const inspector = page.getByRole('region', { name: `${labels[kind]}详情`, exact: true });
    await inspector.getByText(object.id, { exact: true }).first().waitFor();
    return inspector;
  }
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
  return { home, root, store, model, page, nav, collapse, detail, composer, capture };
}

test('published objects append editable references and can be read in the same native session', { timeout: 120_000 }, async (t) => {
  const { home, store, model, page, nav, collapse, detail, composer, capture } = await setup(t);
  await page.getByRole('button', { name: 'New session', exact: true }).last().click();
  await composer.fill('请解释口径');
  const session = await readSession(page);
  assert.ok(session);
  await writeFile(join(home, 'deepseek-harness', 'default-workspace', 'reference-note.txt'), 'Synthetic reference');
  await composer.press('End');
  await page.keyboard.type(' @reference-note');
  await page.getByRole('option', { name: /reference-note\.txt/u }).click();
  const fileReference = composer.getByText('reference-note.txt', { exact: true });
  await fileReference.waitFor();
  await page.locator('#sw-conversation input[type=file]').setInputFiles({ name: 'existing.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2wAAAAASUVORK5CYII=', 'base64') });
  const attachment = page.getByRole('group', { name: 'Pending attachments' });
  await attachment.waitFor();
  await collapse.click();
  let turn = 0;
  for (const kind of Object.keys(objects)) {
    const inspector = await detail(kind);
    await ask(inspector).waitFor();
    if (kind === 'asset') await capture('asset-detail');
    await ask(inspector).press('Enter');
    await composer.locator('..').locator('[data-composer-input]:focus').waitFor();
    assert.equal(await readSession(page), session);
    assert.ok((await composer.innerText()).trimEnd().endsWith(reference(kind)));
    if (kind === 'asset') {
      assert.match(await composer.innerText(), /请解释口径/u);
      await fileReference.waitFor();
      await attachment.waitFor();
      await attachment.getByRole('button', { name: 'Remove image existing.png', exact: true }).click();
    }
    assert.equal(model.turns.length, turn);
    await composer.press('Enter');
    await page.getByText('Synthetic model turn finished.', { exact: true }).nth(turn++).waitFor();
    const block = model.results.at(-1);
    assert.ok(block && block.is_error !== true);
    assert.match(JSON.stringify(block.content), new RegExp(objects[kind].id.replace('.', '\\.'), 'u'));
    await collapse.click();
    await ask(inspector).waitFor();
    await inspector.getByRole('button', { name: `编辑${labels[kind]}`, exact: true }).click();
    const editor = page.getByRole('region', { name: `${labels[kind]}编辑`, exact: true });
    if (kind === 'domain') {
      const body = editor.getByLabel('正文（Markdown）');
      await body.fill('尚未发布的内部笔记');
      await editor.getByText(/助手.*已发布版本/u).waitFor();
      await capture('dirty-editor');
      await page.setViewportSize({ width: 390, height: 850 });
      await ask(editor).press('Enter');
      await composer.locator('..').locator('[data-composer-input]:focus').waitFor();
      assert.doesNotMatch(await composer.innerText(), /内部笔记/u);
      await capture('narrow-composer');
      await collapse.press('Enter');
      await ask(editor).and(page.locator(':focus')).waitFor();
      assert.equal(await body.inputValue(), '尚未发布的内部笔记');
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole('button', { name: '展开会话', exact: true }).click();
      await composer.fill('');
      await collapse.click();
    } else {
      await ask(editor).click();
      await composer.locator('..').locator('[data-composer-input]:focus').waitFor();
      assert.equal(await composer.innerText(), reference(kind));
      await composer.fill('');
      await collapse.click();
    }
    await editor.getByRole('button', { name: '取消编辑', exact: true }).click();
    await nav.getByRole('button', { name: navLabels[kind], exact: true }).waitFor();
  }
  assert.deepEqual(model.errors, []);
  assert.deepEqual(store.listWorkbenchChanges(), []);
});

test('stale objects and changes to the draft or active page leave the native draft intact', { timeout: 90_000 }, async (t) => {
  const { root, store, model, page, nav, collapse, detail, composer, capture } = await setup(t);
  await page.getByRole('button', { name: 'New session', exact: true }).last().click();
  await composer.fill('已有草稿');
  const inspector = await detail('asset');
  const lookup = (url) => url.pathname.endsWith('semantic-workbench.asset-edits') &&
    url.searchParams.get('id') === objects.asset.id && url.searchParams.get('exists') === '1';
  async function whileChecking(action, status) {
    let release;
    let started;
    const gate = new Promise((resolve) => { release = resolve; });
    const request = new Promise((resolve) => { started = resolve; });
    await page.route(lookup, async (route) => {
      started();
      await gate;
      await route.continue();
    }, { times: 1 });
    await ask(inspector).click();
    await request;
    try { await action(); } finally { release(); }
    await page.getByText(status).waitFor();
  }
  await whileChecking(() => composer.fill('等待期间修改草稿'), /目标已变化/u);
  assert.equal(await composer.innerText(), '等待期间修改草稿');
  await whileChecking(async () => {
    await nav.getByRole('button', { name: '变更', exact: true }).click();
    await nav.getByRole('button', { name: '资产', exact: true }).click();
  }, /目标已变化/u);
  assert.equal(await composer.innerText(), '等待期间修改草稿');
  await collapse.click();
  await nav.getByRole('button', { name: '字段', exact: true }).click();
  await page.getByRole('button', { name: '新建字段', exact: true }).click();
  const editor = page.getByRole('region', { name: '字段编辑', exact: true });
  await editor.getByLabel('字段名', { exact: true }).fill('未保存字段');
  assert.equal(await ask(editor).count(), 0);
  await editor.getByRole('button', { name: '取消编辑', exact: true }).click();
  await nav.getByRole('button', { name: '资产', exact: true }).click();
  const [assetFile] = await readdir(join(root, 'assets'));
  await unlink(join(root, 'assets', assetFile));
  await ask(inspector).click();
  await inspector.getByText(/对象已不存在/u).waitFor();
  await capture('missing-object');
  assert.equal(await composer.innerText(), '等待期间修改草稿');

  const card = await detail('domain');
  await card.getByRole('button', { name: '编辑领域卡', exact: true }).click();
  const cardEditor = page.getByRole('region', { name: '领域卡编辑', exact: true });
  const body = cardEditor.getByLabel('正文（Markdown）');
  await body.fill('仍需保留的草稿');
  await unlink(join(root, 'domain', `${objects.domain.id}.yaml`));
  await ask(cardEditor).click();
  await cardEditor.getByRole('button', { name: '放弃草稿并重新读取', exact: true }).waitFor();
  assert.equal(await body.inputValue(), '仍需保留的草稿');
  assert.deepEqual(model.turns, []);
  assert.deepEqual(store.listWorkbenchChanges(), []);
});

test('the object action creates and focuses a native main session after the last one is archived', { timeout: 90_000 }, async (t) => {
  const { store, model, page, collapse, detail, composer, capture } = await setup(t);
  await page.getByRole('button', { name: 'New session', exact: true }).last().click();
  await composer.fill('先归档这次会话');
  await composer.press('Enter');
  await page.getByText('Synthetic model turn finished.', { exact: true }).waitFor();
  // The reply can appear before DSH finishes the turn and allows direct archival.
  await page.getByRole('button', { name: 'Stop generating', exact: true }).first().waitFor({ state: 'hidden' });
  const archived = await readSession(page);
  const workspace = page.locator('.sw-native-sidebar [data-row-key^="workspace:"]').first();
  if (await workspace.getAttribute('aria-expanded') === 'false') await workspace.click();
  const row = page.locator(`.sw-native-sidebar [data-row-key="session:${archived}"]`);
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Archive session', exact: true }).click();
  await page.waitForFunction(() => !JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  await collapse.click();
  const inspector = await detail('asset');
  await ask(inspector).press('Enter');
  await composer.locator('..').locator('[data-composer-input]:focus').waitFor();
  const created = await readSession(page);
  assert.ok(created && created !== archived);
  assert.equal(await composer.innerText(), reference('asset'));
  await page.locator('#sw-conversation').getByRole('button', { name: 'Semantic', exact: true }).waitFor();
  await capture('new-session');
  assert.deepEqual(model.turns, []);
  assert.deepEqual(store.listWorkbenchChanges(), []);
});
