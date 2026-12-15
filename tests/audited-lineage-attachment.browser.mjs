import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { KnowledgeStore, validateCatalog } from 'dsh-semantic-core';
import { chromium } from 'playwright';
import { stringify } from 'yaml';
import { assetFileName } from '../packages/semantic-core/src/fs/file-names.ts';
import { hostFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';
import { seedDocument } from './support/seed-document.mjs';

const field = { schema_version: '4.1', id: '01K00000000000000000000001', name: 'order_id', semantic_type: 'identifier' };
const asset = (name, upstream) => ({
  schema_version: '4.1', id: 'analytics.' + name, database: 'analytics', table_name: name,
  kind: 'table', source_system: 'mysql', columns: [{ name: 'id', data_type: 'bigint', field_id: field.id }],
  ...(upstream && { upstream: [{ locator: upstream.id, note: '订单汇总来源' }] }),
});

test('locked DSH selects and confirms downstreams, then reports and resumes an interrupted attachment from history',
  { timeout: 120_000 }, async (t) => {
    const { home, start } = await hostFixture(t);
    const root = join(home, 'catalog');
    const store = new KnowledgeStore(root);
    const orders = asset('orders');
    const returns = asset('returns', orders);
    const shipments = asset('shipments', orders);
    const file = (doc) => join(root, 'assets', assetFileName(doc.kind, doc.id));
    const write = (doc) => writeFile(file(doc), stringify(doc));
    seedDocument(root, 'field', field);
    seedDocument(root, 'asset', orders);
    await write(returns);
    await write(shipments);
    const model = await proposalModel(t, {});
    const host = start(0, { SEMANTIC_CATALOG_ROOT: root, DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'synthetic-lineage' });
    const evidence = process.env.SEMANTIC_LINEAGE_EVIDENCE_DIR;
    if (evidence) await mkdir(evidence, { recursive: true });
    const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
    t.after(() => browser.close());
    const page = await browser.newPage({ colorScheme: 'light', locale: 'en-US', timezoneId: 'Asia/Shanghai',
      viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(12_000);
    const capture = (name) => evidence && page.screenshot({ path: join(evidence, `dsh-${name}.png`), animations: 'disabled' });

    await page.goto((await host.ready).href);
    await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'New session', exact: true }).last().click();
    const session = () => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
    const originalSession = await session();
    await page.locator('.sw-native-sidebar').getByRole('button', { name: '语义工作台', exact: true }).click();
    const collapse = page.getByRole('button', { name: '收起会话', exact: true });
    await collapse.or(page.getByRole('button', { name: '展开会话', exact: true })).waitFor();
    if (await collapse.isVisible()) await collapse.click();

    const nav = page.getByRole('navigation', { name: '语义工作台导航' });
    const inspector = page.getByRole('region', { name: '资产详情', exact: true });
    const pick = (id) => page.getByRole('table', { name: '资产列表' }).getByRole('button', { name: id, exact: true }).click();
    const lineage = inspector.getByRole('region', { name: '资产血缘' });
    const dialog = page.getByRole('dialog', { name: '挂载下游' });
    const preview = async () => {
      await dialog.getByRole('checkbox', { name: returns.id }).check();
      await dialog.getByRole('checkbox', { name: shipments.id }).check();
      await dialog.getByRole('button', { name: '预览所选下游' }).click();
      await dialog.getByRole('heading', { name: '确认所选下游' }).waitFor();
    };
    const confirm = dialog.getByRole('button', { name: '确认挂载' });
    const detail = page.getByRole('region', { name: '提案详情', exact: true });
    async function openHistory(id) {
      await nav.getByRole('button', { name: '资产', exact: true }).click();
      await pick(id);
      const history = inspector.getByRole('region', { name: '资产历史' });
      await history.locator('summary').filter({ hasText: '血缘挂载' }).click();
      await history.getByRole('button', { name: '查看血缘挂载' }).click();
      await detail.getByRole('heading', { name: '血缘挂载' }).waitFor();
    }

    await pick(orders.id);
    await lineage.getByRole('button', { name: '挂载下游' }).scrollIntoViewIfNeeded();
    await capture('entry');
    await lineage.getByRole('button', { name: '挂载下游' }).click();
    await dialog.getByRole('checkbox', { name: shipments.id }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: '预览所选下游' }).isDisabled(), true);
    await capture('candidates');
    await preview();
    await capture('confirmation');
    await write({ ...orders, description: '在预览后通过目录同步修改订单资产说明' });
    await confirm.click();
    await dialog.getByRole('alert').getByText(/已变化/u).waitFor();
    assert.equal(store.list('change').length, 0);
    await dialog.getByRole('button', { name: '重新读取候选' }).click();
    await preview();
    await confirm.click();
    await dialog.waitFor({ state: 'hidden' });
    const [settled] = store.listWorkbenchChanges();
    assert.equal(settled.status, 'applied');
    await openHistory(returns.id);
    await detail.getByText(settled.id, { exact: true }).waitFor();
    assert.equal(await detail.getByText('已生效', { exact: true }).count(), 3);
    await detail.getByText('查看完整快照', { exact: true }).first().click();
    await detail.getByRole('region', { name: '挂载前' }).waitFor();
    await capture('history');

    const invoices = asset('invoices');
    const adjustments = asset('adjustments', invoices);
    const payments = asset('payments', invoices);
    seedDocument(root, 'asset', invoices);
    await write(adjustments);
    await write(payments);
    const { id, upstreamRevision, members } = store.getLineageCandidates(invoices.id);
    const request = { id, upstreamId: invoices.id, upstreamRevision,
      selected: members.map(({ id, path, revision }) => ({ id, path, revision })) };
    const interrupted = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs';
      import { basename } from 'node:path';
      import { syncBuiltinESMExports } from 'node:module';
      import { KnowledgeStore } from 'dsh-semantic-core';
      const [root, input, stopped] = process.argv.slice(1);
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (basename(to) === stopped) throw new Error('simulated member write failure');
        return rename(from, to);
      };
      syncBuiltinESMExports();
      try { new KnowledgeStore(root).attachLineage(JSON.parse(input), 'dsh-owner'); }
      catch (error) { if (error.diagnostics?.[0]?.code === 'STORAGE_PUBLISH') process.exit(17); throw error; }
    `, root, JSON.stringify(request), basename(file(payments))], { encoding: 'utf8' });
    assert.equal(interrupted.status, 17, interrupted.stderr);
    const published = await readFile(file(adjustments));
    const pending = await readFile(file(payments));
    await page.reload();
    await openHistory(payments.id);
    const resume = detail.getByRole('button', { name: '继续结算' });
    await resume.waitFor();
    await detail.getByText('已发布 · 待结算', { exact: true }).waitFor();
    await detail.getByText('待发布', { exact: true }).waitFor();
    await capture('pending');

    const outsideDescription = '目录外进程修改了付款资产的说明';
    await write({ ...payments, description: outsideDescription });
    await detail.getByRole('button', { name: '刷新', exact: true }).click();
    await detail.getByText('冲突', { exact: true }).waitFor();
    await detail.getByRole('alert', { name: '血缘挂载诊断' }).getByText(/\/description/u).waitFor();
    assert.equal(await resume.isDisabled(), true);
    await capture('divergence');
    assert.deepEqual(await readFile(file(adjustments)), published);
    assert.equal(store.get('asset', payments.id).description, outsideDescription);
    await writeFile(file(payments), pending);
    await detail.getByRole('button', { name: '刷新', exact: true }).click();
    await resume.click();
    await detail.getByText('已生效', { exact: true }).first().waitFor();
    await capture('recovered');
    assert.equal(store.get('change', id).status, 'applied');
    assert.deepEqual(await readFile(file(adjustments)), published);
    assert.equal(store.list('change').length, 2);
    assert.equal(validateCatalog(root).ok, true);

    await page.setViewportSize({ width: 390, height: 850 });
    await detail.getByRole('button', { name: '返回变更列表', exact: true }).press('Enter');
    const changes = page.getByRole('region', { name: '变更', exact: true });
    await changes.getByRole('button', { name: `查看 ${invoices.id}`, exact: true }).press('Enter');
    await detail.getByText(id, { exact: true }).waitFor();
    await capture('narrow-history');
    assert.equal(await session(), originalSession);
  });
