import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { KnowledgeStore } from 'dsh-semantic-core';
import { EvaluationControl } from '../packages/semantic-plugin/src/evaluation-control.ts';
import { birdFixture, installFixture, reportFixture } from './support/evaluation-fixture.mjs';
import { installKaggle } from './support/kaggle-fixture.mjs';
import { launcherFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';
import { seedDocument } from './support/seed-document.mjs';

const button = (page, name) => page.getByRole('button', { name, exact: true }).last();
const session = async page => (await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId)).jsonValue();
const evaluation = page => button(page.getByRole('navigation', { name: '语义工作台导航' }), '评测').click();

test('the formal workbench opens BIRD and KaggleDBQA independently without replacing the owner session',
  { timeout: 300_000 }, async t => {
    const { home, start, cli, formal: formalHome } = await launcherFixture(t);
    const requests = [];
    const model = await proposalModel(t, {}, undefined, undefined, body => requests.push(body));
    const host = start({ DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'formal-only' });
    const formal = await host.ready;
    const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
    context.setDefaultTimeout(30_000);
    const page = await context.newPage();
    const capture = async (target, name) => {
      const directory = process.env.SEMANTIC_LAUNCHER_EVIDENCE_DIR;
      if (directory) await target.screenshot({ path: join(directory, name + '.png'), animations: 'disabled' });
    };
    try {
      await page.goto(formal.href);
      await button(page, 'Continue').click();
      await session(page);
      await button(page, '新建 Semantic').click();
      await button(page, 'Semantic').waitFor();
      const original = await session(page);
      const input = page.locator('[data-composer-input][contenteditable="true"]').first();
      await input.fill('正式会话未发送的草稿');
      await button(page, '收起会话').click();
      await button(page.locator('.sw-native-sidebar'), '语义工作台').click();
      await evaluation(page);
      const list = page.getByRole('region', { name: '评测环境' });
      const bird = list.getByRole('article', { name: 'BIRD Dev' });
      await bird.getByText('已停止').waitFor();
      await bird.getByText('未下载').waitFor();
      const kaggle = list.getByRole('article', { name: 'KaggleDBQA' });
      await kaggle.getByRole('button', { name: /下载/u }).waitFor();
      assert.equal(await list.getByRole('article').count(), 2);
      // Exercise the real download endpoint without contacting an external server.
      const cache = join(cli.launcher.datasets, '.bird-dev.partial');
      await mkdir(cache, { recursive: true });
      await writeFile(join(cache, 'progress.json'), '{"state":"downloading"}');
      const broken = join(cache, 'unpacked');
      await symlink(formalHome, broken, 'junction');
      await bird.getByRole('button', { name: /下载/u }).click();
      await bird.getByRole('button', { name: /重试下载/u }).waitFor();
      await bird.getByRole('alert').waitFor();
      await unlink(broken);
      await rm(cache, { recursive: true });
      await button(list, '刷新').click();
      await capture(page, 'formal');
      await page.evaluate(() => { window.savedOpen = window.open; window.open = () => null; });
      await button(bird, '进入').click();
      await list.getByText(/浏览器拦截/u).waitFor();
      await page.evaluate(() => { window.open = window.savedOpen; });
      assert.ok(!existsSync(home));

      cli.createEvaluationHome();
      const marker = join(home, '.semantic-environment.json');
      const identity = await readFile(marker);
      await writeFile(marker, '{}');
      await button(list, '刷新').click();
      await list.getByText('无法确认').waitFor();
      await list.getByText(/环境标记/u).waitFor();
      const f = await birdFixture(t, join(home, 'semantic-eval'));
      await installFixture(home, f);
      await button(list, '刷新').click();
      await bird.getByText('已就绪').waitFor();
      const { batchId, executionId } = await reportFixture(f, join(home, 'semantic-evaluation.json'));
      const store = new KnowledgeStore(join(home, 'knowledge'));
      const field = { id: '01K00000000000000000000001', name: 'bird_value', semantic_type: 'identifier' };
      seedDocument(store.catalogRoot, 'field', field);
      seedDocument(store.catalogRoot, 'asset', { id: 'db0.sample', database: 'db0', table_name: 'sample', kind: 'table',
        columns: [{ name: 'value', data_type: 'int', field_id: field.id }], source_system: 'sqlite' });
      const openWorkbench = async (item, action, firstVisit, title) => {
        const next = context.waitForEvent('page');
        await button(item, action).click();
        const tab = await next;
        await tab.waitForURL(url => url.hostname === '127.0.0.1' && url.pathname === '/' && !url.search, { timeout: 90_000 });
        assert.notEqual(new URL(tab.url()).origin, formal.origin);
        assert.equal(await tab.evaluate(() => window.opener === null), true);
        if (firstVisit) await button(tab, 'Continue').click();
        // This isolated host deliberately has no API key. DSH can offer
        // setup again on a later tab, independently of its preview notice.
        const setup = tab.getByRole('dialog', { name: 'Get started' });
        await tab.addLocatorHandler(setup, async () => {
          await button(setup, 'Add API Key').click();
          await button(tab, 'Configure later').click();
        });
        await tab.getByRole('banner').getByText(title, { exact: true }).waitFor();
        await button(tab.locator('.sw-native-sidebar'), '语义工作台').click();
        return tab;
      };
      const open = async (action, firstVisit) => {
        const tab = await openWorkbench(bird, action, firstVisit, 'BIRD Dev 评测');
        await button(tab, '资产').click();
        await button(tab, 'db0.sample').waitFor();
        await evaluation(tab);
        const view = tab.getByRole('region', { name: 'BIRD Dev 评测' });
        await view.getByLabel('评测批次', { exact: true }).selectOption(batchId);
        await button(view, '评测设置').waitFor();
        return tab;
      };

      await writeFile(marker, identity);
      const first = await open('重试进入', true);
      const firstOrigin = new URL(first.url()).origin;
      await capture(first, 'bird');
      await button(first, '数据源').click();
      const birdRatio = first.getByLabel('维护问答比例（%）');
      await birdRatio.fill('0');
      await button(first, '保存数据源').click();
      await first.getByText('已保存数据源。').waitFor();
      await first.getByLabel('BIRD Dev 维护范围').selectOption('db0');
      await first.getByText(/不提供问答/u).waitFor();
      const birdCounts = first.getByRole('table', { name: '维护问答划分预览' });
      assert.deepEqual(await birdCounts.locator('tfoot td').allTextContents(), ['0', '2']);
      await birdRatio.fill('70');
      await first.getByText(/已有 evidence/u).waitFor();
      assert.deepEqual(await birdCounts.locator('tfoot td').allTextContents(), ['1', '1']);
      await capture(first, 'bird-maintenance');
      await button(first, '新建 Semantic').click();
      await button(first, 'Semantic').waitFor();
      const birdSession = await session(first);
      await first.getByText(/请维护当前已授权数据库的 Semantic 知识/u).first().waitFor();
      await first.getByText(/如已开放维护问答/u).first().waitFor();
      assert.notEqual(birdSession, original);
      await first.close();
      await page.bringToFront();
      await list.getByText('运行中').waitFor();
      await capture(page, 'running');
      await page.setViewportSize({ width: 390, height: 844 });
      await capture(page, 'narrow');
      assert.ok(await list.evaluate(node => node.scrollWidth <= node.clientWidth));
      await page.setViewportSize({ width: 1440, height: 900 });
      const again = await open('再次进入', false);
      assert.equal(new URL(again.url()).origin, firstOrigin);
      // Seed a queued job without waking the answer worker. Closing the tab
      // must leave it alone; only the BIRD owner's pause may settle it.
      const control = new EvaluationControl(f.directory);
      const job = control.insertJob(executionId, 'start', {});
      try {
        control.updateBatch(executionId, 'queued', null, job.id);
        await again.close();
        await page.bringToFront();
        page.once('dialog', dialog => dialog.accept());
        await button(bird, '停止').click();
        await list.getByRole('alert').filter({ hasText: /先暂停答题/u }).waitFor();
        assert.equal(control.job(job.id).state, 'queued');
        const pause = await context.request.post(firstOrigin + '/api/semantic-workbench.evaluation', {
          data: { action: 'pause', requestId: crypto.randomUUID(), batchId, executionId, expectedRevision: control.batch(executionId).revision },
        });
        assert.equal(pause.status(), 202);
        assert.equal(control.job(job.id).state, 'paused');
      } finally {
        if (control.job(job.id).state === 'queued') control.pause(job);
        control.close();
      }
      await page.getByText('正式环境', { exact: true }).waitFor();
      await button(page, '展开会话').click();
      assert.equal(await session(page), original);
      assert.match(await input.innerText(), /正式会话未发送的草稿/u);
      await button(page, '收起会话').click();
      page.once('dialog', dialog => dialog.accept());
      await button(bird, '停止').click();
      await bird.getByText('已停止').waitFor();
      const reopened = await open('进入', false);
      assert.ok((await readdir(join(home, 'sessions'), { recursive: true })).some(file => file.includes(birdSession)));
      await button(reopened, '数据源').click();
      await reopened.getByText('尚未配置 SQLite 数据源。').waitFor();
      assert.equal(await reopened.getByLabel('维护问答比例（%）').inputValue(), '0');
      await reopened.close();
      assert.equal(await session(page), original);
      const kaggleHome = cli.createEvaluationHome(join(home, '..', 'kaggledbqa'));
      const { dbRoot, dataset } = await installKaggle(kaggleHome);
      const kg = await reportFixture({ dbRoot, dataset, directory: join(kaggleHome, 'semantic-eval'),
        model: f.model, image: f.image, ids: [24, 0] }, join(kaggleHome, 'semantic-evaluation.json'), 'KaggleDBQA');
      await button(list, '刷新').click();
      await kaggle.getByText('已就绪').waitFor();
      const tab = await openWorkbench(kaggle, '进入', true, 'KaggleDBQA 评测');
      await button(tab, '数据源').click();
      const range = tab.getByLabel('KaggleDBQA 维护范围');
      const ratio = tab.getByLabel('维护问答比例（%）');
      const preview = tab.getByRole('table', { name: '维护问答划分预览' });
      await range.selectOption('*');
      assert.equal(await ratio.inputValue(), '70');
      assert.equal(await preview.locator('tbody tr').count(), 8);
      assert.deepEqual(await preview.locator('tfoot td').allTextContents(), ['192', '80']);
      await capture(tab, 'kaggle-maintenance');
      await tab.setViewportSize({ width: 390, height: 844 });
      await capture(tab, 'kaggle-maintenance-narrow');
      assert.ok(await tab.getByRole('region', { name: 'SQLite 数据源' }).evaluate(el => el.scrollWidth <= el.clientWidth));
      await tab.setViewportSize({ width: 1440, height: 900 });
      await range.selectOption('Pesticide');
      await ratio.fill('101');
      assert.ok(await button(tab, '保存数据源').isDisabled());
      await ratio.fill('100');
      assert.deepEqual(await preview.locator('tfoot td').allTextContents(), ['34', '0']);
      await button(tab, '保存数据源').click();
      await tab.getByText('已保存数据源。').waitFor();
      await tab.getByText(/累计开放 34 题/u).waitFor();
      await ratio.fill('70');
      await tab.getByText(/干净环境/u).waitFor();
      assert.ok(await button(tab, '保存数据源').isDisabled());
      await ratio.fill('100');
      await range.selectOption('');
      await button(tab, '保存数据源').click();
      await tab.getByText('尚未配置 SQLite 数据源。').waitFor();
      await tab.getByText(/累计开放 34 题/u).waitFor();
      await evaluation(tab);
      const view = tab.getByRole('region', { name: 'KaggleDBQA 评测' });
      await button(view, '评测设置').click();
      await view.getByText(/受管 KaggleDBQA 已就绪 · 272 题 · 8 个候选库/u).waitFor();
      await capture(tab, 'kaggle');
      await button(view, '返回评测').click();
      await view.getByLabel('评测批次', { exact: true }).selectOption(kg.batchId);
      await button(view, '查看 A 逐题结果').click();
      await view.getByLabel('原始划分', { exact: true }).selectOption('fewshot');
      const table = view.getByRole('table', { name: '逐题结果' });
      assert.deepEqual(await table.getByRole('rowheader').allTextContents(), ['▸ #24']);
      await button(table, '#24').click();
      await table.getByText('examples/TheHistoryofBaseball.json · 第 25 条 · fewshot').waitFor();
      await capture(tab, 'kaggle-report');
      await tab.close();
      await page.bringToFront();
      await bird.getByText('运行中').waitFor();
      page.once('dialog', dialog => dialog.accept());
      await button(kaggle, '停止').click();
      await kaggle.getByText('已停止').waitFor();
      await bird.getByText('运行中').waitFor();
      assert.equal(requests.length, 0);
    } catch (error) {
      for (const [index, tab] of context.pages().entries()) await capture(tab, 'error-' + index);
      throw error;
    } finally { await browser.close(); }
  });
