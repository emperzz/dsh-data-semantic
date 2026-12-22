import assert from 'node:assert/strict';
import { readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { generateUlid, KnowledgeStore, validateCatalog } from 'dsh-semantic-core';
import { parse, stringify } from 'yaml';
import { hostFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';
import { seedDocument } from './support/seed-document.mjs';
import { isAssetCreation } from '../packages/semantic-core/src/changes/asset-creation.ts';
import { isMetricProposal } from '../packages/semantic-core/src/changes/metric-proposal.ts';
import { backToChanges, changeAction, currentSession } from './support/workbench.mjs';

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
