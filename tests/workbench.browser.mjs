import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { hostFixture } from './support/dev-host.mjs';

test('a fresh DSH session survives workbench status success and failure', { timeout: 120_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const host = start();
  const url = await host.ready;
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  try {
    const page = await browser.newPage({ locale: 'en-US' });
    await page.goto(url.href);

    const welcome = page.getByRole('dialog', { name: 'Preview Notice' });
    await welcome.getByRole('button', { name: 'Continue', exact: true }).click();
    const signIn = page.getByRole('dialog', { name: 'Get started', exact: true });
    await signIn.getByRole('button', { name: 'Add API Key', exact: true }).click();
    const credential = page.getByRole('dialog', { name: 'Add an API key to get started' });
    await credential.getByRole('button', { name: 'Configure later', exact: true }).click();
    await credential.waitFor({ state: 'hidden' });

    const openWorkbench = page.getByRole('button', { name: '语义工作台', exact: true });
    const returnToSession = page.getByRole('button', { name: '返回会话', exact: true });
    const selectedSession = page.locator('[data-row-key^="session:"][aria-selected="true"]');
    await page.getByRole('button', { name: 'New session', exact: true }).last().click();
    const session = await selectedSession.getAttribute('data-row-key');
    assert.match(session, /^session:.+/u);
    assert.ok((await stat(join(home, 'deepseek-harness', 'default-workspace'))).isDirectory());

    const statusRoute = '**/api/semantic-workbench.status';
    const deferred = Promise.withResolvers();
    const waitForStatus = (text) => page.getByRole('status').filter({ hasText: text }).waitFor();
    await page.route(statusRoute, async (route) => {
      await deferred.promise;
      await route.continue();
    });
    try {
      await openWorkbench.click();
      await waitForStatus('正在读取语义服务状态');
      const response = page.waitForResponse((response) => response.url().endsWith('/api/semantic-workbench.status'));
      deferred.resolve();
      const status = await response;
      assert.equal(status.status(), 200);
      assert.deepEqual(await status.json(), { ready: true });
      await waitForStatus('语义服务已就绪');
    } finally {
      deferred.resolve();
    }
    await returnToSession.click();
    await returnToSession.waitFor({ state: 'hidden' });
    assert.equal(await selectedSession.getAttribute('data-row-key'), session);

    await page.unroute(statusRoute);
    await page.route(statusRoute, (route) => route.fulfill({ status: 503 }));
    await openWorkbench.click();
    await waitForStatus('无法读取语义服务状态');
    await returnToSession.click();
    await returnToSession.waitFor({ state: 'hidden' });
    assert.equal(await selectedSession.getAttribute('data-row-key'), session);
  } finally {
    await browser.close();
  }
});
