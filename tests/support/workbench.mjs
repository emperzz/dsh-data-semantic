import { chromium } from 'playwright';

export async function openWorkbenchPage(t, url, { timeout, waitUntil, ...options } = {}) {
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 }, ...options });
  if (timeout !== undefined) page.setDefaultTimeout(timeout);
  await page.goto(url.href, { waitUntil });
  await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue', exact: true }).click();
  return page;
}

export const changeAction = (view, target, status) => {
  const rows = view.getByRole('row').filter({ hasText: target });
  return (status ? rows.filter({ hasText: status }) : rows).getByRole('button');
};
export const backToChanges = (view) => view.getByRole('button', { name: '返回变更列表', exact: true }).click();

export async function currentSession(page) {
  const saved = await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  return `session:${await saved.jsonValue()}`;
}
