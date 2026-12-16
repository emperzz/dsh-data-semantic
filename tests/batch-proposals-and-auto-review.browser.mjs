import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { KnowledgeStore, validateCatalog } from 'dsh-semantic-core';
import { hostFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';
import { seedDocument } from './support/seed-document.mjs';

test('the locked DSH workbench reports mixed proposal batches, controls automation and resumes an original decision',
  { timeout: 90_000 }, async (t) => {
    const { home, start } = await hostFixture(t);
    const root = join(home, 'catalog');
    const store = new KnowledgeStore(root);
    const field = { schema_version: '4.1', id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
    const description = 'Current order line facts from the synthetic analytics database';
    seedDocument(root, 'field', field);
    for (const name of ['orders', 'disabled', 'outside', 'blocked', 'recover']) {
      seedDocument(root, 'asset', { schema_version: '4.1', id: `analytics.${name}`, table_name: name, kind: 'table',
        database: 'analytics', source_system: 'mysql', ...(name === 'outside' && { description }),
        columns: [{ name: 'id', data_type: 'bigint', field_id: field.id }] });
    }
    const entry = (key, name, description = 'Confirmed source facts') => ({ key, kind: 'asset', operation: 'update',
      asset_id: `analytics.${name}`, proposal: { description }, rationale: 'Verified source' });
    const blocked = store.submitAssetUpdate({ assetId: 'analytics.blocked', proposal: { description: 'Previously proposed text' },
      proposer: 'assistant', dshSessionId: 'synthetic-session', rationale: 'Independent open proposal' });
    const model = await proposalModel(t, {
      'disabled-policy': { batch_key: 'disabled-policy', entries: [entry('disabled', 'disabled')] },
      'mixed-batch': { batch_key: 'mixed-batch', entries: [entry('matching', 'orders'),
        { key: 'create', kind: 'asset', operation: 'create', rationale: 'Create a new asset',
          asset: { ...store.get('asset', 'analytics.outside'), id: 'analytics.new_asset', table_name: 'new_asset' } },
        entry('conflict', 'blocked'), entry('invalid', 'orders', 'short')] },
      'stopped-policy': { batch_key: 'stopped-policy', entries: [entry('after-disable', 'orders', 'New wording after stop')] },
    }, 'submit_proposal_batch');
    const host = start(0, { SEMANTIC_CATALOG_ROOT: root, DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'synthetic-browser-key' });
    const url = await host.ready;
    const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
    t.after(() => browser.close());
    const page = await browser.newPage({ locale: 'en-US', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(12_000);
    const evidence = process.env.SEMANTIC_BATCH_EVIDENCE_DIR;
    if (evidence) await mkdir(evidence, { recursive: true });
    const capture = async (name) => {
      if (evidence) await page.screenshot({ path: join(evidence, `dsh-${name}.png`), animations: 'disabled' });
    };
    await page.goto(url.href);
    await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'New session', exact: true }).last().click();
    const collapse = page.getByRole('button', { name: '收起会话', exact: true });
    const expand = page.getByRole('button', { name: '展开会话', exact: true });
    const input = page.locator('[data-composer-input][contenteditable="true"]').first();
    const turn = async (key, index) => {
      if (await expand.isVisible()) await expand.click();
      await input.fill(key);
      await input.press('Enter');
      await page.getByText('Synthetic model turn finished.', { exact: true }).nth(index).waitFor();
      const receipt = model.results.at(-1);
      assert.ok(receipt && receipt.is_error !== true, JSON.stringify(receipt));
      assert.match(JSON.stringify(receipt.content), /批量提案/u);
      assert.ok(JSON.stringify(receipt.content).includes(key), JSON.stringify(receipt));
      await collapse.click();
    };
    await collapse.waitFor();
    await turn('disabled-policy', 0);
    assert.equal(store.listProposalBatches()[0].items[0].status, 'pending');
    await page.getByRole('navigation', { name: '语义工作台导航' }).getByRole('button', { name: '变更', exact: true }).click();
    const changes = page.getByRole('region', { name: '变更', exact: true });
    const detail = changes.getByRole('region', { name: '提案详情', exact: true });
    const view = (name) => changes.getByRole('navigation', { name: '变更视图' }).getByRole('button', { name, exact: true });
    const settings = changes.getByRole('region', { name: '自动审批设置' });
    await view('自动审批设置').click();
    await settings.getByText('已关闭', { exact: true }).waitFor();
    await capture('policy-disabled');
    const enable = settings.getByRole('checkbox', { name: '启用自动审批' });
    await enable.check();
    assert.equal(await settings.getByRole('textbox').count(), 0);
    assert.equal(await settings.getByRole('checkbox').count(), 1);
    await settings.getByRole('button', { name: '保存自动审批设置' }).click();
    await settings.getByText('设置已生效。').waitFor();
    const policy = store.getAutoReviewPolicy();
    assert.equal(policy.enabled, true);
    await capture('policy-enabled');
    await turn('mixed-batch', 1);
    assert.match(JSON.stringify(model.results.at(-1).content), /POSSIBLE_DUPLICATE.*analytics\.outside.*published/u);
    await view('批量提案').click();
    const card = changes.getByRole('article').filter({ has: page.getByRole('heading', { name: 'mixed-batch', exact: true }) });
    await card.getByText('已自动应用 2 条 / 失败 2 条', { exact: true }).waitFor();
    assert.equal(store.get('asset', 'analytics.new_asset').table_name, 'new_asset');
    await card.getByText('ASSET_UPDATE_PENDING', { exact: true }).waitFor();
    assert.equal(await card.getByRole('button', { name: '重试条目 invalid' }).count(), 0);
    await capture('mixed-batch');
    await card.getByRole('button', { name: '查看变更 matching' }).click();
    await detail.getByText(policy.version, { exact: true }).waitFor();
    await capture('automatic-decision');
    await detail.getByRole('button', { name: '打开来源会话' }).click();
    await collapse.waitFor();
    await page.getByText('mixed-batch', { exact: true }).filter({ visible: true }).first().waitFor();
    await collapse.click();
    await detail.getByRole('button', { name: '返回批量提案' }).click();
    await card.getByRole('button', { name: '查看变更 create' }).click();
    await detail.getByText(policy.version, { exact: true }).waitFor();
    await capture('automatic-creation');
    await detail.getByRole('button', { name: '返回批量提案' }).click();
    store.rejectAssetUpdate(blocked.id, { by: 'fixture-owner' });
    await card.getByRole('button', { name: '重试条目 conflict' }).click();
    await card.getByText('已自动应用 3 条 / 失败 1 条', { exact: true }).waitFor();
    await card.getByRole('button', { name: '查看变更 conflict' }).waitFor();
    await capture('retried-item');

    const interrupted = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs';
      import { basename, dirname } from 'node:path';
      import { syncBuiltinESMExports } from 'node:module';
      import { KnowledgeStore } from 'dsh-semantic-core';
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (basename(dirname(to)) === 'assets') process.exit(42);
        rename(from, to);
      };
      syncBuiltinESMExports();
      new KnowledgeStore(process.argv[1]).submitProposalBatch('synthetic-session', 'interrupted', [JSON.parse(process.argv[2])]);
    `, root, JSON.stringify(entry('recover', 'recover'))], { encoding: 'utf8' });
    assert.equal(interrupted.status, 42, interrupted.stderr);
    await rmdir(join(root, '.write-lock'));
    const interruptedId = store.listProposalBatches().find((batch) => batch.requestId === 'interrupted').items[0].changeId;
    const first = store.getAssetUpdate(interruptedId);
    await view('自动审批设置').click();
    await enable.uncheck();
    await settings.getByRole('button', { name: '保存自动审批设置' }).click();
    await settings.getByText('已关闭', { exact: true }).waitFor();
    await turn('stopped-policy', 2);
    const stopped = store.listProposalBatches().find((batch) => batch.requestId === 'stopped-policy');
    assert.equal(stopped?.items[0].diagnostics[0].code, 'CHANGE_NOT_SETTLED', JSON.stringify(stopped ?? model.results));
    await view('批量提案').click();
    const afterDisable = changes.getByRole('article').filter({ hasText: 'stopped-policy' });
    await afterDisable.getByText('CHANGE_NOT_SETTLED', { exact: true }).waitFor();
    const recovering = changes.getByRole('article').filter({ hasText: 'interrupted' });
    await recovering.getByText('待恢复', { exact: true }).waitFor();
    await capture('recovery-batch');
    await recovering.getByRole('button', { name: '查看变更 recover' }).click();
    await detail.getByText('自动批准待结算', { exact: false }).waitFor();
    await detail.getByRole('button', { name: '继续批准' }).click();
    await detail.getByRole('button', { name: '确认批准' }).click();
    await detail.getByText('已自动应用', { exact: false }).waitFor();
    assert.deepEqual(store.getAssetUpdate(interruptedId).review, first.review);
    assert.deepEqual(store.getAssetUpdate(interruptedId).apply, first.apply);
    await detail.getByRole('button', { name: '返回批量提案' }).click();
    await afterDisable.getByRole('button', { name: '重试条目 after-disable' }).click();
    await afterDisable.getByText('待审', { exact: true }).waitFor();
    await capture('policy-stopped-result');
    const sessions = new Set(store.listProposalBatches().filter(({ requestId }) => requestId !== 'interrupted').map(({ sessionId }) => sessionId));
    assert.equal(sessions.size, 1);
    assert.match([...sessions][0], /^session-/u);
    await page.setViewportSize({ width: 760, height: 900 });
    await view('自动审批设置').focus();
    await page.keyboard.press('Enter');
    await settings.getByText('已关闭', { exact: true }).waitFor();
    await view('批量提案').focus();
    await page.keyboard.press('Enter');
    await afterDisable.getByRole('button', { name: '查看变更 after-disable' }).waitFor();
    await capture('narrow-batch');
    assert.equal(validateCatalog(root).ok, true);
  });
