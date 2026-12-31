import assert from 'node:assert/strict';
import { mkdir, readFile, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { KnowledgeStore } from 'dsh-semantic-core';
import { openWorkbenchPage } from './support/workbench.mjs';
import { hostFixture } from './support/dev-host.mjs';
import { interruptStoreWrite } from './support/interrupt-store-write.mjs';
import { proposalModel } from './support/proposal-model.mjs';
import { seedDocument } from './support/seed-document.mjs';

test('locked DSH discovers and submits knowledge, then a new Semantic session finds an interrupted approval', { timeout: 150_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const catalogRoot = join(home, 'catalog');
  const store = new KnowledgeStore(catalogRoot);
  const field = { id: '01K00000000000000000000001', name: 'order_id',
    aliases: ['订单编号', '共享编号'], semantic_type: 'identifier' };
  const second = { ...field, id: '01K00000000000000000000002', name: 'return_id', aliases: ['共享编号'] };
  const asset = { id: 'analytics.orders', database: 'analytics', table_name: 'orders',
    kind: 'table', source_system: 'mysql', columns: [{ name: 'physical_order_key', data_type: 'bigint', field_id: field.id }] };
  seedDocument(catalogRoot, 'field', field);
  seedDocument(catalogRoot, 'field', second);
  seedDocument(catalogRoot, 'asset', asset);
  const candidate = { ...asset, id: 'analytics.order_items', table_name: 'order_items' };
  const byName = document => ({ ...document, columns: [{ ...document.columns[0], field_id: field.name }] });
  const invalid = { ...candidate, columns: [{ ...candidate.columns[0], field_id: '01K00000000000000000000099' }] };
  const pending = { kind: 'asset', document_id: candidate.id };
  const calls = {
    'search-published': ['search_knowledge', { kind: 'asset', query: '订单编号' }],
    'search-empty': ['search_knowledge', { kind: 'field', query: 'none-at-all' }],
    'read-published': ['get_knowledge', { kind: 'asset', id: asset.id }],
    'read-names': ['get_knowledge', { kind: 'field', ids: [field.name, second.id] }],
    'read-missing': ['get_knowledge', { kind: 'field', id: '01K00000000000000000000099' }],
    'resolve-fields': ['search_knowledge', { kind: 'field', queries: [
      { key: '精准', query: '订单编号' }, { key: '歧义', query: '共享编号' }, { key: '缺失', query: '未登记' },
    ] }],
    'read-contract': ['get_knowledge_schema', { kind: 'asset' }],
    'preflight-error': ['validate_knowledge_candidate', { kind: 'asset', operation: 'create', asset: invalid }],
    'preflight-fixed': ['validate_knowledge_candidate', { kind: 'asset', operation: 'create', asset: byName(candidate), include_candidate: true }],
    'submit-fixed': ['submit_asset_proposal', { rationale: '复用已登记订单编号' }],
    'list-pending': ['list_knowledge_changes', pending],
    'find-open': ['list_knowledge_changes', { ...pending, status: 'open' }],
    'read-interrupted': ['get_knowledge', { kind: 'asset', id: candidate.id }],
    'read-batch': ['get_knowledge', { kind: 'asset', ids: [candidate.id, asset.id] }],
    inventory: ['list_knowledge', { kind: 'asset', database: 'analytics' }],
    expand: ['get_knowledge', { kind: 'asset', ids: [candidate.id, asset.id], expand: 'references', view: 'full' }],
    locate: ['get_knowledge', { kind: 'asset', ids: [candidate.id, asset.id], expand: 'references', view: 'ids' }],
    impact: ['get_knowledge', { kind: 'field', id: field.name, expand: 'referenced_by', recursive: true }],
    'find-settled': ['list_knowledge_changes', { ...pending, status: 'open' }],
    'read-history': ['list_knowledge_changes', { ...pending, status: 'all' }],
    'read-settled': ['get_knowledge', { kind: 'asset', id: candidate.id }],
  };
  const args = Object.fromEntries(Object.entries(calls).map(([key, [, value]]) => [key, value]));
  const model = await proposalModel(t, args, (key) => calls[key]?.[0]);
  const host = start(0, { SEMANTIC_CATALOG_ROOT: catalogRoot, DEEPSEEK_BASE_URL: model.baseURL,
    DEEPSEEK_API_KEY: 'semantic-browser-test-key' });
  const url = await host.ready;
  const page = await openWorkbenchPage(t, url, { timeout: 15_000, timezoneId: 'Asia/Shanghai', colorScheme: 'light' });
  await page.getByRole('button', { name: 'New session', exact: true }).last().click();
  const readSession = () => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  const session = await readSession();
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
  const finished = page.getByText('Synthetic model turn finished.', { exact: true });
  const evidenceDir = process.env.SEMANTIC_DISCOVERY_EVIDENCE_DIR;
  if (evidenceDir) await mkdir(evidenceDir, { recursive: true });
  let turn = 0;
  async function send(key, proof, evidence) {
    await composer.fill(key);
    await composer.press('Enter');
    await finished.nth(turn++).waitFor();
    const block = model.results.find(({ tool_use_id }) => tool_use_id === `semantic-${key}`);
    assert.ok(block, key);
    if (proof) assert.match(JSON.stringify(block.content), proof, key);
    if (evidence) {
      await page.getByText(/^Completed in /u).last().click();
      await page.getByText('Called tools', { exact: true }).last().click();
      const receipt = page.getByText(new RegExp(`^${calls[key][0]}(?: ·|$)`, 'u')).last();
      await receipt.click();
      const visible = page.getByText(proof).last();
      await visible.waitFor();
      if (evidenceDir) {
        await visible.evaluate((element) => element.scrollIntoView({ block: 'start' }));
        await page.screenshot({ path: join(evidenceDir, evidence), animations: 'disabled' });
      }
    }
    return block;
  }

  await send('search-published', /physical_order_key/u, 'dsh-search.png');
  await send('search-empty', /未找到匹配的已发布知识/u, 'dsh-empty.png');
  await send('read-published', /physical_order_key/u);
  await send('read-names', new RegExp(field.id, 'u'));
  await send('read-missing', /KNOWLEDGE_NOT_FOUND/u);
  const fields = await send('resolve-fields', /no_match/u, 'dsh-batch-fields.png');
  assert.equal(JSON.parse(fields.content[0].text.split('\n').at(-1)).items.find(item => item.key === '缺失').status, 'no_match');
  await send('read-contract', /source_system/u);
  await send('preflight-error', /CATALOG_MISSING_FIELD/u, 'dsh-preflight-error.png');
  const checked = await send('preflight-fixed', /预检通过/u, 'dsh-preflight-passed.png');
  args['submit-fixed'].candidate_ref = JSON.parse(checked.content[0].text.split('\n').at(-1)).candidate_ref;
  assert.deepEqual(store.listWorkbenchChanges(), []);
  await send('submit-fixed', /待审/u);
  const [change] = store.listWorkbenchChanges();
  assert.deepEqual(change.proposal, candidate);
  assert.equal(change.document.id, candidate.id);
  assert.equal(change.dsh_session_id, session);
  await send('list-pending', new RegExp(change.id, 'u'));
  calls['read-change'] = ['get_knowledge_change'];
  args['read-change'] = { id: change.id };
  await send('read-change', /复用已登记订单编号/u);
  assert.equal(store.listWorkbenchChanges().length, 1);
  assert.ok(model.turns.every(({ declared }) => declared));
  assert.deepEqual(model.errors, []);

  await page.getByRole('button', { name: '收起会话', exact: true }).click();
  await page.getByRole('navigation', { name: '语义工作台导航' }).getByRole('button', { name: '变更', exact: true }).click();
  const changes = page.getByRole('region', { name: '变更', exact: true });
  await changes.getByRole('button', { name: `审核 ${candidate.id}`, exact: true }).click();
  const detail = changes.getByRole('region', { name: '提案详情', exact: true });
  await detail.getByText('复用已登记订单编号', { exact: true }).waitFor();
  if (evidenceDir) await page.screenshot({ path: join(evidenceDir, 'dsh-review.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 850 });
  await detail.getByRole('button', { name: '打开来源会话' }).press('Enter');
  await composer.waitFor();
  assert.equal(await readSession(), session);
  if (evidenceDir) await page.screenshot({ path: join(evidenceDir, 'dsh-narrow-session.png'), animations: 'disabled' });

  // The original session submitted the proposal. The new session only knows the asset ID.
  await page.setViewportSize({ width: 1440, height: 900 });
  interruptStoreWrite(catalogRoot, 2, 'approveAssetCreation', change.id, { by: 'first-owner' });
  const auditPath = join(catalogRoot, 'changes', change.id + '.yaml');
  const audit = await readFile(auditPath);
  await changes.getByRole('button', { name: '刷新', exact: true }).click();
  await detail.getByText('批准待结算', { exact: true }).waitFor();
  await page.getByRole('button', { name: '新建 Semantic', exact: true }).last().click();
  await page.waitForFunction((old) => {
    const id = JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId;
    return id && id !== old;
  }, session);
  await page.getByRole('button', { name: 'Semantic', exact: true }).last().waitFor();
  const nextSession = await readSession();
  turn = 0;
  const json = ({ content }) => {
    const text = typeof content === 'string' ? content : content.map(({ text }) => text).join('\n');
    return JSON.parse(text.slice(text.indexOf('{')));
  };
  const open = json(await send('find-open', /待结算/u));
  assert.equal(open.total, 1);
  assert.equal(open.truncated, false);
  const [found] = open.changes;
  assert.equal(found.status, 'applying');
  assert.equal(found.dsh_session_id, session);
  assert.equal(found.id, change.id);
  calls['read-original'] = ['get_knowledge_change'];
  args['read-original'] = { id: found.id };
  const detailReceipt = json(await send('read-original', /CHANGE_NOT_SETTLED/u));
  const actual = json(await send('read-interrupted', new RegExp('待结算变更 ' + found.id, 'u'), 'dsh-applying.png'));
  assert.equal(actual.applying_changes[0].id, found.id);
  assert.deepEqual(actual.document, byName(candidate));
  assert.deepEqual(detailReceipt.change.apply.after, candidate);
  const batch = json(await send('read-batch', /待结算变更.*请勿重提.*get_knowledge_change.*所有者/u));
  assert.deepEqual(batch.applying_changes, actual.applying_changes);
  assert.deepEqual(batch.items.map(item => item.document), [byName(candidate), byName(asset)]);
  const inventory = json(await send('inventory', /待结算变更/u));
  assert.deepEqual(inventory.applying_changes, actual.applying_changes);
  assert.equal(inventory.total, 2);
  assert.equal(inventory.unresolved, 1);
  const expanded = json(await send('expand', /待结算变更/u));
  assert.equal(expanded.unresolved, 1);
  assert.equal(actual.read_ref, undefined);
  assert.equal(expanded.items[0].read_ref, undefined);
  assert.match(expanded.items[1].read_ref, /^r_/u);
  assert.deepEqual(expanded.applying_changes, actual.applying_changes);
  assert.deepEqual(expanded.items.map(item => item.document), [byName(candidate), byName(asset), field]);
  const located = json(await send('locate', /待结算变更/u));
  assert.deepEqual(located.items, ['asset:' + asset.id, 'field:' + field.id]);
  assert.equal(located.total, 3);
  assert.deepEqual(located.applying_changes, actual.applying_changes);
  assert.doesNotMatch(JSON.stringify(located), /read_ref|read_meta|via/u);
  const impact = json(await send('impact', /待结算变更/u));
  assert.deepEqual(impact.applying_changes, actual.applying_changes);
  assert.equal(impact.scope.view, 'summary');
  assert.equal(impact.total, 3);
  assert.ok(impact.items.every(item => !item.document && !item.read_ref));
  assert.deepEqual(impact.items[1].via[0].to, { kind: 'field', id: field.id });
  assert.deepEqual(await readFile(auditPath), audit);
  assert.deepEqual(store.listWorkbenchChanges(), [detailReceipt.change]);
  // Only the fixture owner clears the interrupted child process's empty lock and resumes in the workbench.
  await rmdir(join(catalogRoot, '.write-lock'));
  await detail.getByRole('button', { name: '继续批准', exact: true }).click();
  await detail.getByRole('button', { name: '确认批准', exact: true }).click();
  await detail.getByText('已批准', { exact: true }).waitFor();
  assert.deepEqual(store.getAssetCreation(found.id), { ...detailReceipt.change, status: 'applied' });
  const settledOpen = json(await send('find-settled'));
  assert.deepEqual(settledOpen.changes, []);
  assert.equal(settledOpen.total, 0);
  assert.equal(settledOpen.truncated, false);
  const history = json(await send('read-history', /复用已登记订单编号/u));
  assert.deepEqual(history.changes.map(item => [item.id, item.status, item.dsh_session_id]), [[change.id, 'applied', session]]);
  const { read_ref, ...settled } = json(await send('read-settled', /physical_order_key/u));
  assert.match(read_ref, /^r_/u);
  assert.deepEqual(settled, { kind: 'asset', document: byName(candidate) });
  assert.equal(await readSession(), nextSession);
  assert.deepEqual(model.errors, []);
});
