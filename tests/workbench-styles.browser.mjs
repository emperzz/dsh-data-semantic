import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { KnowledgeStore } from 'dsh-semantic-core';
import { hostFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';

const sharedStylesheet = await readFile(
  fileURLToPath(new URL('../packages/semantic-plugin/src/workbench.css', import.meta.url)), 'utf8');

async function dismissSignIn(page) {
  const signIn = page.getByRole('dialog', { name: 'Get started', exact: true });
  await signIn.waitFor({ timeout: 10_000 }).catch(() => {});
  if (await signIn.count()) {
    await signIn.getByRole('button', { name: 'Add API Key', exact: true }).click();
    const credential = page.getByRole('dialog', { name: 'Add an API key to get started' });
    await credential.getByRole('button', { name: 'Configure later', exact: true }).click();
    await credential.waitFor({ state: 'hidden' });
  }
}

async function chooseTheme(page, scheme) {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('button', { name: scheme, exact: true }).click();
  await page.locator(`html[data-ds-theme-source="${scheme.toLowerCase()}"]`).waitFor();
  assert.equal(await settings.evaluate((element) => getComputedStyle(element).colorScheme), scheme.toLowerCase());
  await assertNativeStyles(settings.getByRole('button', { name: scheme, exact: true }));
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'hidden' });
}

async function assertNativeStyles(locator) {
  const [withWorkbench, hostOnly] = await locator.evaluate((element) => {
    const stylesheets = [...document.querySelectorAll('style[data-semantic-workbench-style], style[data-semantic-workbench-shell-style]')]
      .map((style) => style.sheet);
    const read = () => {
      const style = getComputedStyle(element);
      return [style.color, style.fontFamily, style.fontSize, style.backgroundColor, style.outline,
        style.outlineOffset, style.getPropertyValue('--sw-selected').trim()];
    };
    const withWorkbench = read();
    stylesheets.forEach((sheet) => { sheet.disabled = true; });
    try { return [withWorkbench, read()]; }
    finally { stylesheets.forEach((sheet) => { sheet.disabled = false; }); }
  });
  assert.deepEqual(withWorkbench, hostOnly);
}

async function dragBoundary(page, handle, distance) {
  const box = await handle.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + 30;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + distance, y, { steps: 5 });
  assert.equal(await handle.getAttribute('data-dragging'), 'true');
  assert.equal(await handle.evaluate((element) => getComputedStyle(element.closest('.sw-frame').querySelector('.sw-content')).transitionProperty), 'none');
  await page.mouse.up();
  await handle.locator('xpath=self::*[not(@data-dragging)]').waitFor();
}

function readVisuals(reviews) {
  const border = (element) => getComputedStyle(element).borderBottomWidth;
  const background = (element) => getComputedStyle(element).backgroundColor;
  const hostColor = (token) => {
    const probe = document.createElement('span');
    probe.style.color = `var(${token})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  };
  const row = getComputedStyle(reviews.querySelector('[aria-pressed="true"]'));
  const diff = reviews.querySelector('.sw-diff');
  const snapshot = getComputedStyle(reviews.querySelector('details.sw-snapshots'));
  const detail = reviews.querySelector('[aria-label="提案详情"]');
  const cellColors = [...diff.querySelectorAll('tbody tr')].map((change) =>
    [...change.cells].slice(1).map(background));
  const added = hostColor('--dsw-alias-file-diff-added-bg');
  const deleted = hostColor('--dsw-alias-file-diff-deleted-bg');
  return {
    selected: row.backgroundColor,
    selectedToken: hostColor('--dsw-alias-interactive-bg-active'),
    selectionMarker: row.borderInlineStartColor,
    status: background(detail.querySelector('.sw-status')),
    primary: getComputedStyle(detail).color,
    primaryToken: hostColor('--dsw-alias-label-primary'),
    surface: background(detail),
    surfaceToken: hostColor('--dsw-alias-bg-layer-2'),
    focus: { color: row.outlineColor, style: row.outlineStyle, width: row.outlineWidth },
    focusToken: hostColor('--dsw-alias-state-business-primary'),
    focusWidth: getComputedStyle(document.documentElement).getPropertyValue('--dsw-focus-ring-width').trim(),
    headerBackground: background(diff.querySelector('thead')),
    headerToken: hostColor('--dsw-alias-bg-module-platform'),
    cellBorderBottom: border(diff.querySelector('tbody td')),
    snapshotBorder: snapshot.borderTopWidth,
    snapshotPadding: snapshot.paddingTop,
    cellColors,
    added,
    deleted,
  };
}

test('the full-page workbench follows the DSH theme beside the native session', { timeout: 150_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const catalogRoot = join(home, 'isolated-catalog');
  const store = new KnowledgeStore(catalogRoot);
  store.create('field', { schema_version: '4.1', id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' });
  const asset = {
    schema_version: '4.1', id: 'analytics.orders', kind: 'table', database: 'analytics',
    table_name: 'orders', source_system: 'mysql', description: 'Legacy order description',
    columns: [
      { name: 'id', data_type: 'bigint', field_id: '01K00000000000000000000001', notes: 'Old column note' },
      { name: 'parent_id', data_type: 'bigint', field_id: '01K00000000000000000000001', nullable: true },
    ],
  };
  store.create('asset', asset);
  const model = await proposalModel(t, {
    'submit-update': {
      asset_id: asset.id, proposal: {
        description: null, usage_notes: ['Use for order counts'], columns: [
          { ...asset.columns[0], notes: 'Verified column note' },
          { ...asset.columns[1], nullable: false },
        ],
      },
      rationale: 'Original evidence', evidence: [{ source: 'ddl', locator: 'orders.sql#L1' }],
    },
  }, 'submit_asset_update');
  const environment = {
    SEMANTIC_CATALOG_ROOT: catalogRoot, DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'semantic-browser-test-key',
  };
  const host = start(0, environment);
  const url = await host.ready;
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  try {
    const page = await browser.newPage({ locale: 'en-US', colorScheme: 'light', viewport: { width: 1600, height: 1000 } });
    await page.goto(url.href);
    await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue', exact: true }).click();
    await dismissSignIn(page);
    await page.getByRole('button', { name: 'New session', exact: true }).last().click();
    const input = page.locator('[data-composer-input][contenteditable="true"]').first();
    await input.fill('submit-update');
    await input.press('Enter');
    await page.getByText('Synthetic model turn finished.', { exact: true }).nth(0).waitFor();
    assert.equal(store.listAssetUpdates().length, 1);

    const navigation = page.getByRole('navigation', { name: '语义工作台导航' });
    await navigation.getByRole('button', { name: '资产审批', exact: true }).click();
    const reviews = page.getByRole('region', { name: '资产审批' });
    const detail = reviews.getByRole('region', { name: '提案详情' });
    const proposal = reviews.getByRole('button', { name: /analytics\.orders.*待审/u });
    await proposal.click();
    const diff = detail.getByRole('region', { name: '资产前后差异' });
    await diff.getByRole('row').filter({ hasText: 'description' }).waitFor();
    const chat = page.getByRole('complementary', { name: 'DSH 会话' });
    const reply = chat.getByText('Synthetic model turn finished.', { exact: true });
    const nativeNewSession = page.locator('.sw-native-sidebar')
      .getByRole('button', { name: 'New session', exact: true }).filter({ hasText: 'New Session' });
    const selector = reviews.getByRole('combobox', { name: '审批状态' });

    // The side-by-side track still fits with a 400px center at 800px.
    await page.setViewportSize({ width: 800, height: 900 });
    await page.locator('.sw-frame[data-narrow]').waitFor();
    const narrowCenter = await page.getByRole('main', { name: '语义工作区' }).boundingBox();
    const narrowChat = await chat.boundingBox();
    assert(narrowCenter.width >= 400);
    assert(narrowChat.width >= 300);
    assert(narrowCenter.x + narrowCenter.width <= narrowChat.x + 1);
    await reply.waitFor();
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.locator('.sw-frame:not([data-narrow])').waitFor();

    // The full-page entry injects the shared content and its shell styles once.
    const shared = page.locator('style[data-semantic-workbench-style]');
    assert.equal(await shared.count(), 1);
    assert.equal(await shared.textContent(), sharedStylesheet);
    assert.equal(await page.locator('style[data-semantic-workbench-shell-style]').count(), 1);

    const evidenceDir = process.env.SEMANTIC_VISUAL_EVIDENCE_DIR;
    if (evidenceDir) await mkdir(evidenceDir, { recursive: true });
    const palettes = [];
    for (const scheme of ['Light', 'Dark']) {
      await chooseTheme(page, scheme);
      await reply.waitFor();
      assert.equal(await chat.evaluate((element) => getComputedStyle(element).colorScheme), scheme.toLowerCase());
      assert.equal(await chat.evaluate((element) => getComputedStyle(element).getPropertyValue('--sw-selected').trim()), '');
      await nativeNewSession.focus();
      await assertNativeStyles(nativeNewSession);
      await input.focus();
      await assertNativeStyles(input);
      assert.equal(await reviews.evaluate((element) => getComputedStyle(element).fontSize),
        await page.locator('body').evaluate((element) => getComputedStyle(element).getPropertyValue('--dsh-content-font-size').trim()));

      await selector.focus();
      await page.keyboard.press('Tab');
      assert.equal(await proposal.evaluate((element) => element.matches(':focus-visible')), true);
      assert.equal(await proposal.getAttribute('aria-pressed'), 'true');
      await proposal.getByText('已选', { exact: true }).waitFor({ timeout: 3_000 });
      await diff.getByRole('rowheader', { name: '描述 删除' }).waitFor();
      await diff.getByRole('rowheader', { name: '使用说明 新增' }).waitFor();
      await diff.getByRole('rowheader', { name: '字段列表 · id · 本表说明 修改' }).waitFor();

      const visuals = await reviews.evaluate(readVisuals);
      palettes.push(visuals);
      assert.equal(visuals.primary, visuals.primaryToken);
      assert.equal(visuals.surface, visuals.surfaceToken);
      assert.equal(visuals.selected, visuals.selectedToken);
      assert.notEqual(visuals.selectionMarker, visuals.focusToken);
      assert.deepEqual(visuals.focus, { color: visuals.focusToken, style: 'solid', width: visuals.focusWidth });
      assert.equal(visuals.headerBackground, visuals.headerToken);
      assert.equal(visuals.cellBorderBottom, '1px');
      assert.equal(visuals.snapshotBorder, '1px');
      assert.equal(visuals.snapshotPadding, '8px');
      await detail.getByText('待审', { exact: true }).waitFor();
      assert(visuals.cellColors.some(([before, after]) => before === visuals.deleted && after === visuals.added));
      assert(visuals.cellColors.some(([before, after]) => before === visuals.deleted && after === 'rgba(0, 0, 0, 0)'));
      assert(visuals.cellColors.some(([before, after]) => before === 'rgba(0, 0, 0, 0)' && after === visuals.added));
      assert(![visuals.deleted, visuals.added].includes(visuals.selected));
      if (evidenceDir) await page.screenshot({ path: join(evidenceDir, `workbench-${scheme.toLowerCase()}.png`) });
    }
    assert.notEqual(palettes[0].primary, palettes[1].primary);
    assert.notEqual(palettes[0].added, palettes[1].added);
    assert.notEqual(palettes[0].deleted, palettes[1].deleted);

    await detail.getByRole('button', { name: '批准更新', exact: true }).click();
    await detail.getByRole('button', { name: '确认批准', exact: true }).click();
    const approved = detail.getByText('已批准', { exact: true });
    await approved.waitFor();
    const approvedBackground = () => approved.evaluate((element) => getComputedStyle(element).backgroundColor);
    assert.notEqual(await approvedBackground(), palettes[1].status);
    await chooseTheme(page, 'Light');
    assert.notEqual(await approvedBackground(), palettes[0].status);
    await reply.waitFor();

    const sidebar = page.getByRole('separator', { name: '调整侧栏宽度' });
    const right = page.getByRole('separator', { name: '调整会话栏宽度' });
    const size = async (handle) => Number(await handle.getAttribute('aria-valuenow'));
    const initialSidebar = await size(sidebar);
    const initialRight = await size(right);
    await dragBoundary(page, sidebar, 40);
    assert.equal(await size(sidebar), initialSidebar + 40);
    await dragBoundary(page, right, -50);
    assert.equal(await size(right), initialRight + 50);
    await right.press('ArrowLeft');
    assert((await size(right)) > initialRight + 50);
    assert.equal(await right.evaluate((element) => element === document.activeElement), true);
    const savedRight = await size(right);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('button', { name: '收起会话', exact: true }).click();
    assert.equal(await page.locator('.sw-content').evaluate((element) => getComputedStyle(element).transitionProperty), 'none');
    await page.getByRole('button', { name: '展开会话', exact: true }).click();
    assert.equal((await chat.boundingBox()).width, savedRight);
    await page.setViewportSize({ width: 1100, height: 900 });
    await right.locator('xpath=self::*[@aria-valuenow="380"]').waitFor();
    assert.equal((await page.getByRole('main', { name: '语义工作区' }).boundingBox()).width, 400);
    assert.equal((await chat.boundingBox()).width, 380);
    await right.click();
    await right.press('End');
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.reload();
    await reply.waitFor();
    assert.equal(await size(sidebar), initialSidebar + 40);
    assert.equal(await size(right), savedRight);

    const borderWidth = () => page.locator('.sw-sidebar').evaluate((element) => getComputedStyle(element).borderInlineEndWidth);
    assert.equal(await borderWidth(), '1px');
    const nativeToggle = page.locator('.sw-native-sidebar [data-sidebar-toggle]');
    await nativeToggle.click();
    await page.locator('.sw-frame[data-sidebar-collapsed]').waitFor();
    assert.equal(await borderWidth(), '0px');
    await nativeToggle.click();
    await sidebar.waitFor();
    assert.equal(await borderWidth(), '1px');
    assert.equal(await size(sidebar), initialSidebar + 40);
    assert.equal(await navigation.evaluate((element) => getComputedStyle(element).borderBottomWidth), '0px');
    assert.equal(await navigation.locator('button > svg').count(), 3);

    await page.setViewportSize({ width: 1200, height: 900 });
    await chat.getByRole('button', { name: 'Open right sidebar', exact: true }).click();
    const dock = page.locator('.sw-rightbar');
    await dock.getByRole('button', { name: 'Collapse right sidebar', exact: true }).waitFor();
    assert((await page.getByRole('main', { name: '语义工作区' }).boundingBox()).width >= 400);
    await reviews.getByRole('heading', { name: '资产审批' }).waitFor();
    await dock.getByRole('button', { name: 'Collapse right sidebar', exact: true }).click();

    await page.setViewportSize({ width: 390, height: 850 });
    const trigger = page.getByRole('button', { name: '导航', exact: true });
    const mask = page.locator('.sw-drawer-mask');
    await trigger.click();
    await mask.waitFor();
    const drawer = page.getByRole('dialog', { name: '工作台侧栏' });
    await drawer.waitFor();
    assert.equal(await drawer.evaluate((element) => element.contains(document.activeElement)), true);
    if (evidenceDir) await page.screenshot({ path: join(evidenceDir, 'workbench-narrow-drawer.png') });
    await page.keyboard.press('Escape');
    await mask.waitFor({ state: 'hidden' });
    assert.equal(await trigger.evaluate((element) => element === document.activeElement), true);
    await trigger.click();
    await mask.click({ position: { x: 380, y: 400 } });
    await mask.waitFor({ state: 'hidden' });
    assert.equal(await trigger.evaluate((element) => element === document.activeElement), true);

    await trigger.click();
    await navigation.getByRole('button', { name: '资产审批', exact: true }).click();
    await drawer.waitFor({ state: 'hidden' });
    await diff.getByRole('row').filter({ hasText: 'parent_id' }).waitFor();
    assert.equal((await page.getByRole('main', { name: '语义工作区' }).boundingBox()).width, 390);
    if (evidenceDir) await page.screenshot({ path: join(evidenceDir, 'workbench-narrow-review.png') });
    await page.getByRole('button', { name: '展开会话', exact: true }).click();
    await reply.waitFor();
    await trigger.click();
    await navigation.getByRole('button', { name: '资产目录', exact: true }).click();
    const directory = page.getByRole('region', { name: '资产目录' });
    await directory.getByRole('button', { name: /analytics\.orders/u }).click();
    await directory.getByRole('button', { name: '编辑资产', exact: true }).click();
    const description = directory.getByRole('textbox', { name: '描述', exact: true });
    await description.fill('Draft description');
    await trigger.click();
    await navigation.getByRole('button', { name: '资产审批', exact: true }).click();
    await diff.getByRole('row').filter({ hasText: 'parent_id' }).waitFor();
    await trigger.click();
    await navigation.getByRole('button', { name: '资产目录', exact: true }).click();
    assert.equal(await description.inputValue(), 'Draft description');
    if (evidenceDir) await page.screenshot({ path: join(evidenceDir, 'workbench-narrow-asset.png') });
    const catalogRoute = '**/api/semantic-workbench.assets';
    await page.route(catalogRoute, (route) => route.fulfill({ status: 503 }));
    await directory.getByRole('button', { name: '刷新资产列表', exact: true }).click();
    await directory.getByRole('alert').filter({ hasText: '无法读取资产目录' }).waitFor();
    await description.fill('Draft retained during a list error');
    await page.unroute(catalogRoute);
    await directory.getByRole('button', { name: '重试读取资产', exact: true }).click();
    await directory.getByRole('button', { name: /analytics\.orders/u }).waitFor();
    assert.equal(await description.inputValue(), 'Draft retained during a list error');

    // Keep the locked host running and omit only its conversation slot entry.
    const batch = await page.evaluate(() => new URL(window.__DSH_BOOT__.batches
      .find(({ entries }) => entries.includes('@deepseek-ai/dsh-client-ui-conversation')).url, document.baseURI).href);
    await page.route(batch, async (route) => {
      const response = await route.fetch();
      const script = await response.text();
      const registration = 'name:`main`,key:`conversation`';
      assert.equal(script.split(registration).length, 2);
      await route.fulfill({ response, body: script.replace(registration, 'name:`main`,key:`test-unavailable-conversation`') });
    });
    await page.getByRole('button', { name: '展开会话', exact: true }).click();
    await page.reload();
    await chat.getByText('原生会话暂不可用。', { exact: true }).waitFor();
    await directory.getByRole('heading', { name: '资产目录' }).waitFor();
    await trigger.click();
    await navigation.getByRole('button', { name: '资产审批', exact: true }).click();
    await reviews.getByRole('heading', { name: '资产审批' }).waitFor();
    await trigger.click();
    await chooseTheme(page, 'Dark');
  } finally {
    await browser.close();
  }
});
