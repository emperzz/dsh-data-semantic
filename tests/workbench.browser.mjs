import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { KnowledgeStore, validateCatalog } from 'dsh-semantic-core';
import { parse } from 'yaml';
import { hostFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';

test('a fresh DSH session survives workbench status success and failure', { timeout: 120_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const host = start();
  const url = await host.ready;
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  try {
    const page = await browser.newPage({ locale: 'en-US' });
    await page.goto(url.href);

    const welcome = page.getByRole('dialog', { name: 'Preview Notice' });
    await welcome.getByRole('button', { name: 'Continue', exact: true }).click();
    const signIn = page.getByRole('dialog', { name: 'Get started', exact: true });
    await signIn.getByRole('button', { name: 'Add API Key', exact: true }).click();
    const credential = page.getByRole('dialog', { name: 'Add an API key to get started' });
    await credential.getByRole('button', { name: 'Configure later', exact: true }).click();
    await credential.waitFor({ state: 'hidden' });

    const openWorkbench = page.getByRole('button', { name: '语义工作台', exact: true });
    const returnToSession = page.getByRole('button', { name: '返回会话', exact: true });
    const selectedSession = page.locator('[data-row-key^="session:"][aria-selected="true"]');
    await page.getByRole('button', { name: 'New session', exact: true }).last().click();
    const session = await selectedSession.getAttribute('data-row-key');
    assert.match(session, /^session:.+/u);
    assert.ok((await stat(join(home, 'deepseek-harness', 'default-workspace'))).isDirectory());

    const statusRoute = '**/api/semantic-workbench.status';
    const deferred = Promise.withResolvers();
    const waitForStatus = (text) => page.getByRole('status').filter({ hasText: text }).waitFor();
    await page.route(statusRoute, async (route) => {
      await deferred.promise;
      await route.continue();
    });
    try {
      await openWorkbench.click();
      await waitForStatus('正在读取语义服务状态');
      const response = page.waitForResponse((response) => response.url().endsWith('/api/semantic-workbench.status'));
      deferred.resolve();
      const status = await response;
      assert.equal(status.status(), 200);
      assert.deepEqual(await status.json(), { ready: true });
      await waitForStatus('语义服务已就绪');
    } finally {
      deferred.resolve();
    }
    await returnToSession.click();
    await returnToSession.waitFor({ state: 'hidden' });
    assert.equal(await selectedSession.getAttribute('data-row-key'), session);

    await page.unroute(statusRoute);
    await page.route(statusRoute, (route) => route.fulfill({ status: 503 }));
    await openWorkbench.click();
    await waitForStatus('无法读取语义服务状态');
    await returnToSession.click();
    await returnToSession.waitFor({ state: 'hidden' });
    assert.equal(await selectedSession.getAttribute('data-row-key'), session);
  } finally {
    await browser.close();
  }
});

test('two proposals from a real DSH session can be reviewed and queried after restart', { timeout: 150_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const catalogRoot = join(home, 'isolated-catalog');
  const store = new KnowledgeStore(catalogRoot);
  const field = { schema_version: '4.1', id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
  store.create('field', field);
  function candidate(table) {
    return {
      asset: {
        schema_version: '4.1', id: `analytics.${table}`, kind: 'table', database: 'analytics',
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
    await page.goto(url.href);
    await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'New session', exact: true }).last().click();
    const selectedSession = page.locator('[data-row-key^="session:"][aria-selected="true"]');
    const session = await selectedSession.getAttribute('data-row-key');
    assert.match(session, /^session:.+/u);
    const input = page.locator('[data-composer-input][contenteditable="true"]').first();
    for (const [prompt, expected] of [['submit-orders', accepted], ['submit-returns', declined]]) {
      await input.fill(prompt);
      await input.press('Enter');
      await page.getByText('Synthetic model turn finished.', { exact: true }).nth(prompt === 'submit-orders' ? 0 : 1).waitFor();
      const record = store.listAssetCreations().find(({ document }) => document.id === expected.asset.id);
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

    const openWorkbench = () => page.getByRole('button', { name: '语义工作台', exact: true }).click();
    const openDetail = (assetId) => page.getByRole('button', { name: new RegExp(assetId.replace('.', '\\.')) }).click();
    const detail = page.getByRole('region', { name: '提案详情' });
    await openWorkbench();
    await openDetail(accepted.asset.id);
    await detail.getByText(accepted.rationale, { exact: true }).waitFor();
    await detail.getByText(accepted.evidence[0].locator, { exact: true }).waitFor();
    await detail.getByText(session.slice('session:'.length), { exact: true }).waitFor();
    const candidateText = await detail.getByRole('region', { name: '新增资产候选' }).locator('pre').textContent();
    assert.deepEqual(JSON.parse(candidateText), accepted.asset);
    await detail.getByRole('button', { name: '批准创建', exact: true }).click();
    await detail.getByLabel('审阅意见（可选）').fill('DDL 已核对');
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
      assert.equal(await page.getByRole('button', { name: /analytics\.returns/u }).isDisabled(), true);
    } finally {
      release.resolve();
    }
    await detail.getByText('已批准', { exact: true }).waitFor();
    await page.unroute(reviewRoute);

    await openDetail(declined.asset.id);
    await detail.getByText(declined.rationale, { exact: true }).waitFor();
    await detail.getByRole('button', { name: '拒绝提案', exact: true }).click();
    await detail.getByLabel('审阅意见（可选）').fill('暂缓登记');
    await detail.getByRole('button', { name: '确认拒绝', exact: true }).click();
    await detail.getByText('已拒绝', { exact: true }).waitFor();

    const back = page.getByRole('button', { name: '返回会话', exact: true });
    await back.click();
    await back.waitFor({ state: 'hidden' });
    assert.equal(await selectedSession.getAttribute('data-row-key'), session);

    assert.equal((await host.stop()).code, 130);
    const restarted = start(Number(url.port), environment);
    await page.goto((await restarted.ready).href);
    await openWorkbench();
    await openDetail(accepted.asset.id);
    await detail.getByText('已批准', { exact: true }).waitFor();
    await detail.getByText('DDL 已核对', { exact: true }).waitFor();
    await openDetail(declined.asset.id);
    await detail.getByText('已拒绝', { exact: true }).waitFor();
    await detail.getByText('暂缓登记', { exact: true }).waitFor();

    const reopened = new KnowledgeStore(catalogRoot);
    const records = reopened.listAssetCreations();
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
