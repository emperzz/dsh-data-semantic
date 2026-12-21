import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { KnowledgeStore } from 'dsh-semantic-core';
import { EvaluationControl } from '../packages/semantic-plugin/src/evaluation-control.ts';
import { birdFixture, installFixture, reportFixture } from './support/bird-evaluation-fixture.mjs';
import { launcherFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';
import { seedDocument } from './support/seed-document.mjs';

const button = (page, name) => page.getByRole('button', { name, exact: true }).last();
const session = async page => (await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId)).jsonValue();
const evaluation = page => button(page.getByRole('navigation', { name: '语义工作台导航' }), '评测').click();

test('the formal workbench opens, reuses and restarts the native BIRD tab without replacing the owner session',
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
      await list.getByText('已停止').waitFor();
      const bird = list.getByRole('article', { name: 'BIRD Dev' });
      await bird.getByText('未下载').waitFor();
      for (const name of ['KaggleDBQA', 'EntSQL']) {
        const item = list.getByRole('article', { name });
        await item.getByRole('button', { name: /下载/u }).waitFor();
        assert.equal(await item.getByRole('button').count(), 1);
      }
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
      await button(list, '进入').click();
      await list.getByText(/浏览器拦截/u).waitFor();
      await page.evaluate(() => { window.open = window.savedOpen; });
      assert.ok(!existsSync(home));

      cli.createBirdHome();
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
      const open = async (action, firstVisit) => {
        const next = context.waitForEvent('page');
        await button(list, action).click();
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
        await tab.getByText('BIRD Dev 评测', { exact: true }).waitFor();
        await button(tab.locator('.sw-native-sidebar'), '语义工作台').click();
        await button(tab, '资产').click();
        await button(tab, 'db0.sample').waitFor();
        await evaluation(tab);
        const view = tab.getByRole('region', { name: 'BIRD 评测' });
        await view.getByLabel('评测批次', { exact: true }).selectOption(batchId);
        await button(view, '评测设置').waitFor();
        return tab;
      };

      await writeFile(marker, identity);
      const first = await open('重试进入', true);
      const firstOrigin = new URL(first.url()).origin;
      await capture(first, 'bird');
      await button(first, '新建 Semantic').click();
      await button(first, 'Semantic').waitFor();
      const birdSession = await session(first);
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
        await button(list, '停止').click();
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
      await button(list, '停止').click();
      await list.getByText('已停止').waitFor();
      const reopened = await open('进入', false);
      assert.ok((await readdir(join(home, 'sessions'), { recursive: true })).some(file => file.includes(birdSession)));
      await reopened.close();
      assert.equal(await session(page), original);
      assert.equal(requests.length, 0);
    } catch (error) {
      for (const [index, tab] of context.pages().entries()) await capture(tab, 'error-' + index);
      throw error;
    } finally { await browser.close(); }
  });
