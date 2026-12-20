import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { hostFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';

test('manages skills in the workbench and loads current Markdown in the same DSH session', { timeout: 210_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const observed = [];
  const model = await proposalModel(t, {
    'load-managed': { name: 'semantic-demo-orders' },
    'load-external': { name: 'semantic-demo-orders' },
    'load-disabled': { name: 'semantic-demo-orders' },
    'load-build': { name: 'semantic-build' },
  }, 'skill', undefined, (body) => {
    const last = body.messages.at(-1)?.content;
    observed.push({ system: body.system, last });
  });
  const host = start(0, {
    DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'semantic-browser-test-key',
  });
  const url = await host.ready;
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'en-US', timezoneId: 'Asia/Shanghai', colorScheme: 'light',
    viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(12_000);
  const evidence = process.env.SEMANTIC_SKILLS_EVIDENCE_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });
  async function capture(name) {
    if (evidence) await page.screenshot({ path: join(evidence, 'dsh-' + name + '.png'), animations: 'disabled' });
  }

  await page.goto(url.href);
  await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: 'New session', exact: true }).last().click();
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
  const menu = page.getByRole('listbox', { name: 'Trigger suggestions' });
  await composer.fill('/semantic-asset-maintenance');
  await menu.getByRole('option', { name: /semantic-asset-maintenance/u }).waitFor();
  await composer.fill('');
  await page.getByRole('button', { name: '收起会话', exact: true }).click();
  const nav = page.getByRole('navigation', { name: '语义工作台导航' });
  await nav.getByRole('button', { name: '技能', exact: true }).click();
  const region = page.getByRole('region', { name: '技能', exact: true });
  const row = region.getByRole('listitem').filter({ hasText: 'demo-orders' });
  await region.getByText('资产维护', { exact: true }).waitFor();
  await assert.rejects(readdir(join(home, 'semantic-skills')), { code: 'ENOENT' });

  await region.getByRole('button', { name: '新建技能' }).click();
  const skillId = region.getByLabel('技能 ID', { exact: true });
  await skillId.fill('demo-orders');
  await region.getByLabel('名称', { exact: true }).fill('订单核对');
  await region.getByLabel('描述', { exact: true }).fill('检查订单编号');
  await region.getByLabel('正文', { exact: true }).fill('# Version A\n\nWORKBENCH_SKILL_VERSION_A');
  await capture('editor');
  await nav.getByRole('button', { name: '资产', exact: true }).click();
  await nav.getByRole('button', { name: '技能', exact: true }).click();
  page.once('dialog', (dialog) => dialog.dismiss());
  await region.getByRole('button', { name: '返回技能列表' }).click();
  assert.equal(await region.getByLabel('名称', { exact: true }).inputValue(), '订单核对');
  await region.getByRole('button', { name: '预览正文' }).click();
  await region.getByRole('heading', { name: 'Version A', exact: true }).waitFor();
  await capture('preview');
  await skillId.fill('semantic-demo-orders');
  await region.getByRole('button', { name: '保存技能' }).click();
  await region.getByRole('alert').filter({ hasText: 'semantic-' }).waitFor();
  await skillId.fill('demo-orders');
  await region.getByRole('button', { name: '保存技能' }).click();
  await row.getByText('已启用', { exact: true }).waitFor();
  assert.match(await readFile(join(home, 'semantic-skills', 'demo-orders.md'), 'utf8'), /WORKBENCH_SKILL_VERSION_A/u);
  await capture('list');

  await page.getByRole('button', { name: '展开会话', exact: true }).click();
  const currentSession = () => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  const session = await currentSession();
  const finished = page.getByText('Synthetic model turn finished.', { exact: true });
  await composer.fill('/semantic-demo-orders');
  const catalogEntry = menu.getByRole('option', { name: /semantic-demo-orders/u });
  await catalogEntry.waitFor();
  await capture('slash-menu');
  await catalogEntry.click();
  await composer.fill('/semantic-demo-orders check fixture');
  await composer.press('Enter');
  await finished.nth(0).waitFor();
  await page.locator('[data-ref-chip="skill"]').filter({ hasText: '/semantic-demo-orders' }).waitFor();
  assert.ok(observed.some(({ last }) => JSON.stringify(last)?.includes('WORKBENCH_SKILL_VERSION_A')));
  await capture('slash-invocation');

  await row.getByRole('button', { name: '编辑订单核对' }).click();
  assert.equal(await region.getByLabel('技能 ID', { exact: true }).isEditable(), false);
  await region.getByLabel('正文', { exact: true }).fill('WORKBENCH_SKILL_VERSION_B');
  await region.getByRole('button', { name: '保存技能' }).click();
  await row.getByText('已启用', { exact: true }).waitFor();
  await composer.fill('load-managed');
  await composer.press('Enter');
  await finished.nth(1).waitFor();
  const firstLoad = model.results.find(({ tool_use_id }) => tool_use_id === 'semantic-load-managed');
  assert.match(JSON.stringify(firstLoad.content), /WORKBENCH_SKILL_VERSION_B/u);

  const pathname = join(home, 'semantic-skills', 'demo-orders.md');
  const current = await readFile(pathname, 'utf8');
  await writeFile(pathname, current.replace('WORKBENCH_SKILL_VERSION_B', 'WORKBENCH_SKILL_VERSION_C'));
  await composer.fill('load-external');
  await composer.press('Enter');
  await finished.nth(2).waitFor();
  const latest = model.results.find(({ tool_use_id }) => tool_use_id === 'semantic-load-external');
  assert.match(JSON.stringify(latest.content), /WORKBENCH_SKILL_VERSION_C/u);
  assert.match(JSON.stringify(firstLoad.content), /WORKBENCH_SKILL_VERSION_B/u);

  await row.getByRole('button', { name: '编辑订单核对' }).click();
  assert.equal(await region.getByLabel('正文', { exact: true }).inputValue(), 'WORKBENCH_SKILL_VERSION_C');
  await region.getByLabel('启用技能', { exact: true }).uncheck();
  await region.getByRole('button', { name: '保存技能' }).click();
  await row.getByText('已停用', { exact: true }).waitFor();
  await composer.fill('/semantic-asset-maintenance');
  await menu.getByRole('option', { name: /semantic-asset-maintenance/u }).waitFor();
  await composer.fill('/semantic-demo-orders');
  await catalogEntry.waitFor({ state: 'hidden' });
  await composer.fill('load-disabled');
  await composer.press('Enter');
  await finished.nth(3).waitFor();
  const disabled = model.results.find(({ tool_use_id }) => tool_use_id === 'semantic-load-disabled');
  assert.ok(disabled);
  assert.doesNotMatch(JSON.stringify(disabled.content), /WORKBENCH_SKILL_VERSION_C/u);
  assert.equal(await currentSession(), session);
  await capture('disabled');

  await composer.fill('/semantic-build');
  await menu.getByRole('option', { name: /semantic-build/u }).waitFor();
  await composer.fill('load-build');
  await composer.press('Enter');
  await finished.nth(4).waitFor();
  const build = model.results.find(({ tool_use_id }) => tool_use_id === 'semantic-load-build');
  assert.match(JSON.stringify(build.content), /先确定交付范围/u);
  assert.equal(await currentSession(), session);

  await page.getByRole('button', { name: '收起会话', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 850 });
  await page.waitForFunction(() => {
    const navigation = document.querySelector('.sw-business-nav');
    return navigation && navigation.scrollWidth <= navigation.clientWidth;
  });
  await row.getByRole('button', { name: '删除订单核对' }).press('Enter');
  const dialog = page.getByRole('dialog', { name: '删除技能' });
  await dialog.waitFor();
  await capture('narrow-delete');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await row.getByRole('button', { name: '删除订单核对' }).click();
  await dialog.getByRole('button', { name: '确认删除' }).click();
  await row.waitFor({ state: 'hidden' });

  await page.setViewportSize({ width: 1440, height: 900 });
  await writeFile(join(home, 'semantic-skills', 'Bad Name.md'), 'invalid Markdown input');
  for (const name of ['资产维护', '领域知识', '来源库', '提案工具', '数据探查', '字段建模', '单表语义维护', '指标建模', '全库自主构建', '语义知识复核', 'Bad Name']) {
    const remove = region.getByRole('button', { name: '删除' + name, exact: true });
    if (name === 'Bad Name') {
      const bad = region.getByRole('listitem').filter({ hasText: name });
      await bad.getByText('技能 ID 格式无效。').waitFor();
      assert.equal(await bad.getByRole('button', { name: /编辑/u }).count(), 0);
      await capture('invalid');
    }
    await remove.click();
    await dialog.getByRole('button', { name: '确认删除' }).click();
    await remove.waitFor({ state: 'hidden' });
  }
  await region.getByText('暂无技能。', { exact: true }).waitFor();
  await capture('empty');
  assert.deepEqual(model.errors, []);
  await page.close();
  await host.stop();
  const restarted = await start(0).ready;
  const login = await fetch(restarted, { redirect: 'manual' });
  const cookie = login.headers.getSetCookie().map((entry) => entry.split(';', 1)[0]).join('; ');
  const response = await fetch(new URL('/api/semantic-workbench.skills', restarted), { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), []);
});
