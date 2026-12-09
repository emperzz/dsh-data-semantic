import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { createBatch, runBatch } from '../packages/semantic-eval/src/batch.ts';
import { localAnswerImage } from '../packages/semantic-eval/src/container.ts';
import { scoreAnswer } from '../packages/semantic-eval/src/single.ts';
import { birdFixture, fixtureAnswer } from './support/bird-evaluation-fixture.mjs';
import { hostFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';

const cli = async (...args) => JSON.parse((await promisify(execFile)(process.execPath, ['packages/semantic-eval/src/cli.ts', ...args])).stdout);
const api = 'api/semantic-workbench.evaluation';
const launch = () => chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });

async function openEvaluation(page, url, firstStart = true) {
  page.setDefaultTimeout(12_000);
  await page.goto(url.href);
  if (firstStart) {
    await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue' }).click();
  }
  await page.getByRole('complementary', { name: '工作台侧栏' }).getByRole('button', { name: '语义工作台', exact: true }).click();
  await page.getByRole('navigation', { name: '语义工作台导航' }).getByRole('button', { name: '评测', exact: true }).click();
  return page.getByRole('region', { name: 'BIRD 评测' });
}

async function theme(page, scheme) {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('button', { name: scheme, exact: true }).click();
  await page.locator('html[data-ds-theme-source="' + scheme.toLowerCase() + '"]').waitFor();
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'hidden' });
}

test('locked DSH shows setup guidance for missing and empty evaluation registries', { timeout: 210_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const config = join(await realpath(home), 'empty-evaluation.json');
  await writeFile(config, '{"version":1,"legacyBatches":[]}');
  const model = await proposalModel(t, {});
  const environment = { DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'semantic-browser-test-key' };
  const browser = await launch();
  try {
    const absent = start(0, environment);
    const page = await browser.newPage({ locale: 'en-US' });
    const url = await absent.ready;
    await (await openEvaluation(page, url)).getByText('尚未配置评测', { exact: true }).waitFor();
    await absent.stop();
    const empty = start(Number(url.port), { ...environment, SEMANTIC_EVAL_CONFIG: config });
    await (await openEvaluation(page, await empty.ready, false)).getByText('没有登记批次', { exact: true }).waitFor();
  } finally { await browser.close(); }
});

test('locked DSH opens an original CLI batch, refreshes published scores and protects owner details', { timeout: 210_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const options = await birdFixture(t);
  let image;
  try { image = await localAnswerImage(); } catch { /* CI may have no Docker image. */ }
  if (image) {
    await cli('batch-create', '--dataset', options.dataset, '--db-root', options.dbRoot, '--questions', options.ids.join(','),
      '--run', options.run, '--model-protocol', options.model.protocol, '--model', options.model.name, '--model-url', options.model.endpoint);
    t.diagnostic('Origin: CLI batch-create with the local locked image (' + image.tag + ', ' + image.id + ')');
  } else {
    await createBatch(options);
    t.diagnostic('Origin: synthetic format-v1 record, local CLI image unavailable');
  }
  const path = await realpath(options.run);
  const planPath = join(path, 'batch.json');
  const snapshotPath = join(path, 'snapshot', 'db0', 'db0.sqlite');
  const before = await Promise.all([planPath, snapshotPath].map((file) => readFile(file)));
  const config = join(await realpath(home), 'eval.json');
  await writeFile(config, JSON.stringify({ version: 1, legacyBatches: [
    { id: 'legacy-browser', label: '验收批次', path },
    { id: 'legacy-missing', label: '缺失批次', path: join(options.directory, 'missing') },
  ] }));
  const model = await proposalModel(t, {});
  const host = start(0, { SEMANTIC_EVAL_CONFIG: config, DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'semantic-browser-test-key' });
  const url = await host.ready;
  const browser = await launch();
  try {
    const page = await browser.newPage({ locale: 'en-US', colorScheme: 'light', viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(15_000);
    const view = await openEvaluation(page, url);
    const nav = page.getByRole('navigation', { name: '语义工作台导航' });
    const endpoint = new URL(api, url);
    const selection = view.getByLabel('评测批次');
    await selection.selectOption('legacy-missing');
    await view.getByRole('alert').filter({ hasText: '批次缺失' }).waitFor();

    let loadReport;
    const allowReport = new Promise((resolve) => { loadReport = resolve; });
    let delay = true;
    let outage = false;
    await page.route('**/' + api + '?*', async (route) => {
      if (new URL(route.request().url()).searchParams.get('view') === 'report') {
        if (delay) await allowReport;
        if (outage) return route.fulfill({ status: 503, json: { message: '验收模拟暂时故障' } });
      }
      await route.continue();
    });
    await selection.selectOption('legacy-browser');
    await view.getByText('正在读取批次报告…', { exact: true }).waitFor();
    delay = false;
    loadReport();
    const progress = view.getByRole('region', { name: '批次进度' });
    await progress.getByText('0 / 2', { exact: true }).waitFor();
    assert.equal(await view.getByRole('region', { name: '选库准确率', exact: true }).locator('strong').textContent(), '—');
    const table = view.getByRole('table', { name: '逐题结果' });
    assert.deepEqual(await table.getByRole('rowheader').allTextContents(), ['▸ #37', '▸ #1']);
    const question = table.getByRole('button', { name: '#37', exact: true });
    await question.press('Enter');
    await table.getByText('尚无尝试', { exact: true }).waitFor();

    let finish;
    let staged;
    const release = new Promise((resolve) => { finish = resolve; });
    const stagedScore = new Promise((resolve) => { staged = resolve; });
    const writer = runBatch(path, async (input) => fixtureAnswer(input), { limit: 1, score: async (...args) => {
      await scoreAnswer(...args);
      staged();
      await release;
    } });
    try {
      await Promise.race([stagedScore, writer]);
      // Let the activity poll observe the prediction before the score rename.
      await table.getByRole('row').filter({ has: page.getByRole('button', { name: '#37', exact: true }) }).getByText('待评分', { exact: false }).waitFor();
      await table.getByText('尚无结束记录', { exact: true }).waitFor();
    } finally { finish(); await writer; }
    await view.getByRole('button', { name: '刷新评测' }).click();
    await progress.getByText('1 / 2', { exact: true }).waitFor();
    await table.getByText('Token 输入 0 · 输出 未取得', { exact: false }).waitFor();
    await table.getByText('Compare <script>fixture</script> for 37', { exact: true }).waitFor();
    assert.equal(await table.locator('.sw-eval-detail script').count(), 0);
    assert.deepEqual(await table.locator('.sw-eval-comparison pre').allTextContents(), ['SELECT value FROM sample', 'SELECT value FROM sample']);

    await runBatch(path, async () => ({ status: 'model_error', code: 'model_http_429', evidence: {} }));
    await view.getByRole('button', { name: '刷新评测' }).click();
    const failureQuestion = table.getByRole('button', { name: '#1', exact: true });
    await table.getByRole('row').filter({ has: page.getByRole('button', { name: '#1', exact: true }) }).getByText('模型故障 · model_http_429', { exact: false }).waitFor();
    await failureQuestion.press('Enter');
    await table.getByText('基础设施失败 · 模型故障', { exact: false }).waitFor();
    const target = view.getByLabel('目标库', { exact: true });
    const difficulty = view.getByLabel('难度', { exact: true });
    const verdict = view.getByLabel('判定', { exact: true });
    const reason = view.getByLabel('失败原因', { exact: true });
    await target.selectOption('db0');
    await difficulty.selectOption('simple');
    await verdict.selectOption('ungraded');
    await view.getByText('没有符合筛选条件的题目。', { exact: true }).waitFor();
    await difficulty.selectOption('moderate');
    await reason.selectOption('model_http_429');
    await table.getByText('基础设施失败 · 模型故障', { exact: false }).waitFor();

    outage = true;
    await view.getByRole('button', { name: '刷新评测' }).click();
    const stale = view.getByRole('alert').filter({ hasText: '上次数据已过时' });
    await stale.waitFor();
    assert.equal(await failureQuestion.getAttribute('aria-expanded'), 'true');
    outage = false;
    await view.getByRole('button', { name: '刷新评测' }).click();
    await stale.waitFor({ state: 'hidden' });
    assert.equal(await reason.inputValue(), 'model_http_429');
    assert.equal(await failureQuestion.getAttribute('aria-expanded'), 'true');

    const dashboard = await cli('batch-dashboard', '--run', path, '--out', join(options.directory, 'browser.html'));
    const { file, ...totals } = dashboard;
    const report = await (await page.request.get(endpoint.href + '?view=report&batchId=legacy-browser')).json();
    assert.deepEqual(report.summary, totals);
    assert.deepEqual([totals.planned, totals.published, totals.graded, totals.infrastructure, totals.incomplete], [2, 1, 1, 1, 0]);
    assert.equal((await cli('show', '--run', join(path, 'questions', '37', 'score'), '--question-id', '37')).ex, report.rows[0].ex);
    assert.match(await readFile(file, 'utf8'), /model_http_429/u);
    const offline = await browser.newPage();
    await offline.goto(pathToFileURL(file).href);
    await offline.locator('#difficulty').selectOption('simple');
    await offline.locator('#reason').selectOption('model_http_429');
    await offline.getByText('没有符合筛选条件的题目。', { exact: true }).waitFor();
    await offline.close();
    t.diagnostic('At ' + report.observedAt + ': 2 planned, 1 published, 1 EX, 1 infrastructure failure, 0 incomplete');

    const guestContext = await browser.newContext();
    for (const query of ['view=batches', 'view=report&batchId=legacy-browser', 'view=question&batchId=legacy-browser&questionId=37']) {
      const address = endpoint.href + '?' + query;
      const anonymous = await guestContext.request.get(address, { maxRedirects: 0 });
      assert.ok([302, 401, 403].includes(anonymous.status()), 'anonymous ' + anonymous.status());
      const foreign = await page.request.get(address, { headers: { Origin: 'https://untrusted.invalid' } });
      assert.equal(foreign.status(), 403);
      assert.doesNotMatch(await foreign.text(), /SELECT value|验收批次/u);
    }
    await guestContext.close();

    const currentSession = () => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
    await page.getByRole('button', { name: 'New session', exact: true }).last().click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
    const session = await currentSession();
    const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
    await composer.fill('同一会话的草稿');
    await page.getByRole('complementary', { name: '工作台侧栏' }).getByRole('button', { name: '语义工作台', exact: true }).click();
    await nav.getByRole('button', { name: '数据源', exact: true }).click();
    const sqlite = page.getByRole('region', { name: 'SQLite 数据源' });
    await sqlite.getByLabel('宿主绝对路径').fill(join(options.dbRoot, 'db0', 'db0.sqlite'));
    await sqlite.getByRole('button', { name: '保存数据源' }).click();
    await sqlite.getByLabel('只读 SQL').fill('SELECT value FROM sample');
    await sqlite.getByRole('button', { name: '运行查询' }).press('Enter');
    await sqlite.getByRole('cell', { name: '0', exact: true }).waitFor();
    await nav.getByRole('button', { name: '评测', exact: true }).click();
    assert.equal(await selection.inputValue(), 'legacy-browser');
    assert.equal(await currentSession(), session);
    assert.equal(await composer.textContent(), '同一会话的草稿');

    await verdict.selectOption('');
    await difficulty.selectOption('');
    await reason.selectOption('');
    await question.press('Enter');
    await table.getByText('Compare <script>fixture</script> for 37', { exact: true }).waitFor();
    const evidence = process.env.SEMANTIC_EVAL_EVIDENCE_DIR;
    if (evidence) await mkdir(evidence, { recursive: true });
    const screenshot = (name) => evidence && page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' });
    await theme(page, 'Light');
    const lightBorder = await view.evaluate((element) => getComputedStyle(element).getPropertyValue('--sw-border'));
    await screenshot('dsh-evaluation-light');
    await theme(page, 'Dark');
    assert.notEqual(await view.evaluate((element) => getComputedStyle(element).getPropertyValue('--sw-border')), lightBorder);
    await screenshot('dsh-evaluation-dark');
    await page.getByRole('button', { name: '收起会话' }).click();
    await page.setViewportSize({ width: 390, height: 850 });
    await question.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth &&
      document.querySelector('.sw-evaluation').closest('.sw-pane').scrollWidth <=
        document.querySelector('.sw-evaluation').closest('.sw-pane').clientWidth);
    await screenshot('dsh-evaluation-narrow');
    const store = await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }));
    assert.doesNotMatch(store, /SELECT value FROM sample|Compare <script>/u);

    await page.context().clearCookies();
    await view.getByRole('button', { name: '刷新评测' }).click();
    await view.getByRole('alert').filter({ hasText: '评测访问已失效' }).waitFor();
    assert.equal(await table.count(), 0);
    assert.deepEqual(await Promise.all([planPath, snapshotPath].map((file) => readFile(file))), before);
    assert.equal((await readdir(join(path, 'snapshot'))).length, 11);
  } finally { await browser.close(); }
});