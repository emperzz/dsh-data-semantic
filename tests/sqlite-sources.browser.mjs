import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { hostFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';
import { createSQLite } from './support/sqlite-fixture.mjs';

test('locked DSH configures and reloads SQLite, reads schema and SQL, and shares the source with one session', { timeout: 150_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const root = join(await realpath(home), 'data');
  const north = join(root, 'north');
  const south = join(root, 'south');
  await Promise.all([north, south].map((dir) => mkdir(dir, { recursive: true })));
  const primary = join(north, 'sales # 中文.sqlite');
  const secondary = join(south, 'sales # 中文.sqlite');
  createSQLite(primary);
  createSQLite(secondary, 'South');
  const before = await Promise.all([primary, secondary].map((path) => readFile(path)));
  const args = { 'sqlite-list': {}, 'sqlite-schema': {}, 'sqlite-query': {} };
  const tools = { 'sqlite-list': 'list_sqlite_databases', 'sqlite-schema': 'get_sqlite_schema', 'sqlite-query': 'query_sqlite' };
  const model = await proposalModel(t, args, (key) => tools[key]);
  const environment = { DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'semantic-browser-test-key' };
  const host = start(0, environment);
  const url = await host.ready;
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
    const evidence = process.env.SEMANTIC_SQLITE_EVIDENCE_DIR;
    if (evidence) await mkdir(evidence, { recursive: true });
    const capture = async (name) => {
      if (evidence) await page.screenshot({ path: join(evidence, `${name}.png`), animations: 'disabled' });
    };
    page.setDefaultTimeout(12_000);
    await page.goto(url.href);
    await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('complementary', { name: '工作台侧栏' }).getByRole('button', { name: '语义工作台', exact: true }).click();
    const navigation = page.getByRole('navigation', { name: '语义工作台导航' });
    await navigation.getByRole('button', { name: '数据源', exact: true }).click();
    const view = page.getByRole('region', { name: 'SQLite 数据源' });
    const kind = view.getByLabel('来源类型');
    const path = view.getByLabel('宿主绝对路径');
    const database = view.getByLabel('目标数据库');
    const save = view.getByRole('button', { name: '保存数据源' });
    await view.getByText('尚未配置 SQLite 数据源。').waitFor();
    await capture('sqlite-empty');
    await path.fill(primary);
    await save.click();
    await database.getByRole('option', { name: 'sales # 中文.sqlite', exact: true }).waitFor({ state: 'attached' });
    await kind.selectOption('directory');
    await path.fill(root);
    await save.click();
    await database.selectOption({ label: 'south/sales # 中文.sqlite' });
    const sql = view.getByLabel('只读 SQL');
    const run = view.getByRole('button', { name: '运行查询' });
    const runSQL = async (statement) => { await sql.fill(statement); await run.press('Enter'); };
    await runSQL('SELECT "Label" FROM "Source Name"');
    await view.getByRole('cell', { name: 'South', exact: true }).waitFor();
    await database.selectOption({ label: 'north/sales # 中文.sqlite' });
    const databaseId = await database.inputValue();
    const relations = view.getByLabel('表或视图');
    await relations.selectOption('Sales View');
    await view.getByRole('row').filter({ hasText: 'Region Label' }).waitFor();
    await relations.selectOption('Sales Data');
    await view.getByText('Store Types', { exact: true }).waitFor();
    await runSQL('SELECT "Order #", "State Code" FROM "Sales Data"');
    await view.getByRole('cell', { name: '9007199254740993' }).waitFor();
    const header = view.getByRole('table', { name: '查询结果' }).getByRole('columnheader', { name: 'Order #', exact: true });
    assert.equal(await header.evaluate((element) => getComputedStyle(element).textTransform), 'none');
    await capture('sqlite-results');
    await runSQL('SELECT "Order #" FROM "Sales Data" WHERE 0');
    await view.getByRole('status').filter({ hasText: '0 行' }).waitFor();
    await runSQL('WITH RECURSIVE n(x) AS (VALUES (1) UNION ALL SELECT x+1 FROM n WHERE x < 101) SELECT x FROM n');
    await view.getByRole('status').filter({ hasText: '100 行 · 结果已截断' }).waitFor();
    await runSQL('DELETE FROM "Sales Data"');
    await view.getByRole('alert').filter({ hasText: '只读' }).waitFor();
    await capture('sqlite-denied');

    const endpoint = new URL('api/semantic-workbench.sqlite', url);
    const unauthenticated = await fetch(endpoint, { redirect: 'manual' });
    assert.ok([302, 401, 403].includes(unauthenticated.status), `unauthenticated status ${unauthenticated.status}`);
    const unsaved = await fetch(endpoint, {
      method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'configure', source: { kind: 'file', path: secondary } }),
    });
    assert.ok([302, 401, 403].includes(unsaved.status), `unauthenticated mutation status ${unsaved.status}`);

    const readSession = () => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
    await page.getByRole('button', { name: 'New session', exact: true }).last().click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
    const session = await readSession();
    const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
    args['sqlite-schema'] = { database_id: databaseId };
    args['sqlite-query'] = { database_id: databaseId,
      sql: 'SELECT "Label" FROM "Source Name" UNION ALL SELECT \'South\' ORDER BY 1', max_rows: 1 };
    let turn = 0;
    for (const [key, proof] of [['sqlite-list', /north\/sales/u], ['sqlite-schema', /Region Label/u], ['sqlite-query', /North/u]]) {
      await composer.fill(key);
      await composer.press('Enter');
      await page.getByText('Synthetic model turn finished.', { exact: true }).nth(turn++).waitFor();
      const block = model.results.find(({ tool_use_id }) => tool_use_id === `semantic-${key}`);
      assert.ok(block, key);
      assert.equal(Boolean(block.is_error), false, JSON.stringify(block.content));
      assert.match(JSON.stringify(block.content), proof);
      if (key === 'sqlite-query') {
        const content = typeof block.content === 'string' ? block.content : block.content[0].text;
        const { query_ref, snapshot_id, ...query } = JSON.parse(content);
        assert.match(query_ref, /^q_[0-9a-f]{24}$/u);
        assert.match(snapshot_id, /^[0-9a-f]{24}$/u);
        assert.deepEqual(query, { columns: ['Label'], rows: [['North']],
          returned_rows: 1, truncated: true, truncation_reason: 'row_limit' });
      }
      assert.equal(await readSession(), session);
    }
    assert.deepEqual(model.errors, []);
    await page.getByRole('button', { name: '收起会话' }).click();
    await page.setViewportSize({ width: 390, height: 850 });
    await page.waitForFunction(() => {
      const navigation = document.querySelector('.sw-business-nav');
      return navigation && navigation.scrollWidth <= navigation.clientWidth;
    });
    await sql.scrollIntoViewIfNeeded();
    await capture('sqlite-narrow');

    assert.equal((await host.stop()).code, 130);
    const restarted = await start(Number(url.port), environment).ready;
    await page.goto(restarted.href);
    await navigation.getByRole('button', { name: '数据源', exact: true }).click();
    await database.selectOption(databaseId);
    assert.equal(await path.inputValue(), root);
    await runSQL('SELECT COUNT(*) AS n FROM "Sales Data"');
    await view.getByRole('cell', { name: '1', exact: true }).waitFor();
    assert.deepEqual(await Promise.all([primary, secondary].map((path) => readFile(path))), before);
    assert.deepEqual(await readdir(north), ['sales # 中文.sqlite']);
    assert.deepEqual(await readdir(south), ['sales # 中文.sqlite']);
  } finally {
    await browser.close();
  }
});
