export const changeAction = (view, target, status) => {
  const rows = view.getByRole('row').filter({ hasText: target });
  return (status ? rows.filter({ hasText: status }) : rows).getByRole('button');
};
export const backToChanges = (view) => view.getByRole('button', { name: '返回变更列表', exact: true }).click();

export async function currentSession(page) {
  const saved = await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  return `session:${await saved.jsonValue()}`;
}
