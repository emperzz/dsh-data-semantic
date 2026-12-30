import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { KnowledgeStore, validateCatalog } from 'dsh-semantic-core';
import { openWorkbenchPage } from './support/workbench.mjs';
import { hostFixture } from './support/dev-host.mjs';
import { ordersFixture } from './support/orders-fixture.mjs';
import { proposalModel } from './support/proposal-model.mjs';

const question = '请帮我维护 orders 表的语义知识';
const assetId = 'sales.orders';
const evidence = [
  { source: 'ddl', locator: 'sales.sqlite#orders', detail: 'order_id 与 line_no 构成联合主键' },
  { source: 'query_log', detail: '样本保留前导零，支付含义待确认' },
];

function toolText(result) {
  assert.ok(result && !result.is_error, JSON.stringify(result));
  return typeof result.content === 'string' ? result.content : result.content.map(({ text }) => text).join('\n');
}

function toolJson(result) {
  const text = toolText(result);
  return JSON.parse(text.slice(text.indexOf('{')));
}

test('locked DSH follows one maintenance request through a published orders import in the native session',
  { timeout: 150_000 }, async (t) => {
    const { home, start } = await hostFixture(t);
    const { sources } = ordersFixture(home);
    // Keep the configured source and start with an independent, empty knowledge directory.
    const root = join(home, 'empty-catalog');
    const store = new KnowledgeStore(root);
    const policy = store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'fixture-owner', owner: true });
    assert.deepEqual(store.list('asset'), []);
    assert.deepEqual(store.list('field'), []);

    let sample, databaseId, asset, fields, candidate_ref, changeId;
    const fieldDrafts = [
      ['order_id', 'identifier', '订单标识，保留原始文本。'],
      ['line_no', 'identifier', '联合主键中的行号。'],
      ['status', 'text', '订单行的状态文本。'],
      ['note', 'text', '订单行的备注。'],
    ].map(([name, semantic_type, description]) => ({ name, semantic_type, description }));
    const expectations = [
      ['maintenance', 'skill', { name: 'semantic-maintenance' }, (result) => {
        assert.match(toolText(result), /semantic-source-profiling/u);
        assert.match(toolText(result), /判断是否值得改/u);
        assert.match(toolText(result), /不授权另建领域卡或指标/u);
      }],
      ['profiling', 'skill', { name: 'semantic-source-profiling' }, (result) => {
        assert.match(toolText(result), /不逐轮、逐列重查.*只重核受影响的部分/u);
      }],
      ['modeling', 'skill', { name: 'semantic-field-modeling' }, (result) => {
        assert.match(toolText(result), /编号文本相同只说明值相同/u);
      }],
      ['discover', 'list_sqlite_databases', {}, (result) => {
        const { configured, databases: [database] } = toolJson(result);
        assert.equal(configured, true);
        assert.match(database.path, /sales\.sqlite$/u);
        databaseId = database.id;
      }],
      ['schema', 'get_sqlite_schema', () => ({ database_id: databaseId, table: 'orders' }), (result) => {
        const { relations } = toolJson(result);
        assert.deepEqual(relations.map(({ name }) => name), ['orders']);
        assert.deepEqual(relations[0].columns.map(
          ({ name, type, primaryKeyPosition }) => [name, type, primaryKeyPosition]),
        [['order_id', 'TEXT', 1], ['line_no', 'INTEGER', 2], ['status', 'TEXT', 0], ['note', 'TEXT', 0]]);
      }],
      ['sample', 'query_sqlite', () => ({ database_id: databaseId, sql:
        'SELECT order_id, line_no, status, note FROM orders ORDER BY order_id, line_no LIMIT 10' }), (result) => {
        sample = toolJson(result);
        const { query_ref, rows } = sample;
        assert.match(query_ref, /^q_[0-9]{12}$/u);
        evidence[1].query_ref = query_ref;
        assert.deepEqual(rows, [['0012', 1, 'paid', null], ['0012', 2, 'paid', 'gift'], ['12', 1, 'unpaid', null]]);
      }],
      ['search', 'search_knowledge', { kind: 'asset', query: 'orders' }, (result) => {
        assert.deepEqual(toolJson(result).matches, []);
      }],
      ['open', 'list_knowledge_changes', { kind: 'asset', document_id: assetId, status: 'open' }, (result) => {
        assert.deepEqual(toolJson(result).changes, []);
      }],
      ['resolve-fields', 'search_knowledge', { kind: 'field', queries: ['order_id', 'line_no', 'status', 'note'].map((name) =>
        ({ key: name, query: name })) }, (result) => {
        assert.deepEqual(toolJson(result).items.map(({ status }) => status), Array(4).fill('no_match'));
      }],
      ['asset-skill', 'skill', { name: 'semantic-asset-maintenance' }, (result) => {
        assert.match(toolText(result), /submit_asset_proposal/u);
        assert.match(toolText(result), /只有明确加工链路才填 upstream/u);
      }],
      ['proposal-skill', 'skill', { name: 'semantic-proposal-tools' }, (result) => assert.match(toolText(result), /get_knowledge_change/u)],
      ...['asset', 'field'].map((kind) => [`schema-${kind}`, 'get_knowledge_schema', { kind }, (result) => {
        assert.equal(toolJson(result).kind, kind);
      }]),
      ['preflight-order-id', 'validate_knowledge_candidate', { include_candidate: true, kind: 'field', operation: 'create',
        field: fieldDrafts[0] }, (result) => {
        const { ok, candidate } = toolJson(result);
        assert.equal(ok, true);
        assert.match(candidate.id, /^[0-9A-Z]{26}$/u);
        fields = [candidate];
      }],
      ['preflight-fields', 'validate_knowledge_candidate', { include_candidate: true, entries:
        fieldDrafts.slice(1, -1).map(field => ({ key: field.name, kind: 'field', operation: 'create', field })) }, (result) => {
        fields.push(...toolJson(result).items.map(({ ok, candidate, document }) => {
          assert.equal(ok, true);
          assert.equal(document.id, candidate.id);
          assert.match(candidate.id, /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/u);
          return candidate;
        }));
        assert.deepEqual(store.list('field'), []);
        assert.deepEqual(store.listWorkbenchChanges(), []);
        fields.push({ ...fieldDrafts.at(-1), id: '@note' });
        asset = { id: assetId, database: 'sales', table_name: 'orders', kind: 'table',
          source_system: 'sqlite', grain: '一个订单标识下的一行', grain_columns: [['order_id', 'line_no']],
          columns: fields.map(({ id, name }, index) => ({ name, data_type: index === 1 ? 'INTEGER' : 'TEXT', field_id: id })) };
      }],
      ['preflight-import', 'validate_knowledge_candidate', () => ({ kind: 'asset', operation: 'create', asset, fields }), (result) => {
        const check = toolJson(result);
        assert.ok(check.ok, JSON.stringify(check.diagnostics));
        candidate_ref = check.candidate_ref;
        assert.match(candidate_ref, /^c_[a-f0-9]{24}$/u);
        assert.equal(check.candidate, undefined);
        const noteId = check.local_ids['@note'];
        assert.match(noteId, /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/u);
        fields.at(-1).id = noteId;
        asset.columns.at(-1).field_id = noteId;
        assert.deepEqual(store.list('field'), []);
        assert.deepEqual(store.listWorkbenchChanges(), []);
      }],
      ['submit', 'submit_asset_proposal', () => ({ candidate_ref, evidence,
        rationale: '登记经 SQLite 结构和样本核对的订单表及四个源字段' }), (result) => {
        const match = /资产提案 ([0-9A-Z]{26}) · sales\.orders · 已自动应用/u.exec(toolText(result));
        assert.ok(match, toolText(result));
        changeId = match[1];
        const check = toolJson(result);
        assert.equal(check.verified, true);
        assert.equal(check.approved.length, 5);
      }],
      ['verify', 'get_knowledge_change', () => ({ ids: [changeId, 'missing'], view: 'verify' }), (result) => {
        const [checked, missing] = toolJson(result).items;
        assert.equal(checked.id, changeId);
        assert.equal(checked.verified, true);
        assert.equal(checked.evidence, undefined);
        assert.equal(checked.comparison, 'match');
        assert.equal(checked.compared, 1 + fields.length);
        assert.equal(missing.read, 'not_found');
      }],
      ['read-change', 'get_knowledge_change', () => ({ id: changeId }), (result) => {
        const { change, candidate, diagnostics } = toolJson(result);
        assert.equal(change.id, changeId);
        assert.equal(change.status, 'applied');
        assert.equal(change.review.automatic, true);
        assert.equal(change.evidence[1].query_ref, evidence[1].query_ref);
        assert.equal(change.evidence[1].query.sql, 'SELECT order_id, line_no, status, note FROM orders ORDER BY order_id, line_no LIMIT 10');
        assert.deepEqual(change.evidence[1].query.rows, sample.rows);
        assert.deepEqual(change.apply.after, asset);
        assert.deepEqual(change.apply.fields_after, fields);
        assert.deepEqual(candidate, asset);
        assert.deepEqual(diagnostics, []);
      }],
      ['read-asset', 'get_knowledge', { kind: 'asset', id: assetId }, (result) => {
        assert.deepEqual(toolJson(result).document, { ...asset,
          columns: asset.columns.map((column, i) => ({ ...column, field_id: fields[i].name })) });
      }],
      ['read-fields', 'get_knowledge', () => ({ kind: 'field', ids: fields.map(field => field.name) }),
        (result) => {
          const { items } = toolJson(result);
          assert.ok(items.every(item => item.read_ref));
          assert.equal(new Set(items.map(item => item.read_ref)).size, fields.length);
          assert.deepEqual(items.map(({ read_ref, ...item }) => item), fields.map(document => ({ status: 'ok', document })));
        }],
    ];
    const answer = (id) => `已自动应用 sales.orders（${id}）。已核对四列与联合粒度，状态完整值域和业务口径待确认。`;
    const model = await proposalModel(t, (blocks) => {
      const receipt = blocks.find(({ type }) => type === 'tool_result');
      let next = 0;
      if (receipt) {
        const previous = expectations.findIndex(([key]) => receipt.tool_use_id === `semantic-${key}`);
        assert.notEqual(previous, -1, JSON.stringify(receipt));
        expectations[previous][3](receipt);
        next = previous + 1;
      } else if (!blocks.some(({ type, text }) => type === 'text' && text === question)) {
        return undefined;
      }
      if (next === expectations.length) return { answer: answer(changeId) };
      const [key, tool, input] = expectations[next];
      return { key, tool, args: typeof input === 'function' ? input() : input };
    });
    const host = start(0, { SEMANTIC_CATALOG_ROOT: root, DEEPSEEK_BASE_URL: model.baseURL,
      DEEPSEEK_API_KEY: 'semantic-maintenance-browser-key' });
    const page = await openWorkbenchPage(t, await host.ready, { timeout: 20_000 });
    const button = (name) => page.getByRole('button', { name, exact: true }).last();
    const session = () => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current')).sessionId);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
    const initialSession = await session();
    await button('新建 Semantic').click();
    await page.waitForFunction((initial) => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId !== initial, initialSession);
    await button('Semantic').waitFor();
    const current = await session();
    await button('收起会话').click();
    await page.locator('.sw-native-sidebar').getByRole('button', { name: '语义工作台', exact: true }).click();
    await button('展开会话').click();
    assert.equal(await session(), current);
    const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
    await composer.fill(question);
    await composer.press('Enter');
    await page.getByText(/^已自动应用 sales\.orders（[0-9A-Z]{26}）/u).waitFor().catch((error) => {
      throw new Error(JSON.stringify({ turns: model.turns, errors: model.errors }), { cause: error });
    });
    await page.getByText(answer(changeId), { exact: true }).waitFor();
    assert.deepEqual(model.turns, expectations.map(([key]) => ({ key, declared: true })));
    assert.deepEqual(model.errors, []);

    const [change] = store.listWorkbenchChanges();
    assert.equal(store.listWorkbenchChanges().length, 1);
    assert.equal(change.id, changeId);
    assert.equal(change.origin, 'agent');
    assert.equal(change.dsh_session_id, current);
    assert.equal(change.review.policy.version, policy.version);
    const [, { query, ...bound }] = change.evidence;
    assert.deepEqual(change.evidence[0], evidence[0]);
    assert.deepEqual(bound, evidence[1]);
    const { database_id, sql, ...visible } = query;
    assert.match(databaseId, /^d_\d{12}$/u);
    assert.equal(database_id, (await sources.list()).databases[0].id);
    assert.equal(sql, 'SELECT order_id, line_no, status, note FROM orders ORDER BY order_id, line_no LIMIT 10');
    assert.deepEqual({ ...visible, query_ref: bound.query_ref }, sample);
    assert.deepEqual(store.get('asset', assetId), change.apply.after);
    for (const field of change.apply.fields_after) assert.deepEqual(store.get('field', field.id), field);
    assert.equal(validateCatalog(root).ok, true);

    await button('收起会话').click();
    await page.getByRole('navigation', { name: '语义工作台导航' }).getByRole('button', { name: '资产', exact: true }).click();
    await button('刷新资产列表').click();
    await page.getByRole('table', { name: '资产列表' }).getByRole('button', { name: assetId, exact: true }).click();
    const audit = page.getByRole('region', { name: '资产历史' }).locator('details').filter({ hasText: changeId });
    await audit.locator('summary').click();
    await audit.getByRole('button', { name: '查看资产依赖包', exact: true }).click();
    const detail = page.getByRole('region', { name: '提案详情', exact: true });
    await detail.getByText(/核对 SQL 的条件和结果.*业务规则还需独立依据/u).waitFor();
    await detail.getByText(bound.query_ref, { exact: false }).click();
    await detail.getByText(sql, { exact: true }).waitFor();
    await detail.getByText(/gift/u).first().waitFor();
    await detail.getByRole('button', { name: '打开来源会话', exact: true }).click();
    await page.getByText(question, { exact: true }).filter({ visible: true }).first().waitFor();
    assert.equal(await session(), current);
  });
