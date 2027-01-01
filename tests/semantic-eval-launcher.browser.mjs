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
const composer = page => page.locator('[data-composer-input][contenteditable="true"]').first();

async function maintenanceDraft(page) {
  await button(page, '新建 Semantic').click();
  await button(page, 'Semantic').waitFor();
  const input = composer(page);
  await input.filter({ hasText: '请维护当前已授权数据库的 Semantic 知识' }).waitFor();
  return input.innerText();
}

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
    async function narrow(target) {
      await target.setViewportSize({ width: 390, height: 844 });
      // DSH updates the sidebar geometry after the viewport resize event.
      await button(target, '导航').waitFor();
    }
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
      const input = composer(page);
      assert.doesNotMatch(await input.innerText(), /请维护当前已授权数据库/u);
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
      assert.equal(await birdRatio.inputValue(), '70');
      assert.ok(await birdRatio.isDisabled());
      await first.getByLabel('BIRD Dev 维护范围').selectOption('db0');
      const birdCounts = first.getByRole('table', { name: '维护问答划分预览' });
      await first.getByText(/已有 evidence/u).waitFor();
      assert.deepEqual(await birdCounts.locator('tfoot td').allTextContents(), ['1', '1']);
      await capture(first, 'bird-maintenance');
      const draft = await maintenanceDraft(first);
      const birdSession = await session(first);
      assert.match(draft, /如已开放维护问答.*题意和提示中明确的业务说明可作为依据.*参考 SQL 用于核对.*核实适用范围/su);
      assert.match(draft, /只出现一次.*临时.*遗漏/su);
      assert.match(draft, /复用.*证据.*影响维护决定且数据能回答.*获准的 SQLite 只读查询.*最少/u);
      await composer(first).fill('仅核实已有定义');
      await button(first, '收起会话').click();
      await button(first, '展开会话').click();
      assert.equal(await composer(first).innerText(), '仅核实已有定义');
      assert.notEqual(birdSession, original);
      await first.close();
      await page.bringToFront();
      await list.getByText('运行中').waitFor();
      await capture(page, 'running');
      await narrow(page);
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
      assert.equal(await reopened.getByLabel('维护问答比例（%）').inputValue(), '70');
      await reopened.close();
      assert.equal(await session(page), original);
      const kaggleHome = cli.createEvaluationHome(join(home, '..', 'kaggledbqa'));
      const { dbRoot, dataset } = await installKaggle(kaggleHome);
      const kg = await reportFixture({ dbRoot, dataset, directory: join(kaggleHome, 'semantic-eval'),
        model: f.model, image: f.image, ids: [24, 0, 34] }, join(kaggleHome, 'semantic-evaluation.json'), 'KaggleDBQA');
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
      await narrow(tab);
      await capture(tab, 'kaggle-maintenance-narrow');
      assert.ok(await tab.getByRole('region', { name: 'SQLite 数据源' }).evaluate(el => el.scrollWidth <= el.clientWidth));
      await tab.setViewportSize({ width: 1440, height: 900 });
      await range.selectOption('Pesticide');
      assert.ok(await ratio.isDisabled());
      assert.deepEqual(await preview.locator('tfoot td').allTextContents(), ['24', '10']);
      await button(tab, '保存数据源').click();
      await tab.getByText('已保存数据源。').waitFor();
      await tab.getByText(/累计开放 24 题/u).waitFor();
      assert.ok(await ratio.isDisabled());
      await range.selectOption('');
      await button(tab, '保存数据源').click();
      await tab.getByText('尚未配置 SQLite 数据源。').waitFor();
      await tab.getByText(/累计开放 24 题/u).waitFor();
      await evaluation(tab);
      const view = tab.getByRole('region', { name: 'KaggleDBQA 评测' });
      await button(view, '评测设置').click();
      await view.getByText(/受管 KaggleDBQA 已就绪 · 272 题 · 8 个候选库/u).waitFor();
      await capture(tab, 'kaggle');
      await button(view, '返回评测').click();
      await view.getByLabel('评测批次', { exact: true }).selectOption(kg.batchId);
      await button(view, '查看 A 逐题结果').click();
      const scope = view.getByRole('region', { name: '统计范围' });
      const target = scope.getByLabel('目标库', { exact: true });
      await target.selectOption('TheHistoryofBaseball');
      await scope.getByText('当前范围 2 题 · EX1 已判定 0 题').waitFor();
      await scope.getByLabel('原始划分', { exact: true }).selectOption('fewshot');
      await scope.getByText('当前范围 1 题 · EX1 已判定 0 题').waitFor();
      await target.selectOption('WorldSoccerDataBase');
      await scope.getByText('当前范围 0 题 · EX1 已判定 0 题 · 无样本').waitFor();
      await target.selectOption('');
      const table = view.getByRole('table', { name: '逐题结果' });
      assert.deepEqual(await table.getByRole('rowheader').allTextContents(), ['▸ #24']);
      await button(table, '#24').click();
      await table.getByText('examples/TheHistoryofBaseball.json · 第 25 条 · fewshot').waitFor();
      await capture(tab, 'kaggle-report');
      assert.equal(await maintenanceDraft(tab), draft);
      await tab.close();
      await page.bringToFront();
      await bird.getByText('运行中').waitFor();
      page.once('dialog', dialog => dialog.accept());
      await button(kaggle, '停止').click();
      await kaggle.getByText('已停止').waitFor();
      await bird.getByText('运行中').waitFor();
      await narrow(page);
      await button(kaggle, '初始化').click();
      await kaggle.getByLabel('初始化范围').selectOption('single');
      await kaggle.getByLabel('初始化策略').selectOption('A');
      await button(kaggle, '预览影响').click();
      await kaggle.getByText(/A 执行 1 次/u).waitFor();
      await capture(page, 'reset-preview');
      assert.ok(await list.evaluate(node => node.scrollWidth <= node.clientWidth));
      await button(kaggle, '取消').click();
      assert.ok(existsSync(kg.run));
      await button(kaggle, '初始化').click();
      await kaggle.getByLabel('初始化范围').selectOption('results');
      await button(kaggle, '预览影响').click();
      await button(kaggle, '确认初始化').click();
      await kaggle.getByText(/初始化完成/u).waitFor();
      assert.ok(!existsSync(kg.run) && existsSync(kg.original));
      await page.setViewportSize({ width: 1440, height: 900 });
      const after = await openWorkbench(kaggle, '进入', false, 'KaggleDBQA 评测');
      await evaluation(after);
      await after.getByLabel('评测批次', { exact: true }).selectOption(kg.batchId);
      await after.close();
      await page.bringToFront();
      page.once('dialog', dialog => dialog.accept());
      await button(bird, '停止').click();
      await bird.getByText('已停止').waitFor();
      await button(bird, '初始化').click();
      await bird.getByLabel('初始化范围').selectOption('knowledge');
      await button(bird, '预览影响').click();
      await button(bird, '确认初始化').click();
      await bird.getByText(/初始化完成/u).waitFor();
      assert.ok(existsSync(join(home, 'semantic-eval', 'batches', executionId)));
      const clean = await openWorkbench(bird, '进入', false, 'BIRD Dev 评测');
      await button(clean, '资产').click();
      assert.equal(await button(clean, 'db0.sample').count(), 0);
      // A clean evaluation home may have no current session until the owner creates one.
      assert.notEqual(await clean.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId), birdSession);
      await button(clean, '新建 Semantic').click();
      await button(clean, 'Semantic').waitFor();
      assert.notEqual(await session(clean), birdSession);
      assert.equal(await session(page), original);
      assert.equal(requests.length, 0);
    } catch (error) {
      for (const [index, tab] of context.pages().entries()) await capture(tab, 'error-' + index);
      throw error;
    } finally { await browser.close(); }
  });

for (const count of [6, 45]) test('maintenance keeps the original DSH goal and controls available for ' + count + ' items',
  { timeout: 150_000 }, async t => {
    const { root, home, cli, start } = await launcherFixture(t);
    cli.createEvaluationHome();
    const store = new KnowledgeStore(join(home, 'knowledge'));
    store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
    const entries = Array.from({ length: count }, (_, i) => ({
      key: 'field' + i, kind: 'field', operation: 'create', rationale: 'Offline fixture',
      field: { id: '01K' + String(i).padStart(23, '0'), name: 'sample_value_' + i, semantic_type: 'identifier' },
      evidence: [{ source: 'documentation', locator: 'manual.md', detail: 'Approved identifier ' + i }],
    }));
    let step = 0;
    const model = await proposalModel(t, () => {
      if (++step === 1) return { key: 'goal', tool: 'create_goal', args: { objective: 'Offline maintenance', max_goal_rounds: 2 } };
      if (step === 2 || (step === 3 && count === 6)) {
        return { key: 'batch-' + step, tool: 'submit_proposal_batch', args: { batch_key: 'offline', entries } };
      }
      if (step === 3) {
        const { goal } = JSON.parse(model.results[0].content[0].text);
        return { key: 'done', tool: 'update_goal', args: { goal_id: goal.id, revision: goal.revision, action: 'complete' } };
      }
      return { answer: 'Maintenance finished' };
    });
    // Only the disposable launcher's child gets the synthetic endpoint and preload.
    const script = join(root, 'scripts/evaluation.mjs');
    const preload = new URL('./support/maintenance-delay.mjs', import.meta.url).href;
    await writeFile(script, (await readFile(script, 'utf8'))
      .replace('spawn(process.execPath, [', `spawn(process.execPath, ['--import', ${JSON.stringify(preload)}, `)
      .replace('env: evaluationEnvironment(home)', `env: { ...evaluationEnvironment(home),
        DEEPSEEK_API_KEY: 'fixture', DEEPSEEK_BASE_URL: ${JSON.stringify(model.baseURL)} }`));
    const formal = await start({ DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'fixture' }).ready;
    await using browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(formal.href);
    await button(page, 'Continue').click();
    await session(page);
    await button(page.locator('.sw-native-sidebar'), '语义工作台').click();
    await evaluation(page);
    const bird = page.getByRole('article', { name: 'BIRD Dev' });
    async function open(label) {
      const next = context.waitForEvent('page');
      await button(bird, label).click();
      const tab = await next;
      await tab.waitForURL(url => url.hostname === '127.0.0.1' && url.pathname === '/' && !url.search);
      if (label === '进入') await button(tab, 'Continue').click();
      await tab.getByRole('banner').getByText('BIRD Dev 评测', { exact: true }).waitFor();
      return tab;
    }
    const first = await open('进入');
    await button(first, '新建 Semantic').click();
    await button(first, 'Semantic').waitFor();
    const original = await session(first);
    const { revision } = await cli.launcher.status('bird-dev');
    const input = first.locator('[data-composer-input][contenteditable="true"]').first();
    await input.fill('Run offline maintenance');
    const startTime = Date.now();
    await input.press('Enter');
    let applied;
    const phases = ['accepting', 'reviewing', 'verifying'];
    try {
      for (const phase of phases) {
        await t.waitFor(() => assert.ok(existsSync(join(home, phase)), phase), { timeout: 25000 });
        const timed = async (name, operation) => {
          const now = Date.now();
          try { return await operation(); }
          finally {
            const elapsed = Date.now() - now;
            t.diagnostic(phase + ' ' + name + ' ' + elapsed + ' ms');
            assert.ok(elapsed < 3000);
          }
        };
        const status = await timed('status', () => cli.launcher.status('bird-dev'));
        assert.deepEqual(status, { state: 'running', revision });
        const entry = await timed('enter', () => cli.launcher.enter('bird-dev'));
        assert.equal(entry.port, Number(new URL(first.url()).port));
        await timed('stop', () => assert.rejects(cli.stopEvaluation(home, revision), /等待/u));
        if (phase === 'reviewing') {
          await page.bringToFront();
          page.once('dialog', dialog => dialog.accept());
          await button(bird, '停止').click();
          await bird.getByRole('alert').filter({ hasText: /知识写入.*等待/u }).waitFor();
          const tab = await open('再次进入');
          assert.equal(new URL(tab.url()).origin, new URL(first.url()).origin);
          assert.equal(await session(tab), original);
          await button(tab, '展开会话').click();
          await button(tab, 'Pause goal').waitFor();
          assert.throws(() => store.submitProposalBatch(original, 'offline', entries), /locked/u);
          if (count === 6) {
            await button(tab, 'Pause goal').click();
            await button(tab, 'Resume goal').waitFor();
            await assert.rejects(cli.stopEvaluation(home, revision), /等待/u);
          }
          assert.equal(step, 2);
          t.diagnostic('Reopened with native control in ' + (Date.now() - Number(await readFile(join(home, phase)))) + ' ms');
          await tab.close();
        }
        await writeFile(join(home, phase + '.release'), '');
        if (phase === 'reviewing' && count === 6) {
          await first.getByText('Stopped', { exact: true }).first().waitFor();
          await t.waitFor(() => assert.ok(!existsSync(join(store.catalogRoot, '.write-lock'))));
          const [batch] = store.listProposalBatches();
          assert.deepEqual(batch.counts, { 'automatic-applied': 1, unsubmitted: 5 });
          applied = store.get('change', batch.items[0].changeId);
          await input.fill('Replay the original submission');
          await input.press('Enter');
        }
      }
    } finally {
      for (const phase of phases) await writeFile(join(home, phase + '.release'), '');
    }
    await first.getByText('Maintenance finished', { exact: true }).waitFor();
    t.diagnostic('Maintenance with stalls ' + (Date.now() - startTime) + ' ms');
    assert.equal(step, 4);
    const [batch] = store.listProposalBatches();
    assert.deepEqual(batch.counts, { 'automatic-applied': count });
    if (applied) assert.deepEqual(store.get('change', batch.items[0].changeId), applied);
    assert.equal(store.list('change').length, count);
    assert.equal(store.list('field').length, count);
    assert.deepEqual(await cli.launcher.status('bird-dev'), { state: 'running', revision });
    await cli.stopEvaluation(home, revision);
    assert.equal((await cli.launcher.status('bird-dev')).state, 'stopped');
  });

test('environment cards recover from timeout without replaying a command or resetting the other dataset',
  { timeout: 90_000 }, async t => {
    const { start } = await launcherFixture(t);
    const formal = await start({ DEEPSEEK_API_KEY: 'fixture', DEEPSEEK_BASE_URL: 'http://127.0.0.1:1' }).ready;
    await using browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
    const page = await browser.newPage({ locale: 'en-US' });
    const bird = { id: 'bird-dev', label: 'BIRD Dev', state: 'running', revision: crypto.randomUUID() };
    const kaggle = { id: 'kaggledbqa', label: 'KaggleDBQA', state: 'stopped' };
    const actions = [];
    const finish = Promise.withResolvers();
    let state = 'running';
    await page.route('**/api/semantic-workbench.evaluation-environments', async route => {
      if (route.request().method() === 'GET') {
        if (state === 'offline') return route.abort();
        const status = state === 'running' ? bird : { ...bird, state: 'failed', message: '状态响应超时' };
        return route.fulfill({ json: [status, kaggle] });
      }
      const { action } = route.request().postDataJSON();
      actions.push(action);
      if (action === 'reset-last') return route.fulfill({ contentType: 'application/json', body: 'null' });
      await finish.promise;
      return route.fulfill({ status: 409, json: { code: 'CONTROL_TIMEOUT', message: '操作响应超时，请刷新' } });
    });
    await page.goto(formal.href);
    await button(page, 'Continue').click();
    await session(page);
    await evaluation(page);
    const list = page.getByRole('region', { name: '评测环境' });
    const a = list.getByRole('article', { name: bird.label });
    const b = list.getByRole('article', { name: kaggle.label });
    await button(b, '初始化').click();
    page.once('dialog', dialog => dialog.accept());
    await button(a, '停止').click();
    await a.getByText('停止中').waitFor();
    await t.waitFor(() => assert.deepEqual(actions, ['stop']));
    await button(b, '查看上次记录').click();
    await b.getByText('尚无初始化记录。').waitFor();
    state = 'timeout';
    finish.resolve();
    await a.getByText('操作响应超时，请刷新').waitFor();
    await a.getByText('状态响应超时').waitFor();
    assert.equal(await a.getByText('已停止').count(), 0);
    state = 'offline';
    await button(list, '刷新').click();
    await button(list, '重试').waitFor();
    assert.equal(await a.getByRole('alert').count(), 2);
    state = 'running';
    await a.getByText('运行中').waitFor();
    await a.getByRole('alert').waitFor({ state: 'detached' });
    await b.getByText('尚无初始化记录。').waitFor();
    assert.deepEqual(actions, ['stop', 'reset-last']);
  });
