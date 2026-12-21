import assert from 'node:assert/strict';
import { readFile, readdir, rename, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { generateUlid, KnowledgeStore, validateCatalog } from 'dsh-semantic-core';
import { parse, stringify } from 'yaml';
import { IDENTITY_KEYS } from '../packages/semantic-core/src/changes/keys.ts';
import { hostFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';
import { seedDocument } from './support/seed-document.mjs';
import { isAssetCreation } from '../packages/semantic-core/src/changes/asset-creation.ts';
import { isAssetUpdateProposal, isAssetEdit } from '../packages/semantic-core/src/changes/asset-update.ts';
import { isMetricProposal } from '../packages/semantic-core/src/changes/metric-proposal.ts';

const changeAction = (view, target, status) => {
  const rows = view.getByRole('row').filter({ hasText: target });
  return (status ? rows.filter({ hasText: status }) : rows).getByRole('button');
};
const backToChanges = (view) => view.getByRole('button', { name: '返回变更列表', exact: true }).click();

async function pickBinding(column, label, search, name) {
  await column.getByLabel(label, { exact: true }).click();
  await column.getByRole('searchbox', { name: '按名称或 ID 搜索' }).fill(search);
  await column.getByRole('list', { name: '可选引用' }).getByRole('button', { name }).click();
}
async function currentSession(page) {
  const saved = await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  return `session:${await saved.jsonValue()}`;
}

test('creates a manual asset from the empty Web catalog and opens its audit', { timeout: 90_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const catalogRoot = join(home, 'isolated-catalog');
  const store = new KnowledgeStore(catalogRoot);
  const field = { id: '01K00000000000000000000001', name: 'return_id', semantic_type: 'identifier' };
  seedDocument(catalogRoot, 'field', field);
  const host = start(0, { SEMANTIC_CATALOG_ROOT: catalogRoot });
  const url = await host.ready;
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  try {
    const page = await browser.newPage({ locale: 'en-US', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10_000);
    const capture = async (name) => {
      const directory = process.env.SEMANTIC_ASSET_CREATION_EVIDENCE_DIR;
      if (directory) await page.screenshot({ path: join(directory, `dsh-${name}.png`), animations: 'disabled' });
    };
    await page.goto(url.href, { waitUntil: 'commit' });
    await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('dialog', { name: 'Get started', exact: true }).getByRole('button', { name: 'Add API Key' }).click();
    await page.getByRole('button', { name: 'Configure later' }).click();
    const directory = page.getByRole('region', { name: '资产目录' });
    const create = directory.getByRole('button', { name: '新建资产', exact: true });
    await directory.getByText('目录尚无资产。', { exact: true }).waitFor();
    await capture('empty-catalog');
    await create.click();
    const editor = directory.getByRole('region', { name: '资产新建' });
    const save = editor.getByRole('button', { name: '保存资产', exact: true });
    await editor.getByRole('heading', { name: '新建资产' }).waitFor();
    await save.click();
    await editor.getByRole('button', { name: '定位 /table_name' }).click();
    const tableName = editor.getByLabel('表名', { exact: true });
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-field-path') === '/table_name');
    await tableName.fill(' returns ');
    await editor.getByLabel('数据库', { exact: true }).fill('analytics');
    await editor.getByLabel('源系统', { exact: true }).fill('mysql');
    await editor.getByLabel('展示名', { exact: true }).fill('退款明细');
    assert.equal(await editor.getByLabel('资产 ID', { exact: true }).inputValue(), 'analytics.returns');
    await editor.getByRole('navigation', { name: '编辑分组' }).getByRole('button', { name: '结构', exact: true }).click();
    const column = editor.getByRole('group', { name: '列 1', exact: true });
    await column.getByLabel('表内字段名', { exact: true }).fill('id');
    await column.getByLabel('数据类型', { exact: true }).fill('bigint');
    await pickBinding(column, '逻辑字段 ID', field.name, new RegExp(field.name, 'u'));
    await editor.getByText('结构和目录校验通过。').waitFor();
    await capture('create-form');
    await editor.getByRole('button', { name: 'YAML 预览', exact: true }).click();
    const preview = parse(await editor.getByLabel('资产草稿 YAML').innerText());
    assert.equal(preview.id, 'analytics.returns');
    assert.equal(preview.table_name, 'returns');
    await capture('yaml-preview');
    store.createAsset({ id: generateUlid(Date.now()), by: 'second-owner',
      after: { ...preview, id: 'analytics.reserved', table_name: 'reserved' } });
    await tableName.fill('reserved');
    const conflict = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith('/api/semantic-workbench.asset-edits') && response.request().method() === 'POST');
    await save.click();
    assert.equal((await conflict).status(), 409);
    await editor.getByRole('alert').getByText(/analytics\.reserved/).waitFor();
    assert.equal(await tableName.inputValue(), 'reserved');
    assert.equal(await column.getByLabel('表内字段名', { exact: true }).inputValue(), 'id');
    await tableName.fill('returns');
    const reads = [];
    page.on('request', (request) => {
      const { pathname, searchParams } = new URL(request.url());
      if (request.method() === 'GET' && searchParams.has('id') && /semantic-workbench\.(assets|asset-edits|changes)$/u.test(pathname)) {
        reads.push(pathname.split('.').at(-1));
      }
    });
    await save.press('Enter');
    await directory.getByRole('table', { name: '资产列表' }).getByRole('button', { name: 'analytics.returns', exact: true }).waitFor();
    const detail = directory.getByRole('region', { name: '资产详情' });
    await detail.getByRole('heading', { name: '退款明细' }).waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === '退款明细');
    const audit = detail.getByRole('region', { name: '资产历史' }).getByText('人工创建', { exact: false });
    assert.deepEqual(reads, ['asset-edits']);
    await page.route((url) => url.pathname.endsWith('semantic-workbench.changes') && url.searchParams.has('id'),
      (route) => route.fulfill({ status: 503 }), { times: 1 });
    await audit.click();
    await detail.getByRole('button', { name: '重试读取快照' }).click();
    await detail.getByText('完整保存快照', { exact: true }).click();
    assert.deepEqual(reads, ['asset-edits', 'changes', 'changes']);
    await detail.getByRole('region', { name: '保存结果' }).getByText(/analytics\.returns/u).waitFor();
    await detail.getByRole('button', { name: '查看变更', exact: true }).click();
    const changes = page.getByRole('region', { name: '变更' });
    await changes.getByRole('region', { name: '保存记录' }).getByText(/人工创建 · 已保存/u).waitFor();
    await capture('creation-audit');
    await backToChanges(changes);
    await changes.getByRole('row').filter({ hasText: 'analytics.returns' }).getByText('人工创建', { exact: true }).waitFor();
    const [record] = new KnowledgeStore(catalogRoot).listDocumentHistory('asset', preview.id).filter(isAssetEdit);
    assert.equal(record.operation, 'create');
    assert.equal(record.proposer, 'dsh-owner');
    assert.deepEqual(record.apply.after, preview);
    assert.deepEqual(store.get('asset', preview.id), preview);
    assert.equal(validateCatalog(catalogRoot).ok, true);
  } finally {
    await browser.close();
  }
});

test('full-page DSH reviews a refreshed asset proposal after an audited form edit', { timeout: 150_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const catalogRoot = join(home, 'isolated-catalog');
  const store = new KnowledgeStore(catalogRoot);
  const field = { id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
  const asset = {
    id: 'analytics.orders', kind: 'table', database: 'analytics',
    table_name: 'orders', source_system: 'mysql', columns: [
      { name: 'id', data_type: 'bigint', field_id: field.id },
      { name: 'state', data_type: 'varchar', field_id: field.id },
      { name: 'obsolete', data_type: 'varchar', field_id: field.id },
    ],
    grain_columns: [['id']], partitioning: { keys: ['id'], type: 'range' },
    upstream: [{ locator: 'raw.orders', note: 'Legacy feed' }],
    known_issues: [{ description: 'Known synthetic issue', severity: 'low', since: '2026-12-02', reference: 'ticket-1' }],
  };
  seedDocument(catalogRoot, 'field', field);
  seedDocument(catalogRoot, 'asset', asset);
  const updated = { ...asset, display_name: 'Audited human title', columns: [
    { ...asset.columns[0], notes: 'Reviewed primary identifier' },
    ...asset.columns.slice(1),
    { name: 'order_id_copy', data_type: 'bigint', field_id: field.id, nullable: false },
  ], tags: ['audited'] };
  const proposal = { description: 'Verified asset description', columns: [
    asset.columns[1],
    { ...asset.columns[0], notes: 'Source primary identifier' },
    { name: 'source_id', data_type: 'bigint', field_id: field.id },
  ] };
  const model = await proposalModel(t, {
    'submit-first-update': { asset_id: asset.id, proposal, rationale: 'Original evidence', evidence: [{ source: 'ddl', locator: 'orders.sql#L1' }] },
    'submit-fresh-update': { asset_id: asset.id, proposal, rationale: 'Refreshed evidence', evidence: [{ source: 'ddl', locator: 'orders.sql#L1' }] },
  }, 'submit_asset_update');
  const environment = {
    SEMANTIC_CATALOG_ROOT: catalogRoot, DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'semantic-browser-test-key',
  };
  const host = start(0, environment);
  const url = await host.ready;
  const endpoint = new URL('api/semantic-workbench.asset-edits', url);
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(endpoint, { method: 'POST' })).status, 401);
  assert.equal((await fetch(new URL('api/semantic-workbench.assets', url))).status, 401);
  assert.equal((await fetch(new URL('api/semantic-workbench.changes', url))).status, 401);

  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  try {
    const evidenceDir = process.env.SEMANTIC_REVIEW_EVIDENCE_DIR;
    const page = await browser.newPage({ locale: 'en-US', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 } });
    const capture = async (name) => {
      if (evidenceDir) await page.screenshot({ path: join(evidenceDir, `dsh-${name}.png`), animations: 'disabled' });
    };
    page.setDefaultTimeout(12_000);
    await page.goto(url.href);
    await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'New session', exact: true }).last().click();
    const session = await currentSession(page);
    assert.match(session, /^session:.+/u);
    await page.getByRole('heading', { name: '语义工作台' }).waitFor();
    const installed = await page.evaluate(() => window.__DSH_BOOT__.entries.map(({ id }) => id));
    assert.ok(installed.includes('dsh-semantic-fullpage'));
    assert.ok(!installed.includes('@deepseek-ai/dsh-client-ui-layout'));
    const navigation = page.getByRole('navigation', { name: '语义工作台导航' });
    const tab = (name) => navigation.getByRole('button', { name, exact: true });
    const input = page.locator('[data-composer-input][contenteditable="true"]').first();
    const turnFinished = page.getByText('Synthetic model turn finished.', { exact: true });
    const collapse = page.getByRole('button', { name: '收起会话', exact: true });
    const reviews = page.getByRole('region', { name: '变更' });
    const native = page.locator('.sw-native-sidebar');
    const workbench = native.getByRole('button', { name: '语义工作台', exact: true });
    const plugins = native.getByRole('button', { name: 'Plugins', exact: true });
    const schedules = native.getByRole('button', { name: 'Automation tasks', exact: true });
    const detail = reviews.getByRole('region', { name: '提案详情' });
    const directory = page.getByRole('region', { name: '资产目录' });
    const inspector = directory.getByRole('region', { name: '资产详情' });
    const editor = directory.getByRole('region', { name: '资产编辑' });
    const history = inspector.getByRole('region', { name: '资产历史' });
    const assetChoice = directory.getByRole('table', { name: '资产列表' }).getByRole('button', { name: /analytics\.orders/u });
    const decisions = (name) => detail.getByRole('button', { name, exact: true });
    // The status badge is a tinted pill, so the tint tells the states apart.
    const reviewMarker = (status) => detail.getByText(status, { exact: true })
      .evaluate((element) => getComputedStyle(element).backgroundColor);

    await collapse.waitFor();
    await directory.getByRole('heading', { name: '资产目录' }).waitFor();
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.getByRole('button', { name: evidenceDir ? 'Light' : 'Dark', exact: true }).click();
    const darkTheme = page.locator('body[data-ds-dark-theme]');
    await darkTheme.waitFor({ state: evidenceDir ? 'detached' : 'attached' });
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    await input.fill('submit-first-update');
    await input.press('Enter');
    await turnFinished.nth(0).waitFor();
    const [original] = store.listWorkbenchChanges().filter(isAssetUpdateProposal);
    assert.ok(original, JSON.stringify({ turns: model.turns, results: model.results, errors: model.errors }));
    assert.equal(original.dsh_session_id, session.slice('session:'.length));
    assert.deepEqual(store.get('asset', asset.id), asset);
    await collapse.click();
    // The expanding catalog crosses the container breakpoint. The tab can
    // jump from the top row to the left rail between pointer down and up.
    await page.locator('.sw-content').evaluate(async content => {
      await Promise.all(content.getAnimations().map(animation => animation.finished));
    });
    await tab('变更').click();
    await changeAction(reviews, asset.id, '待审').click();
    await detail.getByText('Original evidence', { exact: true }).waitFor();
    const pendingMarker = await reviewMarker('待审');
    await detail.getByText('orders.sql#L1', { exact: true }).waitFor();
    const groups = detail.getByRole('navigation', { name: '差异分区' });
    await capture('pending');
    await groups.getByRole('button', { name: '结构 4', exact: true }).click();
    const removed = detail.getByRole('button', { name: '字段列表 · obsolete', exact: true });
    await removed.click();
    const inspection = detail.getByRole('complementary', { name: '审阅检查' });
    await inspection.locator('[data-review-path="/columns"]:focus').waitFor();
    await inspection.getByRole('status').filter({ hasText: '/columns/2' }).waitFor();
    await detail.getByText('orders.sql#L1', { exact: true }).waitFor();
    await capture('removed-column');
    assert.equal(await inspection.getByRole('textbox').count(), 0);
    await detail.getByRole('button', { name: '字段列表 · id · 本表说明', exact: true }).click();
    await inspection.locator('[data-review-path="/columns/1/notes"]:focus').waitFor();
    await inspection.getByText('Source primary identifier', { exact: true }).waitFor();
    await detail.getByRole('button', { name: '下一处', exact: true }).click();
    await inspection.locator('[data-review-path="/columns/2"]:focus').waitFor();
    await page.setViewportSize({ width: 390, height: 850 });
    await removed.focus();
    await page.keyboard.press('Enter');
    await inspection.locator('[data-review-path="/columns"]:focus').waitFor();
    const locationNavigation = inspection.getByRole('group', { name: '定位导航' });
    await locationNavigation.getByRole('button', { name: '下一处' }).click();
    await inspection.locator('[data-review-path="/columns"]:focus').waitFor();
    await locationNavigation.getByText('5 / 5').waitFor();
    await locationNavigation.getByRole('button', { name: '上一处' }).click();
    const { width, scrollWidth } = await detail.evaluate(({ clientWidth, scrollWidth }) => ({ width: clientWidth, scrollWidth }));
    assert.equal(scrollWidth, width);
    await capture('narrow-location');
    await page.setViewportSize({ width: 1440, height: 900 });
    await detail.getByText('审阅基线、提交补丁与完整候选', { exact: true }).click();
    const originalBase = await detail.getByRole('region', { name: '审阅基线' }).locator('pre').textContent();
    assert.deepEqual(JSON.parse(originalBase), asset);

    await tab('资产').click();
    await directory.getByLabel('搜索资产').fill('unknown');
    await directory.getByText('没有匹配的资产。').waitFor();
    await directory.getByLabel('搜索资产').fill('orders');
    await assetChoice.click();
    await inspector.getByRole('table', { name: '资产列' }).getByText('bigint').waitFor();
    await inspector.getByRole('button', { name: '编辑资产' }).click();
    const modelSource = JSON.parse(await readFile(new URL('../packages/semantic-core/schema/model.json', import.meta.url), 'utf8'));
    const sections = editor.locator('.sw-form-section');
    assert.deepEqual(await sections.evaluateAll((controls) => controls.map((control) => control.getAttribute('aria-label'))),
      modelSource.groups.map(({ label }) => label));
    for (const group of modelSource.groups) {
      await editor.getByRole('navigation', { name: '编辑分组' }).getByRole('button', { name: group.label, exact: true }).click();
      const section = editor.getByRole('group', { name: group.label, exact: true });
      await section.locator('..').getByText(group.description, { exact: true }).waitFor();
      const fields = group.fields.filter(({ path }) => !path.includes('.'));
      assert.deepEqual(
        await section.locator(':scope > [data-field-path], :scope > .sw-field > [data-field-path]').evaluateAll(
          (controls) => controls.map((control) => control.getAttribute('data-field-path')),
        ),
        fields.map(({ path }) => '/' + path),
      );
      for (const field of fields) {
        await section.getByText(field.description, { exact: true }).waitFor();
      }
    }
    const identity = editor.getByRole('group', { name: '身份', exact: true });
    const immutable = await identity.locator('input[readonly]').evaluateAll(
      (controls) => controls.map((control) => control.getAttribute('data-field-path').slice(1)),
    );
    assert.deepEqual(immutable, IDENTITY_KEYS.asset);
    await editor.getByRole('button', { name: '添加标签', exact: true }).click();
    await editor.getByRole('button', { name: '移除标签 1', exact: true }).click();
    assert.equal(await editor.getByRole('button', { name: '保存资产' }).isDisabled(), true);
    await identity.getByLabel('展示名', { exact: true }).fill(updated.display_name);
    await identity.getByRole('button', { name: '添加标签', exact: true }).click();
    await identity.getByLabel('标签', { exact: true }).fill(updated.tags[0]);
    await tab('变更').click();
    await reviews.waitFor();
    await tab('资产').click();
    const panelGroup = workbench.locator('xpath=ancestor::nav[1]');
    assert.equal(await panelGroup.getByRole('button', { name: 'Plugins', exact: true }).count(), 1);
    assert.equal(await panelGroup.getByRole('button', { name: 'Automation tasks', exact: true }).count(), 1);
    await plugins.click();
    assert.equal(await plugins.getAttribute('aria-current'), 'page');
    await schedules.click();
    assert.equal(await schedules.getAttribute('aria-current'), 'page');
    const sessionRow = native.locator(`[data-row-key="${session}"]`);
    if (!(await sessionRow.isVisible())) {
      await native.locator('[data-row-key^="workspace:"][aria-expanded="false"]').click();
    }
    await sessionRow.click();
    await page.getByRole('complementary', { name: 'DSH 会话' }).getByText('Synthetic model turn finished.').waitFor();
    assert.equal(await sessionRow.getAttribute('aria-selected'), 'true');
    await workbench.click();
    await collapse.click();
    assert.equal(await workbench.getAttribute('aria-current'), 'page');
    assert.equal(await currentSession(page), session);
    assert.equal(await identity.getByLabel('展示名', { exact: true }).inputValue(), updated.display_name);
    const firstColumn = editor.getByRole('group', { name: '列 1', exact: true });
    const columnMetadata = modelSource.groups.find(({ id }) => id === 'structure').fields;
    for (const field of columnMetadata.filter(({ path }) => path.startsWith('columns[].') && path !== 'columns[].metric_id')) {
      const control = firstColumn.getByLabel(field.label, { exact: true });
      assert.equal(await control.getAttribute('data-field-path'), field.path.replace('columns[].', '/columns/0/'));
      await firstColumn.getByText(field.description, { exact: true }).waitFor();
    }
    const partition = editor.locator('[data-field-path="/partitioning"]');
    assert.equal(await partition.getByLabel('分区键', { exact: true }).inputValue(), 'id');
    assert.equal(await partition.getByLabel('分区类型', { exact: true }).inputValue(), 'range');
    const lineage = editor.getByRole('group', { name: '血缘', exact: true });
    assert.equal(await lineage.getByLabel('未建档上游标识', { exact: true }).inputValue(), 'raw.orders');
    const quality = editor.getByRole('group', { name: '质量', exact: true });
    assert.equal(await quality.getByLabel('起始日期', { exact: true }).inputValue(), '2026-12-02');
    await firstColumn.getByLabel('本表说明', { exact: true }).fill(updated.columns[0].notes);
    const fieldPath = join(catalogRoot, 'fields', field.id + '.yaml');
    const originalField = await readFile(fieldPath);
    await writeFile(fieldPath, stringify({ ...field, id: '01K00000000000000000000002' }));
    await editor.getByRole('button', { name: '保存资产' }).click();
    await editor.getByRole('button', { name: '定位 /columns/0/field_id', exact: true }).click();
    await firstColumn.getByLabel('逻辑字段 ID', { exact: true }).and(page.locator(':focus')).waitFor();
    assert.deepEqual(store.listDocumentHistory('asset', asset.id).filter(isAssetEdit), []);
    assert.deepEqual(store.get('asset', asset.id), asset);
    await writeFile(fieldPath, originalField);
    await editor.getByRole('button', { name: '重新校验' }).click();
    await editor.getByText('结构和目录校验通过。', { exact: true }).waitFor();
    const addColumn = editor.getByRole('button', { name: '添加列', exact: true });
    await addColumn.click();
    await editor.getByRole('button', { name: '移除列 4', exact: true }).click();
    await addColumn.click();
    const fourthColumn = editor.getByRole('group', { name: '列 4', exact: true });
    await fourthColumn.getByLabel('表内字段名', { exact: true }).fill(updated.columns[3].name);
    await fourthColumn.getByLabel('数据类型').fill(updated.columns[3].data_type);
    await pickBinding(fourthColumn, '逻辑字段 ID', field.id, /order_id/u);
    await fourthColumn.getByLabel('可空', { exact: true }).selectOption('false');
    await editor.getByLabel('编辑说明（可选）').fill('确认展示名称');
    await editor.getByRole('button', { name: '保存资产' }).click();
    await inspector.getByText('资产已保存。', { exact: true }).waitFor();
    await history.getByText('人工编辑 · 已保存', { exact: true }).click();
    await history.getByText('确认展示名称', { exact: true }).waitFor();
    await history.getByRole('rowheader', { name: '字段列表 · id · 本表说明 新增', exact: true }).waitFor();
    await history.getByRole('rowheader', { name: '字段列表 · order_id_copy 新增', exact: true }).waitFor();
    assert.equal(await history.getByRole('rowheader', { name: '字段列表顺序 修改', exact: true }).count(), 0);
    const [manual] = store.listDocumentHistory('asset', asset.id).filter(isAssetEdit);
    assert.equal(manual.proposer, 'dsh-owner');
    assert.deepEqual(manual.apply.before, asset);
    assert.deepEqual(manual.apply.after, updated);
    // Reopen the durable state left by an interruption after the document was published.
    const manualPath = join(catalogRoot, 'changes', manual.id + '.yaml');
    await writeFile(manualPath, stringify({ ...manual, status: 'applying' }, { aliasDuplicateObjects: false }));
    await page.reload();
    await inspector.getByRole('heading', { name: updated.display_name }).waitFor();
    await darkTheme.waitFor({ state: evidenceDir ? 'detached' : 'attached' });
    await page.route((url) => url.pathname.endsWith('semantic-workbench.changes') && url.searchParams.get('id') === manual.id,
      (route) => route.fulfill({ status: 503 }), { times: 1 });
    await history.getByText('人工编辑 · 待结算', { exact: true }).click();
    assert.equal(await inspector.getByRole('button', { name: '编辑资产', exact: true }).isDisabled(), true);
    const retrySnapshot = history.getByRole('button', { name: '重试读取快照' });
    await retrySnapshot.waitFor();
    const resumeSave = history.getByRole('button', { name: '继续保存', exact: true });
    assert.equal(await resumeSave.count(), 0);
    await retrySnapshot.click();
    await resumeSave.waitFor();
    await history.getByRole('button', { name: '查看变更', exact: true }).click();
    await detail.getByRole('button', { name: '继续保存', exact: true }).click();
    await detail.getByText('已保存', { exact: true }).waitFor();
    assert.deepEqual(store.listDocumentHistory('asset', asset.id).filter(isAssetEdit), [manual]);

    await backToChanges(reviews);
    await changeAction(reviews, asset.id, '待审').click();
    await detail.getByText('Original evidence', { exact: true }).waitFor();
    await detail.getByText('预检未通过', { exact: true }).waitFor();
    assert.equal(await decisions('批准更新').isDisabled(), true);
    await decisions('拒绝提案').click();
    await detail.getByLabel('审阅意见（可选）').fill('尚未提交的审阅意见');
    await tab('资产').click();
    const detailRoute = (url) => url.pathname.endsWith('/api/semantic-workbench.asset-updates') && url.searchParams.has('id');
    await page.route(detailRoute, (route) => route.fulfill({ status: 503 }));
    await tab('变更').click();
    await detail.getByRole('alert').filter({ hasText: '无法读取提案详情' }).waitFor();
    assert.equal(await detail.getByLabel('审阅意见（可选）').inputValue(), '尚未提交的审阅意见');
    assert.equal(await decisions('确认拒绝').isDisabled(), true);
    await page.unroute(detailRoute);
    await detail.getByRole('button', { name: '刷新', exact: true }).click();
    await detail.getByRole('alert').filter({ hasText: '无法读取提案详情' }).waitFor({ state: 'hidden' });
    assert.deepEqual(store.getAssetUpdate(original.id), original);
    await decisions('取消').click();
    await detail.getByRole('alert', { name: '审阅诊断' }).filter({ hasText: '当前资产与提交基线不符' }).waitFor();
    await capture('conflict');
    await decisions('拒绝提案').click();
    await decisions('确认拒绝').click();
    const rejectedMarker = await reviewMarker('已拒绝');

    await page.getByRole('button', { name: 'New session', exact: true }).last().click();
    await page.waitForFunction((prior) => {
      const id = JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId;
      return id && id !== prior;
    }, session.slice('session:'.length));
    await turnFinished.first().waitFor({ state: 'hidden' });
    await detail.getByRole('button', { name: '打开来源会话', exact: true }).click();
    await collapse.waitFor();
    await turnFinished.nth(0).waitFor();
    assert.equal(await currentSession(page), session);
    await input.fill('submit-fresh-update');
    await input.press('Enter');
    await turnFinished.nth(1).waitFor();
    const fresh = store.listWorkbenchChanges().filter(isAssetUpdateProposal).find(({ rationale }) => rationale === 'Refreshed evidence');
    assert.ok(fresh, JSON.stringify({ turns: model.turns, results: model.results, errors: model.errors }));
    assert.equal(fresh.dsh_session_id, session.slice('session:'.length));
    await collapse.click();
    await backToChanges(reviews);
    await reviews.getByRole('button', { name: '刷新', exact: true }).click();
    await reviews.getByRole('row').filter({ hasText: 'Refreshed evidence' }).getByRole('button', { name: '审核 analytics.orders' }).click();
    await detail.getByText('Refreshed evidence', { exact: true }).waitFor();
    const diff = detail.getByRole('region', { name: '资产前后差异' });
    const descriptionLabel = diff.getByRole('rowheader', { name: '描述 新增', exact: true });
    const description = descriptionLabel.locator('..');
    const descriptionMetadata = modelSource.groups[1].fields.find(({ path }) => path === 'description');
    assert.equal(await descriptionLabel.getAttribute('title'), descriptionMetadata.description);
    assert.equal(await diff.getByRole('rowheader', { name: '语义', exact: true }).getAttribute('title'), modelSource.groups[1].description);
    await description.getByText('未设置', { exact: true }).waitFor();
    await description.getByText(proposal.description, { exact: true }).waitFor();
    await detail.getByText('审阅基线、提交补丁与完整候选', { exact: true }).click();
    const candidate = await detail.getByRole('region', { name: '原提案候选' }).locator('pre').textContent();
    assert.deepEqual(JSON.parse(candidate), { ...updated, ...proposal });
    await decisions('批准更新').click();
    await detail.getByLabel('审阅意见（可选）').fill('按人工编辑后的基线批准');
    await decisions('确认批准').click();
    const approvedMarker = await reviewMarker('已批准');

    assert.equal(await currentSession(page), session);
    assert.equal((await host.stop()).code, 130);
    const restarted = start(Number(url.port), environment);
    await page.goto((await restarted.ready).href);
    await detail.getByText('按人工编辑后的基线批准', { exact: true }).waitFor();
    await tab('资产').click();
    await history.getByText('人工编辑 · 已保存', { exact: true }).waitFor();
    await history.getByText('更新提案 · 已拒绝', { exact: true }).waitFor();
    await history.getByText('更新提案 · 已批准', { exact: true }).click();
    await history.getByText(/按人工编辑后的基线批准/u).waitFor();
    await history.getByRole('button', { name: '查看提案' }).click();
    await detail.getByText('按人工编辑后的基线批准', { exact: true }).waitFor();
    await capture('settled');
    await detail.getByText('完整快照与原提案', { exact: true }).click();
    const publishedSnapshot = await detail.getByRole('region', { name: '发布结果', exact: true }).locator('pre').textContent();
    assert.deepEqual(JSON.parse(publishedSnapshot), { ...updated, ...proposal });
    assert.equal(store.listWorkbenchChanges().filter(isAssetUpdateProposal).length, 2);
    const applied = store.listWorkbenchChanges().filter(isAssetUpdateProposal).find(({ status }) => status === 'applied');
    assert.deepEqual(applied.apply.before, updated);
    assert.deepEqual(applied.apply.after, { ...updated, ...proposal });
    const approvalsFile = join(catalogRoot, 'changes', applied.id + '.yaml');
    const [assetFile] = await readdir(join(catalogRoot, 'assets'));
    const assetPath = join(catalogRoot, 'assets', assetFile);
    const published = await readFile(assetPath);
    await writeFile(approvalsFile, stringify({ ...applied, status: 'applying' }, { aliasDuplicateObjects: false }));
    await tab('资产').click();
    await tab('变更').click();
    const applyingMarker = await reviewMarker('批准待结算');
    assert.equal(new Set([pendingMarker, rejectedMarker, approvedMarker, applyingMarker]).size, 4);
    await decisions('继续批准').click();
    await decisions('确认批准').click();
    await detail.getByText('已批准', { exact: true }).waitFor();
    assert.deepEqual(store.getAssetUpdate(applied.id), applied);
    assert.deepEqual(await readFile(assetPath), published);
    assert.equal((await readdir(join(catalogRoot, 'changes'))).filter((name) => name.endsWith('.yaml')).length, 3);
    assert.equal(store.listDocumentHistory('asset', asset.id).filter(isAssetEdit).length, 1);
    assert.equal(validateCatalog(catalogRoot).ok, true);
    assert.deepEqual(model.errors, []);
    assert.equal(model.results.filter(({ is_error }) => is_error !== true).length, 2);

    // Another writer wins after the form is opened. Reload must obtain a new baseline.
    await tab('资产').click();
    await inspector.getByRole('button', { name: '编辑资产' }).click();
    await editor.getByRole('navigation', { name: '编辑分组' }).getByRole('button', { name: '身份', exact: true }).click();
    await editor.getByLabel('展示名', { exact: true }).fill('Uncommitted title');
    const external = { ...applied.apply.after, display_name: 'Externally saved title' };
    store.editAsset({ id: generateUlid(Date.now()), assetId: asset.id, before: applied.apply.after, after: external, by: 'second-owner' });
    await editor.getByRole('button', { name: '保存资产' }).click();
    await editor.getByRole('alert').filter({ hasText: 'editing baseline' }).waitFor();
    assert.equal(await editor.getByRole('button', { name: '定位 /', exact: true }).count(), 0);
    const editDetail = (url) => url.pathname.endsWith('/api/semantic-workbench.asset-edits') && url.searchParams.has('id');
    await page.route(editDetail, (route) => route.fulfill({ status: 503 }));
    const reloadAsset = editor.getByRole('button', { name: '放弃草稿并读取最新版本' });
    await reloadAsset.click();
    await editor.getByRole('alert').filter({ hasText: '无法读取最新资产' }).waitFor();
    assert.equal(await editor.getByLabel('展示名', { exact: true }).inputValue(), 'Uncommitted title');
    await page.unroute(editDetail);
    await reloadAsset.click();
    await editor.locator('input[data-field-path="/display_name"][value="Externally saved title"]').waitFor({ state: 'attached' });
    await editor.getByRole('navigation', { name: '编辑分组' }).getByRole('button', { name: '身份', exact: true }).click();
    await editor.locator('input[data-field-path="/display_name"][value="Externally saved title"]').waitFor();
    assert.equal(await editor.getByRole('button', { name: '保存资产' }).isDisabled(), true);
    await editor.getByRole('button', { name: '取消编辑' }).click();
    await history.getByText('second-owner', { exact: true }).waitFor();
  } finally {
    await browser.close();
  }
});

test('DSH preflights and edits a targeted update, then reviews its replacement and withdrawal', { timeout: 120_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const root = join(home, 'review-catalog');
  const store = new KnowledgeStore(root);
  const field = { id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
  const column = { name: 'id', data_type: 'bigint', field_id: field.id };
  const asset = { id: 'analytics.orders', kind: 'table', database: 'analytics',
    table_name: 'orders', source_system: 'mysql', columns: [column] };
  seedDocument(root, 'field', field);
  seedDocument(root, 'asset', asset);
  const target = (before, after, rationale) => ({
    asset_id: asset.id, column_patch: [{ name: 'id', property: 'notes', before, after }], rationale,
    evidence: [{ source: 'ddl', locator: 'orders.sql#L1' }],
  });
  const model = await proposalModel(t, {
    'targeted-update': target(null, 'DDL notes', 'Targeted notes'),
    'conflicting-update': target('Reviewed notes', 'Second DDL notes', 'Conflicting notes'),
  }, 'submit_asset_update');
  const url = await start(0, {
    SEMANTIC_CATALOG_ROOT: root, DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'semantic-browser-test-key',
  }).ready;
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'en-US', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(12_000);
  const capture = async (name) => {
    if (process.env.SEMANTIC_EXTENDED_REVIEW_EVIDENCE_DIR) {
      await page.screenshot({ path: join(process.env.SEMANTIC_EXTENDED_REVIEW_EVIDENCE_DIR, `dsh-${name}.png`),
        animations: 'disabled' });
    }
  };
  await page.goto(url.href);
  await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: 'New session', exact: true }).last().click();
  const session = (await currentSession(page)).slice('session:'.length);
  const input = page.locator('[data-composer-input][contenteditable="true"]').first();
  const submitTurn = async (key, turn) => {
    await input.fill(key);
    await input.press('Enter');
    await page.getByText('Synthetic model turn finished.', { exact: true }).nth(turn).waitFor();
  };
  const collapse = page.getByRole('button', { name: '收起会话', exact: true });
  await collapse.waitFor();
  await submitTurn('targeted-update', 0);
  const [original] = store.listWorkbenchChanges().filter(isAssetUpdateProposal);
  assert.ok(original, JSON.stringify({ turns: model.turns, results: model.results }));
  assert.equal(original.dsh_session_id, session);
  const live = { ...asset, display_name: 'Audited title' };
  store.editAsset({ id: generateUlid(Date.now()), assetId: asset.id, before: asset, after: live, by: 'fixture-owner' });

  await collapse.click();
  await page.getByRole('navigation', { name: '语义工作台导航' }).getByRole('button', { name: '变更', exact: true }).click();
  const changes = page.getByRole('region', { name: '变更' });
  const detail = changes.getByRole('region', { name: '提案详情' });
  const button = (name) => detail.getByRole('button', { name, exact: true });
  const open = (rationale) => changes.getByRole('row').filter({ hasText: rationale }).getByRole('button').click();
  const notes = detail.locator('textarea[data-field-path="/columns/0/notes"]');
  await open('Targeted notes');
  await detail.getByText('预检通过', { exact: true }).waitFor();
  await detail.getByText('审阅基线、提交补丁与完整候选', { exact: true }).click();
  await detail.getByRole('region', { name: '原提案候选' }).getByText(/DDL notes/u).waitFor();
  await capture('original');
  await button('编辑候选').click();
  await detail.locator('summary').filter({ hasText: '结构' }).first().click();
  await notes.fill('Reviewed notes');
  await detail.getByText('预检通过', { exact: true }).waitFor();
  await capture('candidate');
  await button('编辑后批准').click();
  await detail.getByLabel('审阅意见（可选）').fill('Checked against source');
  seedDocument(root, 'field', { ...field, id: '01K00000000000000000000002', name: 'customer_id' });
  await button('确认批准').click();
  await detail.getByText('预检已过期', { exact: true }).waitFor();
  assert.equal(await button('确认批准').isDisabled(), true);
  await capture('stale-preflight');
  await button('重新预检').click();
  await detail.getByText('预检通过', { exact: true }).waitFor();
  await button('确认批准').click();
  await detail.locator('[data-status="applied"]').getByText('编辑后批准', { exact: true }).waitFor();
  const applied = store.getAssetUpdate(original.id);
  assert.equal(applied.review.outcome, 'approved_with_edits');
  assert.deepEqual(applied.apply.before, live);
  assert.deepEqual(applied.apply.after, { ...live, columns: [{ ...column, notes: 'Reviewed notes' }] });
  assert.deepEqual(applied.proposal, original.proposal);
  assert.deepEqual(applied.evidence, original.evidence);
  await capture('approved-with-edits');

  const recordPath = join(root, 'changes', original.id + '.yaml');
  await writeFile(recordPath, stringify({ ...applied, status: 'applying' }, { aliasDuplicateObjects: false }));
  await button('刷新').click();
  await button('继续批准').click();
  await button('确认批准').click();
  await detail.locator('[data-status="applied"]').getByText('编辑后批准', { exact: true }).waitFor();
  assert.deepEqual(store.getAssetUpdate(original.id), applied);

  await button('打开来源会话').click();
  await collapse.waitFor();
  assert.equal(await currentSession(page), `session:${session}`);
  await submitTurn('conflicting-update', 1);
  const conflict = store.listWorkbenchChanges().filter(isAssetUpdateProposal).find(({ rationale }) => rationale === 'Conflicting notes');
  assert.ok(conflict, JSON.stringify(model.results));
  store.editAsset({ id: generateUlid(Date.now()), assetId: asset.id, before: applied.apply.after,
    after: { ...live, columns: [{ ...column, notes: 'Concurrent notes' }] }, by: 'fixture-owner' });
  await collapse.click();
  await backToChanges(changes);
  await changes.getByRole('button', { name: '刷新', exact: true }).click();
  await open('Conflicting notes');
  await detail.getByText('预检未通过', { exact: true }).waitFor();
  const issue = detail.getByRole('alert', { name: '审阅诊断' });
  for (const value of ['Reviewed notes', 'Concurrent notes', 'Second DDL notes']) {
    await issue.getByText(value, { exact: true }).waitFor();
  }
  assert.equal(await button('批准更新').isDisabled(), true);
  await capture('column-conflict');
  await button('拒绝提案').click();
  await capture('decision');
  await button('取消').click();
  await issue.getByRole('button', { name: '定位 /columns/0/notes', exact: true }).click();
  await notes.and(page.locator(':focus')).waitFor();
  await button('替代提案').click();
  await detail.getByLabel('替代理由').fill('Replacement based on live notes');
  await notes.fill('Reconciled notes');
  await button('提交替代提案').click();
  await detail.getByText('已替代', { exact: true }).waitFor();
  const newId = store.getAssetUpdate(conflict.id).superseded_by;
  await capture('superseded');
  await button(newId).click();
  await detail.getByText('Replacement based on live notes', { exact: true }).waitFor();
  await button('撤回提案').click();
  await detail.getByLabel('撤回原因（可选）').fill('Owner deferred this update');
  await button('确认撤回').click();
  await detail.getByText('已撤回', { exact: true }).waitFor();
  await detail.getByText('Owner deferred this update', { exact: true }).waitFor();
  await capture('withdrawn');
  assert.equal(store.getAssetUpdate(newId).status, 'withdrawn');
  assert.equal(store.get('asset', asset.id).columns[0].notes, 'Concurrent notes');
  assert.equal(validateCatalog(root).ok, true);
});

test('the asset catalog keeps filters and audits field and metric picks after an unavailable reference', { timeout: 150_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const fixtureUrl = new URL('./support/asset-catalog.json', import.meta.url);
  const { modifiedAt, fields, metrics, assets } = JSON.parse(await readFile(fixtureUrl, 'utf8'));
  const catalogRoot = join(home, 'catalog');
  const store = new KnowledgeStore(catalogRoot);
  for (const field of fields) seedDocument(catalogRoot, 'field', field);
  for (const metric of metrics) seedDocument(catalogRoot, 'metric', metric);
  for (const asset of assets) seedDocument(catalogRoot, 'asset', asset);
  for (const file of await readdir(join(catalogRoot, 'assets'))) {
    const timestamp = new Date(modifiedAt);
    await utimes(join(catalogRoot, 'assets', file), timestamp, timestamp);
  }
  const url = await start(0, { SEMANTIC_CATALOG_ROOT: catalogRoot }).ready;
  assert.equal((await fetch(new URL('api/semantic-workbench.asset-bindings', url))).status, 401);
  assert.equal((await fetch(new URL('api/semantic-workbench.asset-validation', url), { method: 'POST' })).status, 401);
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  try {
    const page = await browser.newPage({ locale: 'en-US', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 } });
    const capture = async (name) => {
      if (process.env.SEMANTIC_ASSET_EVIDENCE_DIR) {
        await page.screenshot({ path: join(process.env.SEMANTIC_ASSET_EVIDENCE_DIR, `dsh-${name}.png`), animations: 'disabled' });
      }
    };
    await page.goto(url.href);
    await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('dialog', { name: 'Get started', exact: true }).getByRole('button', { name: 'Add API Key' }).click();
    await page.getByRole('button', { name: 'Configure later' }).click();
    const navigation = page.getByRole('navigation', { name: '语义工作台导航' });
    const directory = page.getByRole('region', { name: '资产目录' });
    const inspector = directory.getByRole('region', { name: '资产详情' });
    const editor = directory.getByRole('region', { name: '资产编辑' });
    const list = directory.getByRole('table', { name: '资产列表' });
    const idButton = list.getByRole('button', { name: assets[0].id, exact: true });
    const count = directory.getByLabel('资产计数');
    const search = directory.getByLabel('搜索资产');
    const kind = directory.getByLabel('资产类型');
    const lifecycle = directory.getByLabel('生命周期状态');
    await count.filter({ hasText: '3 / 3 项资产' }).waitFor();
    await lifecycle.selectOption('unknown');
    await kind.selectOption('view');
    await search.fill('摘要');
    await list.getByRole('button', { name: assets[1].id }).waitFor();
    await kind.selectOption('table');
    await directory.getByText('没有匹配的资产。').waitFor();
    await directory.getByRole('button', { name: '清除筛选' }).click();
    await count.filter({ hasText: '3 / 3 项资产' }).waitFor();
    await idButton.click();
    await inspector.getByRole('heading', { name: assets[0].display_name }).waitFor();
    assert.equal(await list.getByRole('row', { name: /analytics\.orders/u }).locator('time').getAttribute('datetime'), modifiedAt);
    await capture('catalog');
    await kind.selectOption('table');
    await lifecycle.selectOption('active');
    await search.fill('对账');
    await count.filter({ hasText: '1 / 3 项资产' }).waitFor();
    await navigation.getByRole('button', { name: '变更', exact: true }).click();
    await navigation.getByRole('button', { name: '资产', exact: true }).click();
    assert.equal(await idButton.getAttribute('aria-pressed'), 'true');
    assert.equal(await search.inputValue(), '对账');
    await inspector.getByRole('button', { name: '编辑资产' }).click();
    const validation = editor.getByRole('button', { name: '校验', exact: true });
    const yaml = editor.getByRole('button', { name: 'YAML 预览', exact: true });
    await editor.getByText('结构和目录校验通过。').waitFor();
    await capture('editor');
    await editor.getByRole('navigation', { name: '编辑分组' }).getByRole('button', { name: '结构', exact: true }).click();
    const first = editor.getByRole('group', { name: '列 1', exact: true });
    const second = editor.getByRole('group', { name: '列 2', exact: true });
    await pickBinding(first, '逻辑字段 ID', 'warehouse', /warehouse_order_id/u);
    await editor.getByText('结构和目录校验通过。').waitFor();
    const releaseCheck = Promise.withResolvers();
    await page.route('**/api/semantic-workbench.asset-validation', async (route) => {
      await releaseCheck.promise;
      await route.continue();
    }, { times: 1 });
    try {
      await second.getByLabel('绑定类型').selectOption('metric_id');
      await editor.getByText('等待校验…').waitFor();
      assert.equal(await editor.getByText('结构和目录校验通过。').count(), 0);
    } finally {
      releaseCheck.resolve();
    }
    await editor.getByRole('button', { name: '定位 /columns/1/metric_id', exact: true }).waitFor();
    await pickBinding(second, '指标结果 ID', metrics[0].id, /订单行数/u);
    await editor.getByText('结构和目录校验通过。').waitFor();
    await first.getByLabel('逻辑字段 ID', { exact: true }).click();
    const bindingSearch = first.getByRole('searchbox', { name: '按名称或 ID 搜索' });
    await bindingSearch.fill('warehouse');
    await bindingSearch.press('Enter');
    await bindingSearch.press('Escape');
    await editor.getByRole('button', { name: '保存资产' }).waitFor();
    assert.deepEqual(store.listDocumentHistory('asset', assets[0].id).filter(isAssetEdit), []);
    await yaml.click();
    const draft = parse(await editor.getByLabel('资产草稿 YAML').textContent());
    const expected = { ...assets[0], columns: [
      { ...assets[0].columns[0], field_id: fields[1].id },
      { name: 'order_total', data_type: 'bigint', metric_id: metrics[0].id },
      assets[0].columns[2],
    ] };
    assert.deepEqual(draft, expected);
    await capture('yaml');

    const metricPath = join(catalogRoot, 'metrics', metrics[0].id + '.yaml');
    await rename(metricPath, metricPath + '.bak');
    await editor.getByRole('button', { name: '保存资产' }).click();
    const locate = editor.getByRole('button', { name: '定位 /columns/1/metric_id', exact: true });
    await locate.waitFor();
    assert.deepEqual(store.listDocumentHistory('asset', assets[0].id).filter(isAssetEdit), []);
    assert.deepEqual(store.get('asset', assets[0].id), assets[0]);
    await capture('validation');
    await page.setViewportSize({ width: 390, height: 850 });
    await locate.click();
    const metricPicker = second.getByLabel('指标结果 ID', { exact: true });
    await metricPicker.and(page.locator(':focus')).waitFor();
    await second.getByText('引用未在目录中找到', { exact: true }).waitFor();
    assert.match(await metricPicker.textContent(), new RegExp(metrics[0].id, 'u'));
    await editor.getByRole('button', { name: '查看校验或 YAML' }).click();
    await yaml.click();
    assert.deepEqual(parse(await editor.getByLabel('资产草稿 YAML').textContent()), expected);
    await capture('narrow-yaml');
    await rename(metricPath + '.bak', metricPath);
    await validation.click();
    await editor.getByRole('button', { name: '重新校验' }).click();
    await editor.getByText('结构和目录校验通过。').waitFor();
    await editor.getByRole('button', { name: '保存资产' }).click();
    await inspector.getByText('资产已保存。').waitFor();
    await inspector.getByRole('button', { name: '查看资产历史' }).click();
    await inspector.getByText('人工编辑 · 已保存', { exact: true }).click();
    await inspector.getByRole('rowheader', { name: /字段列表 · order_total/u }).first().waitFor();
    await capture('narrow-history');
    const [record] = store.listDocumentHistory('asset', assets[0].id).filter(isAssetEdit);
    assert.deepEqual(record.apply.before, assets[0]);
    assert.deepEqual(record.apply.after, expected);
    assert.deepEqual(store.get('asset', assets[0].id), expected);
    assert.equal(validateCatalog(catalogRoot).ok, true);
    await inspector.getByRole('button', { name: '返回资产列表' }).click();
    await idButton.and(page.locator(':focus')).waitFor();
    assert.equal(await idButton.getAttribute('aria-pressed'), 'true');
    assert.equal(await kind.inputValue(), 'table');
    assert.equal(await lifecycle.inputValue(), 'active');
    assert.equal(await search.inputValue(), '对账');
  } finally {
    await browser.close();
  }
});

test('the default project launch opens the full-page catalog and keeps the native session available after a read error', { timeout: 120_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const host = start();
  const url = await host.ready;
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  const deferred = Promise.withResolvers();
  try {
    const page = await browser.newPage({ locale: 'en-US' });
    const assetsRoute = '**/api/semantic-workbench.assets';
    await page.route(assetsRoute, async (route) => {
      await deferred.promise;
      await route.continue();
    });
    await page.goto(url.href);

    const welcome = page.getByRole('dialog', { name: 'Preview Notice' });
    await welcome.getByRole('button', { name: 'Continue', exact: true }).click();
    const signIn = page.getByRole('dialog', { name: 'Get started', exact: true });
    await signIn.getByRole('button', { name: 'Add API Key', exact: true }).click();
    const credential = page.getByRole('dialog', { name: 'Add an API key to get started' });
    await credential.getByRole('button', { name: 'Configure later', exact: true }).click();
    await credential.waitFor({ state: 'hidden' });

    const directory = page.getByRole('region', { name: '资产目录' });
    const navigation = page.getByRole('navigation', { name: '语义工作台导航' });
    const workbench = page.locator('.sw-native-sidebar').getByRole('button', { name: '语义工作台', exact: true });
    await workbench.waitFor({ timeout: 4000 });
    await page.getByText('正式环境', { exact: true }).waitFor();
    assert.deepEqual(await navigation.getByRole('button').allTextContents(), ['资产', '字段', '指标', '领域知识', '变更', '技能', '数据源', '评测']);
    await navigation.getByRole('button', { name: '资产', exact: true }).and(navigation.locator('[aria-current="page"]')).waitFor();
    await directory.getByRole('status').filter({ hasText: '正在读取资产' }).waitFor();
    const response = page.waitForResponse((response) => response.url().endsWith('/api/semantic-workbench.assets'));
    deferred.resolve();
    const assets = await response;
    assert.equal(assets.status(), 200);
    assert.deepEqual(await assets.json(), []);
    await directory.getByText('目录尚无资产。', { exact: true }).waitFor();
    const propose = directory.getByRole('button', { name: '发起资产提案', exact: true });
    await propose.waitFor();
    assert.equal(await directory.getByRole('region', { name: '资产详情' }).count(), 0);
    await navigation.getByRole('button', { name: '变更', exact: true }).click();
    const reviews = page.getByRole('region', { name: '变更' });
    await reviews.getByText('暂无变更。', { exact: true }).waitFor();
    await reviews.getByRole('combobox', { name: '记录状态' }).selectOption('pending');
    await reviews.getByText('没有符合条件的变更。', { exact: true }).waitFor();
    await reviews.getByRole('button', { name: '清除筛选', exact: true }).click();
    assert.equal(await reviews.getByRole('combobox', { name: '记录状态' }).inputValue(), 'all');
    const changesRoute = '**/api/semantic-workbench.changes';
    await page.route(changesRoute, (route) => route.fulfill({ status: 503 }));
    await reviews.getByRole('button', { name: '刷新', exact: true }).click();
    await reviews.getByRole('alert').filter({ hasText: '无法读取变更' }).waitFor();
    await page.unroute(changesRoute);
    await reviews.getByRole('button', { name: '重试读取变更', exact: true }).click();
    await reviews.getByRole('button', { name: '打开原生会话', exact: true }).click();
    await navigation.getByRole('button', { name: '资产', exact: true }).click();

    await page.getByRole('button', { name: 'New session', exact: true }).last().click();
    const session = await currentSession(page);
    assert.match(session, /^session:.+/u);
    assert.ok((await stat(join(home, 'deepseek-harness', 'default-workspace'))).isDirectory());

    const chat = page.getByRole('complementary', { name: 'DSH 会话' });
    await chat.waitFor();
    await page.getByRole('button', { name: '收起会话', exact: true }).click();
    await chat.waitFor({ state: 'hidden' });
    await page.unroute(assetsRoute);
    await page.route(assetsRoute, (route) => route.fulfill({ status: 503 }));
    await directory.getByRole('button', { name: '刷新资产列表' }).click();
    await directory.getByRole('alert').filter({ hasText: '无法读取资产目录' }).waitFor();
    await page.unroute(assetsRoute);
    await directory.getByRole('button', { name: '重试读取资产', exact: true }).click();
    await directory.getByText('目录尚无资产。', { exact: true }).waitFor();
    await propose.click();
    await chat.waitFor();
    await chat.getByRole('button', { name: 'Semantic', exact: true }).waitFor();
    assert.notEqual(await currentSession(page), session);
  } finally {
    deferred.resolve();
    await browser.close();
  }
});

test('two asset creations from a real DSH session can be reviewed in full-page and queried after restart', { timeout: 150_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const catalogRoot = join(home, 'isolated-catalog');
  const store = new KnowledgeStore(catalogRoot);
  const field = { id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
  seedDocument(catalogRoot, 'field', field);
  function candidate(table) {
    return {
      asset: {
        id: `analytics.${table}`, kind: 'table', database: 'analytics',
        table_name: table, source_system: 'mysql', columns: [{ name: 'id', data_type: 'bigint', field_id: field.id }],
      },
      rationale: `Review the synthetic ${table} table.`,
      evidence: [{ source: 'ddl', detail: `CREATE TABLE ${table}`, locator: `${table}.sql#L1` }],
    };
  }
  const accepted = candidate('orders');
  const declined = candidate('returns');
  const model = await proposalModel(t, { 'submit-orders': accepted, 'submit-returns': declined });
  const environment = {
    SEMANTIC_CATALOG_ROOT: catalogRoot,
    DEEPSEEK_BASE_URL: model.baseURL,
    DEEPSEEK_API_KEY: 'semantic-browser-test-key',
  };
  const host = start(0, environment);
  const url = await host.ready;
  const endpoint = new URL('api/semantic-workbench.asset-creations', url);
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(endpoint, { method: 'POST' })).status, 401);

  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  try {
    const page = await browser.newPage({ locale: 'en-US' });
    // The following UI assertions wait for the interactive shell.
    await page.goto(url.href, { waitUntil: 'commit' });
    await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'New session', exact: true }).last().click();
    const session = await currentSession(page);
    assert.match(session, /^session:.+/u);
    const input = page.locator('[data-composer-input][contenteditable="true"]').first();
    for (const [prompt, expected] of [['submit-orders', accepted], ['submit-returns', declined]]) {
      await input.fill(prompt);
      await input.press('Enter');
      await page.getByText('Synthetic model turn finished.', { exact: true }).nth(prompt === 'submit-orders' ? 0 : 1).waitFor();
      const record = store.listWorkbenchChanges().filter(isAssetCreation).find(({ document }) => document.id === expected.asset.id);
      assert.ok(record, `tool did not save ${expected.asset.id}: ${JSON.stringify({ turns: model.turns, results: model.results, errors: model.errors })}`);
      assert.deepEqual(record.proposal, expected.asset);
      assert.deepEqual(record.evidence, expected.evidence);
      assert.equal(record.dsh_session_id, session.slice('session:'.length));
      assert.equal(record.status, 'pending');
    }
    assert.deepEqual(model.errors, []);
    assert.deepEqual(model.turns, [{ key: 'submit-orders', declared: true }, { key: 'submit-returns', declared: true }]);
    assert.equal(model.results.filter(({ is_error }) => is_error !== true).length, 2);
    assert.deepEqual(await readdir(join(catalogRoot, 'assets')), []);

    const nav = page.getByRole('navigation', { name: '语义工作台导航' });
    const openWorkbench = () => nav.getByRole('button', { name: '变更', exact: true }).click();
    const changes = page.getByRole('region', { name: '变更' });
    const openDetail = (assetId) => changeAction(changes, assetId).click();
    const detail = changes.getByRole('region', { name: '提案详情' });
    await page.getByRole('button', { name: '收起会话', exact: true }).click();
    await openWorkbench();
    await openDetail(accepted.asset.id);
    await detail.getByText(accepted.rationale, { exact: true }).waitFor();
    await detail.getByText(accepted.evidence[0].locator, { exact: true }).waitFor();
    await detail.getByText(session.slice('session:'.length), { exact: true }).waitFor();
    await detail.getByText('完整候选', { exact: true }).click();
    const candidateText = await detail.getByRole('region', { name: '新增资产候选' }).locator('pre').textContent();
    assert.deepEqual(JSON.parse(candidateText), accepted.asset);
    await detail.getByRole('button', { name: '批准创建', exact: true }).click();
    await detail.getByLabel('审阅意见（可选）').fill('DDL 已核对');
    const fieldPath = join(catalogRoot, 'fields', field.id + '.yaml');
    await rename(fieldPath, fieldPath + '.bak');
    try {
      await detail.getByRole('button', { name: '确认批准', exact: true }).click();
      const inspector = detail.getByRole('complementary', { name: '审阅检查' });
      const diagnostic = inspector.getByRole('alert', { name: '审阅诊断' });
      await diagnostic.getByText('结构', { exact: true }).waitFor();
      await diagnostic.getByRole('button', { name: '定位 /columns/0/field_id', exact: true }).click();
      await inspector.locator('[data-review-path="/columns/0/field_id"]:focus').waitFor();
      assert.equal(store.get('asset', accepted.asset.id), undefined);
    } finally {
      await rename(fieldPath + '.bak', fieldPath);
    }
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const reviewRoute = '**/api/semantic-workbench.asset-creations';
    await page.route(reviewRoute, async (route) => {
      if (route.request().method() === 'POST') {
        started.resolve();
        await release.promise;
      }
      await route.continue();
    });
    try {
      await detail.getByRole('button', { name: '确认批准', exact: true }).click();
      await started.promise;
      assert.equal(await detail.getByRole('button', { name: '返回变更列表', exact: true }).isDisabled(), true);
    } finally {
      release.resolve();
    }
    await detail.getByText('已批准', { exact: true }).waitFor();
    await page.unroute(reviewRoute);

    await backToChanges(changes);
    await openDetail(declined.asset.id);
    await detail.getByText(declined.rationale, { exact: true }).waitFor();
    await detail.getByRole('button', { name: '拒绝提案', exact: true }).click();
    await detail.getByLabel('审阅意见（可选）').fill('暂缓登记');
    await detail.getByRole('button', { name: '确认拒绝', exact: true }).click();
    await detail.getByText('已拒绝', { exact: true }).waitFor();

    await page.getByRole('button', { name: '展开会话', exact: true }).click();
    await input.waitFor();
    assert.equal(await currentSession(page), session);

    assert.equal((await host.stop()).code, 130);
    const restarted = start(Number(url.port), environment);
    await page.goto((await restarted.ready).href, { waitUntil: 'commit' });
    await page.getByRole('button', { name: '收起会话', exact: true }).click();
    await detail.getByText('暂缓登记', { exact: true }).waitFor();
    await backToChanges(changes);
    await changes.getByLabel('文档类型').selectOption('asset');
    await openDetail(accepted.asset.id);
    await detail.getByText('DDL 已核对', { exact: true }).waitFor();
    await page.reload();
    await detail.getByText('已批准', { exact: true }).waitFor();
    await detail.getByText('DDL 已核对', { exact: true }).waitFor();
    await backToChanges(changes);
    assert.equal(await changes.getByLabel('文档类型').inputValue(), 'asset');
    await openDetail(declined.asset.id);
    await detail.getByText('已拒绝', { exact: true }).waitFor();
    await detail.getByText('暂缓登记', { exact: true }).waitFor();

    const reopened = new KnowledgeStore(catalogRoot);
    const records = reopened.listWorkbenchChanges().filter(isAssetCreation);
    const applied = records.find(({ document }) => document.id === accepted.asset.id);
    const rejected = records.find(({ document }) => document.id === declined.asset.id);
    assert.equal(records.length, 2);
    assert.equal(applied.review.outcome, 'approved');
    assert.equal(applied.review.by, 'dsh-owner');
    const [assetFile, ...otherAssets] = await readdir(join(catalogRoot, 'assets'));
    assert.deepEqual(otherAssets, []);
    assert.deepEqual(parse(await readFile(join(catalogRoot, 'assets', assetFile), 'utf8')), applied.apply.after);
    assert.deepEqual(applied.apply.after, accepted.asset);
    assert.equal(rejected.review.outcome, 'rejected');
    assert.equal(rejected.review.by, 'dsh-owner');
    assert.equal(rejected.apply, undefined);
    assert.equal(reopened.get('asset', declined.asset.id), undefined);
    assert.equal(validateCatalog(catalogRoot).ok, true);
  } finally {
    await browser.close();
  }
});

test('real DSH tools submit metric creation and update for full-page workbench review', { timeout: 150_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const catalogRoot = join(home, 'isolated-catalog');
  const store = new KnowledgeStore(catalogRoot);
  const calculation = { type: 'aggregate', expression: { function_id: 'count_rows', operands: [] } };
  const baseline = {
    id: '01K00000000000000000000001', name: 'Order count',
    description: 'Old description', type: 'atomic', calculation,
  };
  const unrelated = { ...baseline, id: '01K00000000000000000000002', name: 'Return count' };
  const candidate = {
    id: '01K00000000000000000000003',
    name: 'Order and return count', type: 'composite', formula: {
      kind: 'binary', operator: '+',
      left: { kind: 'metric', metric_id: baseline.id }, right: { kind: 'metric', metric_id: unrelated.id },
    },
  };
  const recoveryCandidate = { ...baseline, id: '01K00000000000000000000004', name: 'Shipment count' };
  seedDocument(catalogRoot, 'metric', baseline);
  seedDocument(catalogRoot, 'metric', unrelated);
  const proposals = {
    'create-metric': {
      operation: 'create', metric: candidate, rationale: 'Count orders and returns',
      evidence: [{ source: 'documentation', locator: 'invoices.md' }],
    },
    'update-metric': {
      operation: 'update', metric_id: baseline.id, proposal: { description: 'Count all orders' },
      rationale: 'Clarify the definition', evidence: [{ source: 'user', locator: '本次会话用户说明' }],
    },
    'decline-metric': {
      operation: 'update', metric_id: unrelated.id, proposal: { description: 'Count all returns' },
      rationale: 'Clarify returns',
    },
    'resume-metric': {
      operation: 'create', metric: recoveryCandidate, rationale: 'Count shipments',
    },
  };
  const model = await proposalModel(t, proposals, 'submit_metric_proposal');
  const environment = {
    SEMANTIC_CATALOG_ROOT: catalogRoot, DEEPSEEK_BASE_URL: model.baseURL,
    DEEPSEEK_API_KEY: 'semantic-browser-test-key',
  };
  const host = start(0, environment);
  const url = await host.ready;
  const endpoint = new URL('api/semantic-workbench.metric-proposals', url);
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(endpoint, { method: 'POST' })).status, 401);
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  try {
    const page = await browser.newPage({ locale: 'en-US' });
    await page.goto(url.href);
    await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'New session', exact: true }).last().click();
    const session = await currentSession(page);
    assert.match(session, /^session:.+/u);
    const input = page.locator('[data-composer-input][contenteditable="true"]').first();
    for (const [index, prompt] of Object.keys(proposals).entries()) {
      await input.fill(prompt);
      await input.press('Enter');
      await page.getByText('Synthetic model turn finished.', { exact: true }).nth(index).waitFor();
    }
    assert.deepEqual(model.errors, []);
    assert.deepEqual(model.turns, Object.keys(proposals).map((key) => ({ key, declared: true })));
    assert.equal(model.results.filter(({ is_error }) => is_error !== true).length, 4, JSON.stringify(model.results));
    assert.equal(store.listWorkbenchChanges().filter(isMetricProposal).length, 4);
    assert.ok(store.listWorkbenchChanges().filter(isMetricProposal).every(({ status, dsh_session_id }) =>
      status === 'pending' && dsh_session_id === session.slice('session:'.length)));
    assert.equal(store.get('metric', candidate.id), undefined);
    assert.deepEqual(store.get('metric', baseline.id), baseline);

    const nav = page.getByRole('navigation', { name: '语义工作台导航' });
    const openWorkbench = () => nav.getByRole('button', { name: '变更', exact: true }).click();
    const panel = page.getByRole('region', { name: '变更' });
    const detail = panel.getByRole('region', { name: '提案详情' });
    const openDetail = (id) => changeAction(panel, id).click();
    const readDocument = async (label) => JSON.parse(await detail.getByRole('region', { name: label }).locator('pre').textContent());
    const decide = async (action, note, confirm, status) => {
      await detail.getByRole('button', { name: action, exact: true }).click();
      await detail.getByLabel('审阅意见（可选）').fill(note);
      await detail.getByRole('button', { name: confirm, exact: true }).click();
      await detail.getByText(status, { exact: true }).waitFor();
    };
    await page.getByRole('button', { name: '收起会话', exact: true }).click();
    await openWorkbench();
    const documentType = panel.getByLabel('文档类型');
    await documentType.selectOption('asset');
    await panel.getByText('没有符合条件的变更。', { exact: true }).waitFor();
    await documentType.selectOption('metric');
    await openDetail(candidate.id);
    await detail.getByText('invoices.md', { exact: true }).waitFor();
    await detail.getByText(session.slice('session:'.length), { exact: true }).waitFor();
    await detail.getByText('完整候选', { exact: true }).click();
    assert.deepEqual(await readDocument('新增指标候选'), candidate);
    const baselinePath = join(catalogRoot, 'metrics', baseline.id + '.yaml');
    await rename(baselinePath, baselinePath + '.bak');
    try {
      await detail.getByRole('button', { name: '批准创建', exact: true }).click();
      await detail.getByRole('button', { name: '确认批准', exact: true }).click();
      const diagnostic = detail.getByRole('alert', { name: '审阅诊断' });
      await diagnostic.getByText('formula', { exact: true }).waitFor();
      await diagnostic.getByRole('button', { name: '定位 /formula/left/metric_id', exact: true }).click();
      await detail.locator('[data-review-path="/formula/left/metric_id"]:focus').waitFor();
    } finally {
      await rename(baselinePath + '.bak', baselinePath);
    }
    await detail.getByLabel('审阅意见（可选）').fill('已核对订单和退货口径');
    await detail.getByRole('button', { name: '确认批准', exact: true }).click();
    await detail.getByText('已批准', { exact: true }).waitFor();
    await backToChanges(panel);
    await openDetail(baseline.id);
    await detail.getByText('Clarify the definition', { exact: true }).waitFor();
    const updated = { ...baseline, description: 'Count all orders' };
    await detail.getByText('审阅基线、提交补丁与完整候选', { exact: true }).click();
    assert.deepEqual(await readDocument('审阅基线'), baseline);
    assert.deepEqual(await readDocument('提交的更新'), { description: 'Count all orders' });
    assert.deepEqual(await readDocument('更新后指标候选'), updated);
    await decide('批准更新', '已核对订单口径', '确认批准', '已批准');
    await backToChanges(panel);
    await openDetail(unrelated.id);
    const manual = { ...unrelated, description: 'Manually verified' };
    store.editKnowledgeObject({ kind: 'metric', id: generateUlid(Date.now()), documentId: unrelated.id,
      before: unrelated, after: manual, by: 'second-owner' });
    await detail.getByRole('button', { name: '批准更新', exact: true }).click();
    await detail.getByRole('button', { name: '确认批准', exact: true }).click();
    await detail.getByRole('alert').filter({ hasText: 'does not match the reviewed baseline' }).waitFor();
    await detail.getByRole('button', { name: '取消', exact: true }).click();
    await decide('拒绝提案', '退货口径待确认', '确认拒绝', '已拒绝');

    // Simulate the persisted-intent boundary produced by an interrupted approval.
    const pending = store.listWorkbenchChanges().filter(isMetricProposal).find(({ document }) => document.id === recoveryCandidate.id);
    assert.ok(pending);
    const firstReview = { by: 'dsh-owner', at: pending.created_at, outcome: 'approved', note: '发运口径已审阅' };
    const applying = {
      ...pending, status: 'applying', review: firstReview, apply: { at: firstReview.at, after: recoveryCandidate },
    };
    await writeFile(join(catalogRoot, 'changes', pending.id + '.yaml'), stringify(applying, { aliasDuplicateObjects: false }));
    await backToChanges(panel);
    await panel.getByRole('button', { name: '刷新', exact: true }).click();
    await panel.getByLabel('记录状态').selectOption('applying');
    await openDetail(recoveryCandidate.id);
    await detail.getByRole('button', { name: '继续批准', exact: true }).click();
    await detail.getByRole('button', { name: '确认批准', exact: true }).click();
    await detail.getByText('已批准', { exact: true }).waitFor();
    await detail.getByText(firstReview.note, { exact: true }).waitFor();

    await page.getByRole('button', { name: '展开会话', exact: true }).click();
    await input.waitFor();
    assert.equal(await currentSession(page), session);

    assert.equal((await host.stop()).code, 130);
    const restarted = start(Number(url.port), environment);
    await page.goto((await restarted.ready).href);
    await page.getByRole('button', { name: '收起会话', exact: true }).click();
    await detail.getByText(firstReview.note, { exact: true }).waitFor();
    await backToChanges(panel);
    await panel.getByLabel('记录状态').selectOption('all');
    await openDetail(baseline.id);
    await detail.getByText('已核对订单口径', { exact: true }).waitFor();
    await page.reload();
    await detail.getByText('已核对订单口径', { exact: true }).waitFor();
    await backToChanges(panel);
    assert.equal(await documentType.inputValue(), 'metric');
    await changeAction(panel, unrelated.id, '人工编辑').waitFor();
    await changeAction(panel, unrelated.id, '已拒绝').click();
    await detail.getByText('退货口径待确认', { exact: true }).waitFor();
    const records = new Map(store.listWorkbenchChanges().filter(isMetricProposal).map((record) => [record.document.id, record]));
    assert.deepEqual(records.get(candidate.id).apply.after, candidate);
    assert.deepEqual(records.get(baseline.id).apply.before, baseline);
    assert.deepEqual(records.get(baseline.id).apply.after, updated);
    assert.equal(records.get(baseline.id).review.by, 'dsh-owner');
    assert.equal(records.get(unrelated.id).apply, undefined);
    assert.deepEqual(records.get(recoveryCandidate.id), { ...applying, status: 'applied' });
    assert.deepEqual(store.get('metric', candidate.id), candidate);
    assert.deepEqual(store.get('metric', baseline.id), updated);
    assert.deepEqual(store.get('metric', unrelated.id), manual);
    assert.deepEqual(store.get('metric', recoveryCandidate.id), recoveryCandidate);
    assert.equal(validateCatalog(catalogRoot).ok, true);
  } finally {
    await browser.close();
  }
});
