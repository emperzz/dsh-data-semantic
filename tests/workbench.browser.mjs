import assert from 'node:assert/strict';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { KnowledgeStore, validateCatalog } from 'dsh-semantic-core';
import { parse, stringify } from 'yaml';
import { hostFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';

test('DSH reviews a refreshed asset proposal after an audited human edit', { timeout: 150_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const catalogRoot = join(home, 'isolated-catalog');
  const store = new KnowledgeStore(catalogRoot);
  const field = { schema_version: '4.1', id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
  const asset = {
    schema_version: '4.1', id: 'analytics.orders', kind: 'table', database: 'analytics',
    table_name: 'orders', source_system: 'mysql', columns: [{ name: 'id', data_type: 'bigint', field_id: field.id }],
  };
  store.create('field', field);
  store.create('asset', asset);
  const updated = { ...asset, display_name: 'Audited human title' };
  const proposal = { description: 'Verified asset description' };
  const model = await proposalModel(t, {
    'submit-first-update': { asset_id: asset.id, proposal, rationale: 'Original evidence', evidence: [{ source: 'ddl', locator: 'orders.sql#L1' }] },
    'submit-fresh-update': { asset_id: asset.id, proposal, rationale: 'Refreshed evidence' },
  }, 'submit_asset_update');
  const environment = {
    SEMANTIC_CATALOG_ROOT: catalogRoot, DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'semantic-browser-test-key',
  };
  const host = start(0, environment);
  const url = await host.ready;
  const endpoint = new URL('api/semantic-workbench.asset-edits', url);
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
    const turnFinished = page.getByText('Synthetic model turn finished.', { exact: true });
    const openWorkbench = page.getByRole('button', { name: '语义工作台', exact: true });
    const back = page.getByRole('button', { name: '返回会话', exact: true });
    const reviews = page.getByRole('region', { name: '资产更新审阅' });
    const detail = reviews.getByRole('region', { name: '提案详情' });
    const editor = page.getByRole('region', { name: '人工编辑资产' });
    const assetChoice = editor.getByLabel('选择资产');
    const decisions = (name) => detail.getByRole('button', { name, exact: true });

    await input.fill('submit-first-update');
    await input.press('Enter');
    await turnFinished.nth(0).waitFor();
    const [original] = store.listAssetUpdates();
    assert.ok(original, JSON.stringify({ turns: model.turns, results: model.results, errors: model.errors }));
    assert.equal(original.dsh_session_id, session.slice('session:'.length));
    assert.deepEqual(store.get('asset', asset.id), asset);
    await openWorkbench.click();
    await reviews.getByRole('button', { name: /analytics\.orders.*待审/u }).click();
    await detail.getByText('Original evidence', { exact: true }).waitFor();
    await detail.getByText('orders.sql#L1', { exact: true }).waitFor();
    const originalBase = await detail.getByRole('region', { name: '审阅基线' }).locator('pre').textContent();
    assert.deepEqual(JSON.parse(originalBase), asset);

    await assetChoice.selectOption(asset.id);
    await editor.getByLabel('资产定义（JSON）').fill(JSON.stringify(updated, null, 2));
    await editor.getByLabel('编辑说明（可选）').fill('确认展示名称');
    await editor.getByRole('button', { name: '保存资产' }).click();
    await editor.getByText('资产已保存。', { exact: true }).waitFor();
    await editor.getByText('确认展示名称', { exact: true }).waitFor();
    const [manual] = store.listAssetEdits(asset.id);
    assert.equal(manual.proposer, 'dsh-owner');
    assert.deepEqual(manual.apply.before, asset);
    assert.deepEqual(manual.apply.after, updated);
    // Reopen the durable state left by an interruption after the document was published.
    const manualPath = join(catalogRoot, 'changes', manual.id + '.yaml');
    await writeFile(manualPath, stringify({ ...manual, status: 'applying' }, { aliasDuplicateObjects: false }));
    await editor.getByRole('button', { name: '重新读取资产', exact: true }).click();
    await editor.getByRole('button', { name: '继续保存', exact: true }).click();
    await editor.getByText('资产编辑已结算。', { exact: true }).waitFor();
    assert.deepEqual(store.listAssetEdits(asset.id), [manual]);

    await decisions('批准更新').click();
    await decisions('确认批准').click();
    await detail.getByRole('alert').filter({ hasText: 'editing baseline' }).waitFor();
    assert.deepEqual(store.getAssetUpdate(original.id), original);
    await decisions('取消').click();
    await decisions('拒绝提案').click();
    await decisions('确认拒绝').click();
    await detail.getByText('已拒绝', { exact: true }).waitFor();

    await back.click();
    await back.waitFor({ state: 'hidden' });
    assert.equal(await selectedSession.getAttribute('data-row-key'), session);
    await input.fill('submit-fresh-update');
    await input.press('Enter');
    await turnFinished.nth(1).waitFor();
    await openWorkbench.click();
    await reviews.getByRole('button', { name: /analytics\.orders.*待审/u }).click();
    await detail.getByText('Refreshed evidence', { exact: true }).waitFor();
    const candidate = await detail.getByRole('region', { name: '更新后资产候选' }).locator('pre').textContent();
    assert.deepEqual(JSON.parse(candidate), { ...updated, ...proposal });
    await decisions('批准更新').click();
    await detail.getByLabel('审阅意见（可选）').fill('按人工编辑后的基线批准');
    await decisions('确认批准').click();
    await detail.getByText('已批准', { exact: true }).waitFor();

    await back.click();
    await back.waitFor({ state: 'hidden' });
    assert.equal(await selectedSession.getAttribute('data-row-key'), session);
    assert.equal((await host.stop()).code, 130);
    const restarted = start(Number(url.port), environment);
    await page.goto((await restarted.ready).href);
    await openWorkbench.click();
    await reviews.getByRole('button', { name: /analytics\.orders.*已批准/u }).click();
    await detail.getByText('按人工编辑后的基线批准', { exact: true }).waitFor();
    await assetChoice.selectOption(asset.id);
    await editor.getByText('确认展示名称', { exact: true }).waitFor();
    assert.equal(store.listAssetUpdates().length, 2);
    const applied = store.listAssetUpdates().find(({ status }) => status === 'applied');
    assert.deepEqual(applied.apply.before, updated);
    assert.deepEqual(applied.apply.after, { ...updated, ...proposal });
    const approvalsFile = join(catalogRoot, 'changes', applied.id + '.yaml');
    const [assetFile] = await readdir(join(catalogRoot, 'assets'));
    const assetPath = join(catalogRoot, 'assets', assetFile);
    const published = await readFile(assetPath);
    await writeFile(approvalsFile, stringify({ ...applied, status: 'applying' }, { aliasDuplicateObjects: false }));
    await reviews.getByRole('button', { name: '刷新提案', exact: true }).click();
    await decisions('继续批准').click();
    await decisions('确认批准').click();
    await detail.getByText('已批准', { exact: true }).waitFor();
    assert.deepEqual(store.getAssetUpdate(applied.id), applied);
    assert.deepEqual(await readFile(assetPath), published);
    assert.equal((await readdir(join(catalogRoot, 'changes'))).filter((name) => name.endsWith('.yaml')).length, 3);
    assert.equal(store.listAssetEdits(asset.id).length, 1);
    assert.equal(validateCatalog(catalogRoot).ok, true);
    assert.deepEqual(model.errors, []);
    assert.equal(model.results.filter(({ is_error }) => is_error !== true).length, 2);
  } finally {
    await browser.close();
  }
});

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

test('real DSH tools submit metric creation and update for workbench review', { timeout: 150_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const catalogRoot = join(home, 'isolated-catalog');
  const store = new KnowledgeStore(catalogRoot);
  const calculation = { type: 'aggregate', expression: { function_id: 'count_rows', operands: [] } };
  const baseline = {
    schema_version: '3.0', id: '01K00000000000000000000001', name: 'Order count',
    description: 'Old description', type: 'atomic', calculation,
  };
  const unrelated = { ...baseline, id: '01K00000000000000000000002', name: 'Return count' };
  const candidate = {
    schema_version: '3.0', id: '01K00000000000000000000003',
    name: 'Invoice count', type: 'atomic', calculation,
  };
  const recoveryCandidate = { ...candidate, id: '01K00000000000000000000004', name: 'Shipment count' };
  store.create('metric', baseline);
  store.create('metric', unrelated);
  const proposals = {
    'create-metric': {
      operation: 'create', metric: candidate, rationale: 'Count invoices',
      evidence: [{ source: 'documentation', locator: 'invoices.md' }],
    },
    'update-metric': {
      operation: 'update', metric_id: baseline.id, proposal: { description: 'Count all orders' },
      rationale: 'Clarify the definition', evidence: [{ source: 'data_owner', locator: 'orders-team' }],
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
    const selected = page.locator('[data-row-key^="session:"][aria-selected="true"]');
    const session = await selected.getAttribute('data-row-key');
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
    assert.equal(store.listMetricProposals().length, 4);
    assert.ok(store.listMetricProposals().every(({ status, dsh_session_id }) =>
      status === 'pending' && dsh_session_id === session.slice('session:'.length)));
    assert.equal(store.get('metric', candidate.id), undefined);
    assert.deepEqual(store.get('metric', baseline.id), baseline);

    const openWorkbench = () => page.getByRole('button', { name: '语义工作台', exact: true }).click();
    const panel = page.getByRole('region', { name: '指标提案审阅' });
    const detail = panel.getByRole('region', { name: '提案详情' });
    const openDetail = (id) => panel.getByRole('button', { name: new RegExp(id, 'u') }).click();
    const readDocument = async (label) => JSON.parse(await detail.getByRole('region', { name: label }).locator('pre').textContent());
    const decide = async (action, note, confirm, status) => {
      await detail.getByRole('button', { name: action, exact: true }).click();
      await detail.getByLabel('审阅意见（可选）').fill(note);
      await detail.getByRole('button', { name: confirm, exact: true }).click();
      await detail.getByText(status, { exact: true }).waitFor();
    };
    await openWorkbench();
    await openDetail(candidate.id);
    await detail.getByText('invoices.md', { exact: true }).waitFor();
    await detail.getByText(session.slice('session:'.length), { exact: true }).waitFor();
    assert.deepEqual(await readDocument('新增指标候选'), candidate);
    await decide('批准创建', '已核对发票口径', '确认批准', '已批准');
    await openDetail(baseline.id);
    await detail.getByText('Clarify the definition', { exact: true }).waitFor();
    const updated = { ...baseline, description: 'Count all orders' };
    assert.deepEqual(await readDocument('审阅基线'), baseline);
    assert.deepEqual(await readDocument('提交的更新'), { description: 'Count all orders' });
    assert.deepEqual(await readDocument('更新后指标候选'), updated);
    await decide('批准更新', '已核对订单口径', '确认批准', '已批准');
    await openDetail(unrelated.id);
    const manual = { ...unrelated, description: 'Manually verified' };
    store.replace('metric', unrelated.id, manual);
    await detail.getByRole('button', { name: '批准更新', exact: true }).click();
    await detail.getByRole('button', { name: '确认批准', exact: true }).click();
    await detail.getByRole('alert').filter({ hasText: 'does not match the reviewed baseline' }).waitFor();
    await detail.getByRole('button', { name: '取消', exact: true }).click();
    await decide('拒绝提案', '退货口径待确认', '确认拒绝', '已拒绝');

    // Simulate the persisted-intent boundary produced by an interrupted approval.
    const pending = store.listMetricProposals().find(({ document }) => document.id === recoveryCandidate.id);
    assert.ok(pending);
    const firstReview = { by: 'dsh-owner', at: pending.created_at, outcome: 'approved', note: '发运口径已审阅' };
    const applying = {
      ...pending, status: 'applying', review: firstReview, apply: { at: firstReview.at, after: recoveryCandidate },
    };
    await writeFile(join(catalogRoot, 'changes', pending.id + '.yaml'), stringify(applying, { aliasDuplicateObjects: false }));
    await panel.getByRole('button', { name: '刷新提案', exact: true }).click();
    await openDetail(recoveryCandidate.id);
    await detail.getByRole('button', { name: '继续批准', exact: true }).click();
    await detail.getByRole('button', { name: '确认批准', exact: true }).click();
    await detail.getByText('已批准', { exact: true }).waitFor();
    await detail.getByText(firstReview.note, { exact: true }).waitFor();

    const back = page.getByRole('button', { name: '返回会话', exact: true });
    await back.click();
    await back.waitFor({ state: 'hidden' });
    assert.equal(await selected.getAttribute('data-row-key'), session);

    assert.equal((await host.stop()).code, 130);
    const restarted = start(Number(url.port), environment);
    await page.goto((await restarted.ready).href);
    await openWorkbench();
    await openDetail(baseline.id);
    await detail.getByText('已核对订单口径', { exact: true }).waitFor();
    await openDetail(unrelated.id);
    await detail.getByText('退货口径待确认', { exact: true }).waitFor();
    const records = new Map(store.listMetricProposals().map((record) => [record.document.id, record]));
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
