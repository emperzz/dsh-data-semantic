import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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

/** Reads the workbench visuals a shared element resolves to inside its own host. */
function readSharedVisuals(root) {
  const diff = document.createElement('section');
  diff.className = 'sw-diff';
  diff.innerHTML = '<table><thead><tr><th scope="col">维度</th></tr></thead><tbody><tr><td>值</td></tr></tbody></table>';
  const snapshots = document.createElement('details');
  snapshots.className = 'sw-snapshots';
  snapshots.innerHTML = '<summary>快照</summary>';
  const surface = document.createElement('div');
  surface.style.background = 'var(--sw-surface)';
  root.append(diff, snapshots, surface);
  const result = {
    headerBackground: getComputedStyle(diff.querySelector('thead')).backgroundColor,
    surfaceBackground: getComputedStyle(surface).backgroundColor,
    cellBorderBottom: getComputedStyle(diff.querySelector('tbody td')).borderBottomWidth,
    cellBorderColor: getComputedStyle(diff.querySelector('tbody td')).borderBottomColor,
    snapshotBorder: getComputedStyle(snapshots).borderTopWidth,
    snapshotPadding: getComputedStyle(snapshots).paddingTop,
    borderToken: getComputedStyle(root).getPropertyValue('--sw-border').trim(),
    accentToken: getComputedStyle(root).getPropertyValue('--sw-accent').trim(),
  };
  diff.remove();
  snapshots.remove();
  surface.remove();
  return result;
}

test('the standard DSH Web panel carries the shared workbench stylesheet', { timeout: 150_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const catalogRoot = join(home, 'isolated-catalog');
  const store = new KnowledgeStore(catalogRoot);
  store.create('field', { schema_version: '4.1', id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' });
  store.create('asset', {
    schema_version: '4.1', id: 'analytics.orders', kind: 'table', database: 'analytics',
    table_name: 'orders', source_system: 'mysql', columns: [{ name: 'id', data_type: 'bigint', field_id: '01K00000000000000000000001' }],
  });
  const host = start(0, { SEMANTIC_CATALOG_ROOT: catalogRoot }, { profile: 'semantic-workbench-panel' });
  const url = await host.ready;
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1500, height: 960 } });
    await page.goto(url.href);
    await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue', exact: true }).click();
    await dismissSignIn(page);

    const installed = await page.evaluate(() => window.__DSH_BOOT__.entries.map(({ id }) => id));
    assert.ok(installed.includes('dsh-semantic-plugin'));
    assert.ok(!installed.includes('dsh-semantic-fullpage'));

    await page.getByRole('button', { name: '语义工作台', exact: true }).click();
    const panel = page.getByRole('region', { name: '语义工作台' });
    await panel.getByText('语义服务已就绪', { exact: true }).waitFor();

    // The panel owns the shared workbench stylesheet, independent of the full-page bundle.
    const shared = page.locator('style[data-semantic-workbench-style]');
    assert.equal(await shared.count(), 1);
    assert.equal(await shared.textContent(), sharedStylesheet);
    assert.equal(await page.locator('style[data-semantic-workbench-shell-style]').count(), 0);

    // The shared classes and their variables resolve inside the panel.
    const visuals = await panel.evaluate(readSharedVisuals);
    assert.notEqual(visuals.borderToken, '');
    assert.equal(visuals.headerBackground, visuals.surfaceBackground);
    assert.equal(visuals.cellBorderBottom, '1px');
    assert.equal(visuals.snapshotBorder, '1px');
    assert.equal(visuals.snapshotPadding, '8px');
  } finally {
    await browser.close();
  }
});

test('the full-page workbench keeps its diff and snapshot presentation after the split', { timeout: 150_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const catalogRoot = join(home, 'isolated-catalog');
  const store = new KnowledgeStore(catalogRoot);
  store.create('field', { schema_version: '4.1', id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' });
  const asset = {
    schema_version: '4.1', id: 'analytics.orders', kind: 'table', database: 'analytics',
    table_name: 'orders', source_system: 'mysql', columns: [{ name: 'id', data_type: 'bigint', field_id: '01K00000000000000000000001' }],
  };
  store.create('asset', asset);
  const model = await proposalModel(t, {
    'submit-update': {
      asset_id: asset.id, proposal: { description: 'Verified asset description' },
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
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1500, height: 960 } });
    await page.goto(url.href);
    await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue', exact: true }).click();
    await dismissSignIn(page);
    await page.getByRole('button', { name: 'New session', exact: true }).last().click();
    const input = page.locator('[data-composer-input][contenteditable="true"]').first();
    await input.fill('submit-update');
    await input.press('Enter');
    await page.getByText('Synthetic model turn finished.', { exact: true }).nth(0).waitFor();
    assert.equal(store.listAssetUpdates().length, 1);

    await page.getByRole('button', { name: '收起会话', exact: true }).click();
    const navigation = page.getByRole('navigation', { name: '语义工作台导航' });
    await navigation.getByRole('button', { name: '资产审批', exact: true }).click();
    const reviews = page.getByRole('region', { name: '资产审批' });
    const detail = reviews.getByRole('region', { name: '提案详情' });
    await reviews.getByRole('button', { name: /analytics\.orders.*待审/u }).click();
    const diff = detail.getByRole('region', { name: '资产前后差异' });
    await diff.getByRole('row').filter({ hasText: 'description' }).waitFor();
    await detail.getByText('审阅基线、提交补丁与完整候选', { exact: true }).click();

    // Both entries inject the same shared stylesheet and only the shell adds its own.
    const shared = page.locator('style[data-semantic-workbench-style]');
    assert.equal(await shared.count(), 1);
    assert.equal(await shared.textContent(), sharedStylesheet);
    assert.equal(await page.locator('style[data-semantic-workbench-shell-style]').count(), 1);

    const visuals = await diff.evaluate(readSharedVisuals);
    assert.notEqual(visuals.borderToken, '');
    assert.equal(visuals.accentToken, '#176960');
    assert.equal(visuals.headerBackground, visuals.surfaceBackground);
    assert.equal(visuals.cellBorderBottom, '1px');
    assert.equal(visuals.snapshotBorder, '1px');
    assert.equal(visuals.snapshotPadding, '8px');
    const snapshot = detail.locator('details.sw-snapshots');
    assert.equal(await snapshot.count(), 1);
    assert.equal(await snapshot.evaluate((element) => getComputedStyle(element).borderTopWidth), '1px');

    // The dark scheme keeps the shared tokens and the diff presentation.
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.getByRole('button', { name: 'Dark', exact: true }).click();
    await page.locator('body[data-ds-dark-theme]').waitFor();
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    const dark = await diff.evaluate(readSharedVisuals);
    assert.equal(dark.accentToken, '#73cdbf');
    assert.equal(dark.headerBackground, dark.surfaceBackground);
    assert.equal(dark.cellBorderBottom, '1px');
    assert.equal(dark.snapshotBorder, '1px');
  } finally {
    await browser.close();
  }
});
