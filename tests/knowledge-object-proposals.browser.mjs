import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { KnowledgeStore } from 'dsh-semantic-core';
import { hostFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';
import { seedDocument } from './support/seed-document.mjs';

test('locked DSH submits field and domain proposals in one session and reviews stale and fresh domain updates', { timeout: 150_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const catalogRoot = join(home, 'catalog');
  const store = new KnowledgeStore(catalogRoot);
  const field = {
    id: '01K00000000000000000000011', name: 'order_state', semantic_type: 'enum',
    aliases: ['status_code'], enum_values: [{ value: '01', label: 'Pending' }, { value: 1, label: 'Paid' }],
  };
  const related = {
    id: '01K00000000000000000000012', title: '订单支付',
    summary: '交易支付入口', status: 'active', domain: 'commerce', body: '## 支付',
  };
  const card = {
    ...related, id: '01K00000000000000000000013', title: '结算流程', summary: '支付完成后的订单结算',
    tags: ['billing'], related_cards: [related.id], body: '## 范围\n\n订单支付后结算。',
  };
  seedDocument(catalogRoot, 'domain', related);
  const evidence = [{ source: 'documentation', locator: 'settlement.md#范围' },
    { source: 'user', locator: '会话澄清', detail: '只适用于已支付订单' }];
  const updatedBody = card.body + '\n\n结算由账务团队确认。';
  const proposedUpdate = { operation: 'update', domain_id: card.id, proposal: { body: updatedBody }, evidence };
  const model = await proposalModel(t, {
    'create-field': { operation: 'create', field, rationale: '字段记录订单状态' },
    'create-domain': { operation: 'create', domain: card, rationale: '登记订单结算知识', evidence },
    'update-domain': { ...proposedUpdate, rationale: '补充结算交接规则' },
    'refresh-domain': { ...proposedUpdate, rationale: '基于当前卡片重新提交' },
  }, (key) => key === 'create-field' ? 'submit_field_proposal' : 'submit_domain_proposal');
  const host = start(0, {
    SEMANTIC_CATALOG_ROOT: catalogRoot, DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'semantic-browser-test-key',
  });
  const url = await host.ready;
  for (const path of ['knowledge-objects?kind=field', 'knowledge-objects?kind=domain', 'knowledge-objects?kind=metric',
    'domain-proposals', 'field-proposals', 'metric-proposals', 'asset-creations', 'asset-updates', 'asset-edits',
    'asset-bindings', 'assets', 'changes']) {
    assert.equal((await fetch(new URL('api/semantic-workbench.' + path, url))).status, 401);
  }
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  try {
    const page = await browser.newPage({ colorScheme: 'light', locale: 'en-US', timezoneId: 'Asia/Shanghai',
      viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(12_000);
    await page.goto(url.href);
    await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'New session', exact: true }).last().click();
    const readSession = () => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
    const session = await readSession();
    const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
    const expand = page.getByRole('button', { name: '展开会话', exact: true });
    const collapse = page.getByRole('button', { name: '收起会话', exact: true });
    const finished = page.getByText('Synthetic model turn finished.', { exact: true });
    const workbench = page.getByRole('navigation', { name: '语义工作台导航' });
    const changes = page.getByRole('region', { name: '变更', exact: true });
    const detail = changes.getByRole('region', { name: '提案详情', exact: true });
    let turn = 0;
    async function send(key) {
      if (await expand.isVisible()) await expand.click();
      await composer.fill(key);
      await composer.press('Enter');
      await finished.nth(turn++).waitFor();
      await collapse.click();
    }
    async function openProposal(objectId) {
      await workbench.getByRole('button', { name: '变更', exact: true }).click();
      if (await detail.isVisible()) await detail.getByRole('button', { name: '返回变更列表' }).click();
      await changes.getByRole('button', { name: '刷新', exact: true }).click();
      await changes.getByRole('button', { name: `审核 ${objectId}`, exact: true }).click();
    }
    async function approve(operation) {
      await detail.getByRole('button', { name: operation, exact: true }).click();
      await detail.getByRole('button', { name: '确认批准', exact: true }).click();
    }

    await send('create-field');
    await openProposal(field.id);
    await approve('批准创建');
    await detail.getByText('已批准', { exact: true }).waitFor();
    assert.deepEqual(store.get('field', field.id), { ...field,
      enum_values: [{ value: '01', label: 'Pending' }, { value: '1', label: 'Paid' }] });

    await send('create-domain');
    await openProposal(card.id);
    await detail.getByText('settlement.md#范围', { exact: true }).waitFor();
    await detail.getByText('user', { exact: true }).waitFor();
    await approve('批准创建');
    await detail.getByText('已批准', { exact: true }).waitFor();
    assert.deepEqual(store.get('domain', card.id), card);
    assert.deepEqual(store.listWorkbenchChanges().find((record) => record.document.id === card.id).evidence, evidence);

    await send('update-domain');
    await openProposal(card.id);
    await detail.getByText('补充结算交接规则', { exact: true }).waitFor();
    const original = store.listWorkbenchChanges().find((record) => record.rationale === '补充结算交接规则');
    assert.equal(original.dsh_session_id, session);
    assert.deepEqual(original.proposal_base, card);
    const evidencePath = process.env.SEMANTIC_KNOWLEDGE_EVIDENCE_DIR;
    if (evidencePath) {
      await mkdir(evidencePath, { recursive: true });
      await page.screenshot({ path: join(evidencePath, 'dsh-domain-proposal.png'), animations: 'disabled' });
    }

    const domainTab = workbench.getByRole('button', { name: '领域知识', exact: true });
    await domainTab.click();
    await page.getByRole('table', { name: '领域卡列表' }).getByRole('button', { name: card.title, exact: true }).click();
    const inspector = page.getByRole('region', { name: '领域卡详情' });
    await inspector.getByRole('heading', { name: card.title }).waitFor();
    assert.equal(await inspector.getByText('负责人', { exact: true }).count(), 0);
    await inspector.getByRole('button', { name: '编辑领域卡', exact: true }).click();
    const editor = page.getByRole('region', { name: '领域卡编辑' });
    await editor.getByLabel('摘要', { exact: true }).fill('人工确认的结算摘要');
    assert.equal(await editor.getByLabel('负责人', { exact: true }).count(), 0);
    await editor.getByRole('button', { name: '保存领域卡', exact: true }).click();
    await inspector.getByText('领域卡已保存。', { exact: true }).waitFor();
    await openProposal(card.id);
    await approve('批准更新');
    await detail.getByText(/does not match the stored baseline/u).waitFor();
    assert.equal(store.getKnowledgeProposal('domain', original.id).status, 'pending');
    await detail.getByRole('button', { name: '取消', exact: true }).click();
    await detail.getByRole('button', { name: '拒绝提案', exact: true }).click();
    await detail.getByRole('button', { name: '确认拒绝', exact: true }).click();
    await detail.getByText('已拒绝', { exact: true }).waitFor();
    await detail.getByRole('button', { name: '打开来源会话' }).click();
    await composer.waitFor();
    assert.equal(await readSession(), session);

    await send('refresh-domain');
    await openProposal(card.id);
    await approve('批准更新');
    await detail.getByText('已批准', { exact: true }).waitFor();
    assert.deepEqual(store.get('domain', card.id), { ...card, summary: '人工确认的结算摘要', body: updatedBody });
    const proposals = store.listWorkbenchChanges().filter((record) => record.workflow === 'knowledge-proposal');
    assert.equal(proposals.length, 4);
    assert.ok(proposals.every((record) => record.dsh_session_id === session));
    assert.deepEqual(model.errors, []);

    await page.setViewportSize({ width: 390, height: 850 });
    await domainTab.press('Enter');
    const back = inspector.getByRole('button', { name: '返回领域卡列表', exact: true });
    await back.press('Enter');
    const row = page.getByRole('table', { name: '领域卡列表' }).getByRole('button', { name: card.title, exact: true });
    await row.press('Enter');
    await inspector.getByRole('heading', { name: card.title, exact: true }).waitFor();
    await page.locator('.sw-knowledge-directory .sw-inspector-toggle:focus').waitFor();
    if (evidencePath) await page.screenshot({ path: join(evidencePath, 'dsh-domain-narrow.png'), animations: 'disabled' });
  } finally {
    await browser.close();
  }
});
