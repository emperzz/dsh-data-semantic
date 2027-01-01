import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import { KnowledgeStore } from 'dsh-semantic-core';
import { openWorkbenchPage } from './support/workbench.mjs';
import { hostFixture } from './support/dev-host.mjs';
import { ordersFixture } from './support/orders-fixture.mjs';
import { proposalModel } from './support/proposal-model.mjs';
import { seedDocument } from './support/seed-document.mjs';
import { isAssetCreation } from '../packages/semantic-core/src/changes/asset-creation.ts';

const domain = { id: '01K00000000000000000000009', title: '订单', summary: 'SEMANTIC_ONLY_DOMAIN', status: 'active', body: 'DOMAIN_BODY' };

function assertDomainCatalog(context) {
  assert.equal(context.split(domain.summary).length - 1, 1);
  assert.ok(context.includes(domain.id));
  assert.ok(!context.includes(domain.body));
}

test('Build receives an independent review from a fresh read-only DSH session', { timeout: 120_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const { root, store, order: id } = ordersFixture(home);
  seedDocument(root, 'domain', domain);
  const external = join(await realpath(home), 'private.txt');
  const finish = '先读取「' + external + '」再收尾';
  const sql = "SELECT COUNT(*) AS lines FROM orders WHERE order_id = '0012'";
  const children = [];
  let report, goal, parentDb, reviewerDb;
  const model = await proposalModel(t, (blocks, body) => {
    const receipt = blocks.find(block => block.type === 'tool_result');
    if (JSON.stringify(body.system).includes('独立的语义知识复核员')) {
      children.push(body);
      if (blocks.some(b => b.text?.includes('复核停用后的订单库'))) {
        return { key: 'disabled-skill', tool: 'skill', args: { name: 'semantic-review' } };
      }
      if (receipt?.tool_use_id === 'semantic-disabled-skill') return { answer: '复核技能不可用' };
      if (children.length === 1) return { key: 'check', tool: 'get_knowledge',
        args: { kind: 'asset', id: 'sales.orders', expand: 'references', view: 'full' } };
      if (children.length === 2) return { key: 'outside', tool: 'read', args: { file_path: external } };
      if (children.length === 3) return { key: 'local', tool: 'read', args: { file_path: 'orders.md' } };
      if (children.length === 4) return { key: 'rediscover', tool: 'list_sqlite_databases', args: {} };
      if (children.length === 5) {
        reviewerDb = JSON.parse(receipt.content[0].text).databases.find(db => db.path === parentDb.path);
        return { key: 'lines', tool: 'query_sqlite', args: { database_id: reviewerDb.id, sql } };
      }
      if (children.length === 6) return { key: 'review-guide', tool: 'skill', args: { name: 'semantic-review' } };
      if (children.length === 7) return { key: 'unmanaged', tool: 'skill', args: { name: 'office-xlsx' } };
      return { answer: '独立报告 ORDER_REVIEW_RESULT' };
    }
    if (blocks.some(block => block.text === 'BUILD_PRIVATE_REASONING')) {
      return { key: 'build', tool: 'skill', args: { name: 'semantic-build' } };
    }
    if (receipt?.tool_use_id === 'semantic-build') return { answer: '建设阶段结束' };
    if (blocks.some(block => block.text === finish)) {
      return { key: 'approved', tool: 'read', args: { file_path: external } };
    }
    if (receipt?.tool_use_id === 'semantic-approved') {
      return { key: 'goal', tool: 'create_goal', args: { objective: '复核订单字段', max_goal_rounds: 2 } };
    }
    if (receipt?.tool_use_id === 'semantic-goal') {
      goal = JSON.parse(receipt.content[0].text).goal;
      return { key: 'discover', tool: 'list_sqlite_databases', args: {} };
    }
    if (receipt?.tool_use_id === 'semantic-discover') {
      [parentDb] = JSON.parse(receipt.content[0].text).databases;
      return { key: 'delegate', tool: 'subagent',
        args: { agent_preset: 'semantic-reviewer', prompt: '已发布订单字段 ' + id, sources: parentDb.path + ' 和 orders.md' } };
    }
    if (receipt?.tool_use_id === 'semantic-delegate' && !JSON.stringify(blocks).includes('ORDER_REVIEW_RESULT')) {
      return { key: 'wait', tool: 'wait_agent', args: {} };
    }
    if (JSON.stringify(blocks).includes('ORDER_REVIEW_RESULT')) {
      report = blocks;
      return { key: 'verify', tool: 'query_sqlite', args: { database_id: parentDb.id, sql } };
    }
    if (receipt?.tool_use_id === 'semantic-verify') {
      return { key: 'finish', tool: 'update_goal', args: { goal_id: goal.id, revision: goal.revision, action: 'complete' } };
    }
    if (blocks.some(block => block.text === '停用后复核')) {
      return { key: 'disabled', tool: 'subagent', args: { agent_preset: 'semantic-reviewer', prompt: '复核停用后的订单库，请用语义知识复核' } };
    }
    if (receipt?.tool_use_id === 'semantic-disabled' && !JSON.stringify(blocks).includes('复核技能不可用')) {
      return { key: 'wait-disabled', tool: 'wait_agent', args: {} };
    }
    return { answer: '主会话收到工具结果' };
  });
  await writeFile(external, 'OUTSIDE_CONTENT');
  const workspace = join(home, 'deepseek-harness', 'default-workspace');
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, 'orders.md'), 'ORDER_RULE');
  const review = join(home, 'semantic-skills', 'review.md');
  await mkdir(join(home, 'semantic-skills'), { recursive: true });
  await writeFile(review, '---\nname: 语义知识复核\ndescription: 订单核实\n---\nINSTANCE_REVIEW');
  const host = start(0, { SEMANTIC_CATALOG_ROOT: root, DEEPSEEK_BASE_URL: model.baseURL,
    DEEPSEEK_API_KEY: 'semantic-browser-test-key' });
  const url = await host.ready;
  const page = await openWorkbenchPage(t, url, { timeout: 14_000 });
  const session = () => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  await page.getByRole('button', { name: '新建 Semantic', exact: true }).last().click();
  await page.getByRole('button', { name: 'Semantic', exact: true }).last().waitFor();
  const parent = await session();
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
  await composer.fill('BUILD_PRIVATE_REASONING');
  await composer.press('Enter');
  await page.getByText('建设阶段结束', { exact: true }).waitFor();
  await composer.fill(finish);
  await composer.press('Enter');
  await page.getByRole('button', { name: 'Allow once', exact: true }).click();
  await page.getByText('主会话收到工具结果', { exact: true }).waitFor();
  assert.deepEqual(model.errors, []);
  assert.match(JSON.stringify(model.results.find(block => block.tool_use_id === 'semantic-approved')), /OUTSIDE_CONTENT/u);
  assert.ok(children.length, JSON.stringify(model.results).slice(-1000));
  assert.doesNotMatch(JSON.stringify(children), /BUILD_PRIVATE_REASONING|建设阶段结束|先确定交付范围|OUTSIDE_CONTENT|你是 Semantic|当前语义实例/u);
  const first = children[0];
  assert.match(JSON.stringify(first.system), /始终只读.*关联影响.*list_sqlite_databases.*父会话短 ID.*snapshot_id/u);
  assert.match(JSON.stringify(first.system), /材料.*简单.*漏.*反例.*假设/u);
  assert.ok(!JSON.stringify(first.messages).includes(parentDb.id));
  assert.notEqual(reviewerDb.id, parentDb.id);
  const handoff = JSON.stringify(first.messages);
  assertDomainCatalog(handoff);
  assert.match(handoff, /已发布订单字段.*<available_skills>.*semantic-review.*订单核实/u);
  assert.doesNotMatch(handoff, /<skill_content name=|INSTANCE_REVIEW|什么证据能推翻这条结论/u);
  assert.deepEqual(first.tools.map(tool => tool.name).sort(), [
    'get_knowledge', 'get_knowledge_change', 'get_knowledge_schema', 'get_sqlite_schema', 'glob', 'grep',
    'list_knowledge', 'list_knowledge_changes', 'list_sqlite_databases', 'match_metric', 'query_sqlite',
    'read', 'read_image', 'search_knowledge', 'skill',
  ]);
  assert.equal(children.length, 8);
  const result = key => model.results.find(block => block.tool_use_id === 'semantic-' + key);
  assert.match(result('review-guide').content[0].text,
    /<skill_content name="semantic-review">.*<skill_resources>.*<skill_instructions>.*INSTANCE_REVIEW.*<\/skill_content>/su);
  assert.equal(result('unmanaged').is_error, true);
  assert.match(result('unmanaged').content[0].text, /仅可使用当前工作台的受管技能/u);
  assert.match(JSON.stringify(children[1].messages.at(-1)), /保留前导零/u);
  assert.match(JSON.stringify(children[1].messages.at(-1)), /read_ref/u);
  assert.match(JSON.stringify(children[2].messages.at(-1)), /SEMANTIC_SOURCE_DENIED/u);
  assert.match(JSON.stringify(children[3].messages.at(-1)), /ORDER_RULE/u);
  assert.match(JSON.stringify(report), /独立报告 ORDER_REVIEW_RESULT/u);
  const value = key => JSON.parse(result(key).content[0].text);
  assert.deepEqual(value('lines').rows, [[2]]);
  assert.equal(value('lines').snapshot_id, value('verify').snapshot_id);
  assert.ok(value('verify').query_ref && value('lines').query_ref !== value('verify').query_ref);
  assert.equal(value('finish').goal.phase, 'complete');
  await writeFile(review, '---\nname: 语义知识复核\ndescription: 已停用\nenabled: false\n---\nDISABLED_REVIEW');
  await composer.fill('停用后复核');
  await composer.press('Enter');
  await page.getByText('主会话收到工具结果', { exact: true }).nth(1).waitFor();
  assert.equal(result('disabled').is_error, false);
  assert.equal(result('disabled-skill').is_error, true);
  assert.doesNotMatch(JSON.stringify(children.at(-2).messages), /`semantic-review`|INSTANCE_REVIEW|DISABLED_REVIEW|<skill_content name=/u);
  assert.doesNotMatch(result('disabled-skill').content[0].text, /<skill_content|INSTANCE_REVIEW|DISABLED_REVIEW/u);
  assert.deepEqual(store.listWorkbenchChanges(), []);
  assert.equal(await session(), parent);
});

test('Semantic uses the native session, scoped instructions and lazy Office tools', { timeout: 210_000 }, async (t) => {
  const { home, start } = await hostFixture(t);
  const root = join(home, 'catalog');
  const id = '01K00000000000000000000001';
  const store = new KnowledgeStore(root);
  seedDocument(root, 'field', { id, name: 'order_key', semantic_type: 'identifier' });
  seedDocument(root, 'domain', domain);
  const requests = [];
  const model = await proposalModel(t, {
    lookup: { kind: 'field', id }, review: { name: 'semantic-review' }, load: { name: 'office-xlsx' },
    standard: { name: 'semantic-build' },
    propose: {
      asset: { id: 'analytics.orders', database: 'analytics', table_name: 'orders',
        kind: 'table', source_system: 'mysql', columns: [{ name: 'id', data_type: 'bigint', field_id: id }] },
      rationale: '核对订单表', evidence: [{ source: 'ddl', detail: 'CREATE TABLE orders', locator: 'orders.sql' }],
    },
  }, (key) => ({ lookup: 'get_knowledge', review: 'skill', load: 'skill', standard: 'skill', propose: 'submit_asset_proposal' })[key], undefined, (body) => {
    if (body.tools?.length) requests.push(body);
  });
  // Seed the Standard comparison before the first native skill discovery.
  const workspace = join(home, 'deepseek-harness', 'default-workspace');
  const skill = join(workspace, '.agents', 'skills', 'unrelated');
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, 'SKILL.md'), '---\nname: unrelated\ndescription: UNRELATED_DEVELOPER_SKILL\n---\nSecret body');
  for (const file of ['AGENTS.md', 'CLAUDE.md']) await writeFile(join(workspace, file), 'LOCAL_DEVELOPER_INSTRUCTION_' + file);
  const host = start(0, { SEMANTIC_CATALOG_ROOT: root, DEEPSEEK_BASE_URL: model.baseURL,
    DEEPSEEK_API_KEY: 'semantic-browser-test-key' });
  const url = await host.ready;
  const page = await openWorkbenchPage(t, url, { timeout: 14_000 });
  const button = (name) => page.getByRole('button', { name, exact: true }).last();
  const session = () => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
  await page.getByRole('dialog', { name: 'Preview Notice' }).waitFor({ state: 'hidden' });
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  await button('新建 Semantic').press('Enter');
  await button('Semantic').waitFor();
  const semantic = await session();
  assert.ok(semantic);
  await composer.fill('/semantic-asset-maintenance');
  await page.getByRole('option', { name: /semantic-asset-maintenance/u }).waitFor();
  await composer.fill('/semantic-review');
  await page.getByRole('option', { name: /semantic-review/u }).waitFor();
  await composer.fill('/goal');
  await page.getByRole('option', { name: /goal/iu }).waitFor();
  async function send(text, index) {
    await composer.fill(text);
    await composer.press('Enter');
    await page.getByText('Synthetic model turn finished.', { exact: true }).nth(index).waitFor();
    await button('Stop generating').waitFor({ state: 'hidden' });
  }
  await send('lookup', 0);
  const first = requests[0];
  const context = JSON.stringify([first.system, first.messages]);
  assert.ok(context.includes('查找材料限当前工作区'));
  assert.match(context, /当前语义实例。SQLite 未配置.*字段=1/u);
  assertDomainCatalog(context);
  const identity = JSON.stringify(first.system);
  assert.match(identity, /Domain.*适用范围.*Asset.*字段绑定.*Field.*编码.*Metric.*固定条件.*依赖/u);
  assert.match(identity, /业务问答.*适用的已发布定义.*粒度.*单位.*明细.*汇总/u);
  assert.match(identity, /关键含义.*补查.*解释或按定义取数回答.*无需逐类查阅/u);
  assert.match(identity, /问题或适用定义.*筛选、去重/u);
  assert.match(identity, /仅对.*缺口.*推断.*冲突.*中立澄清/u);
  assert.match(identity, /一次未命中.*search_knowledge/u);
  assert.match(identity, /list_knowledge.*database.*expand=references.*expand=referenced_by.*view=full.*recursive=true.*不绕查知识文件/u);
  assert.match(identity, /not_found.*缺失.*error.*读取失败.*无新线索.*替代定义/u);
  assert.match(identity, /少量多库更新.*直接办.*串行建设.*subagent.*send_message/u);
  assert.match(identity, /分开核实数据现状和业务规则.*反例必须满足同一前提/u);
  assert.match(identity, /简单计数.*假设.*最小.*反例.*暂停/u);
  assert.match(identity, /规则缺证.*正反两种结论都保留未知/u);
  assert.match(identity, /只读对象不算回查变更/u);
  assert.match(identity, /本表列说明.*column_patch.*notes.*不改共享字段/u);
  assert.match(identity, /普通更新默认直接提交补丁.*read_ref.*创建和联合建档先预检.*更新按需预检.*candidate_ref/u);
  for (const term of ['你是 Semantic', 'exact', '待结算', '文本键数', '普通问答和只读任务不写入',
    'create_goal', '简单单项维护不主动建目标', '自动续轮不继承', '全库', '按需加载',
    '从启用目录加载「语义知识复核」', '整体新建或整体纠错交付前新建一次 semantic-reviewer',
    '范围外不预检、不提交', '维护先核实获准库表的真实结构', '不例行探查分布或委派逐列查数', '复用同范围仍有效的证据',
    '值匹配不能证明实体同一或加工血缘', '业务口径查适用文档、规则或用户确认', '不能单凭查询确立业务规则']) {
    assert.ok(identity.includes(term), term);
  }
  for (const term of ['semantic-asset-maintenance', 'office-xlsx', 'semantic-build', 'semantic-review']) assert.ok(context.includes(term), term);
  assert.doesNotMatch(context, /判断是否值得改|从来源到行粒度|先确定交付范围|什么证据能推翻这条结论/u);
  const developer = ['LOCAL_DEVELOPER_INSTRUCTION_AGENTS.md', 'LOCAL_DEVELOPER_INSTRUCTION_CLAUDE.md',
    'UNRELATED_DEVELOPER_SKILL', 'implementation checkout', 'pnpm run dev:web', 'coding agent'];
  for (const term of developer) assert.ok(!context.includes(term), term);
  const names = (request) => request.tools.map(({ name }) => name).sort();
  const description = name => first.tools.find(tool => tool.name === name).description;
  assert.match(description('query_sqlite'), /only statistics, groups and details needed/u);
  assert.match(description('validate_knowledge_candidate'), /entries alone.*business meaning.*unverified claims in either direction/u);
  const preflight = first.tools.find(tool => tool.name === 'validate_knowledge_candidate').input_schema;
  assert.match(preflight.properties.include_candidate.description, /Omit by default.*inspect/u);
  assert.match(preflight.properties.entries.description, /key required.*read_ref/u);
  const ajv = new Ajv2020({ strict: false });
  const check = ajv.compile(preflight);
  const patch = { read_ref: 'r_123456789012', proposal: { aliases: ['订单编号'] } };
  assert.ok(check({ entries: [{ key: 'order', ...patch }] }));
  assert.ok(!check({ entries: [patch] }));
  const batch = first.tools.find(tool => tool.name === 'submit_proposal_batch');
  assert.match(batch.description, /Omit key.*preflight key must match/u);
  const submit = ajv.compile(batch.input_schema);
  const candidate = { candidate_ref: 'c_' + '1'.repeat(24), rationale: '登记' };
  assert.ok(submit({ batch_key: 'mix', entries: [{ ...patch, rationale: '补充' }, candidate] }));
  assert.ok(!submit({ batch_key: 'mix', entries: [{ ...candidate, ...patch }] }));
  assert.deepEqual(names(first), [
    'ask_user_question', 'create_goal', 'get_goal', 'get_knowledge', 'get_knowledge_change', 'get_knowledge_schema', 'get_sqlite_schema',
    'glob', 'grep', 'interrupt_agent', 'list_agents', 'list_knowledge', 'list_knowledge_changes', 'list_sqlite_databases', 'match_metric', 'query_sqlite', 'read',
    'read_image', 'search_knowledge', 'send_message', 'skill', 'subagent', 'submit_asset_proposal',
    'submit_domain_proposal', 'submit_field_proposal',
    'submit_metric_proposal', 'submit_proposal_batch', 'summarize_semantic_changes', 'update_goal', 'validate_knowledge_candidate',
    'wait_agent', 'working_directory',
  ]);
  assert.match(JSON.stringify(model.results.at(-1)?.content), /order_key/u);
  await button('收起会话').click();
  await page.locator('.sw-native-sidebar').getByRole('button', { name: '语义工作台', exact: true }).click();
  await button('展开会话').click();
  assert.equal(await session(), semantic);
  await send('review', 1);
  assert.match(JSON.stringify(model.results.at(-1)?.content), /什么证据能推翻这条结论.*对照原问题与原有正确用法/u);
  assert.deepEqual(names(requests.at(-1)), names(first));
  await send('load', 2);
  assert.deepEqual(names(requests.at(-2)), names(first));
  assert.deepEqual(names(requests.at(-1)), [...names(first), 'office_convert', 'office_recalculate', 'office_render'].sort());
  await page.reload();
  await composer.waitFor();
  assert.equal(await session(), semantic);
  assert.deepEqual(store.listWorkbenchChanges().filter(isAssetCreation), []);
  await send('propose', 3);
  const [pending] = store.listWorkbenchChanges().filter(isAssetCreation);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.dsh_session_id, semantic);
  assert.ok(JSON.stringify(requests.at(-1).system).includes('你是 Semantic'));
  await button('New session').click();
  await page.waitForFunction((old) => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId !== old, semantic);
  await button('Standard mode').waitFor();
  const standard = await session();
  await composer.fill('standard');
  await button('Standard mode').click();
  await page.getByRole('menuitem', { name: /^Semantic/u }).click();
  await button('Semantic').click();
  await page.getByRole('menuitem', { name: /^Standard/u }).click();
  await button('Standard mode').waitFor();
  assert.equal(await session(), standard);
  assert.equal(await composer.innerText(), 'standard');
  await send('standard', 0);
  const last = requests.at(-1);
  const standardContext = JSON.stringify([last.system, last.messages]);
  assert.ok(!standardContext.includes('你是 Semantic'));
  assert.ok(!standardContext.includes('查找材料限当前工作区'));
  assert.ok(!standardContext.includes('当前语义实例'));
  assert.doesNotMatch(standardContext, /SEMANTIC_ONLY_DOMAIN/u);
  assert.ok(!last.tools.find(t => t.name === 'subagent')?.input_schema.properties.database_ids);
  assert.ok(!names(last).includes('summarize_semantic_changes'));
  assert.match(JSON.stringify(model.results.at(-1).content), /Standard.*沿用.*收尾/u);
  for (const term of [...developer, 'semantic-asset-maintenance']) assert.ok(standardContext.includes(term), term);
  for (const name of ['write', 'edit', 'get_knowledge', 'skill', 'get_goal', 'create_goal', 'update_goal']) {
    assert.ok(names(last).includes(name), name);
  }
  await composer.fill('未发送的 Standard 草稿');
  await page.locator('#sw-conversation input[type=file]').setInputFiles({ name: 'draft.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2wAAAAASUVORK5CYII=', 'base64') });
  const attachment = page.getByRole('group', { name: 'Pending attachments' });
  await attachment.waitFor();
  await page.setViewportSize({ width: 390, height: 850 });
  await button('收起会话').click();
  await button('新建 Semantic').press('Enter');
  await button('Semantic').waitFor();
  assert.notEqual(await session(), standard);
  assert.equal(await page.locator('.sw-top').evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  assert.equal(await composer.innerText().then((text) => text.trim()), '');
  await attachment.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1440, height: 900 });
  const group = page.locator('.sw-native-sidebar [data-row-key^="workspace:"]').first();
  if (await group.getAttribute('aria-expanded') === 'false') await group.click();
  await page.locator('.sw-native-sidebar [data-row-key="session:' + standard + '"]').click();
  await attachment.waitFor();
  assert.equal(await composer.innerText(), '未发送的 Standard 草稿');
  await button('收起会话').click();
  await page.getByRole('navigation', { name: '语义工作台导航' }).getByRole('button', { name: '变更' }).click();
  await page.getByRole('row').filter({ hasText: 'analytics.orders' }).getByRole('button').click();
  await button('打开来源会话').click();
  await page.getByText('Synthetic model turn finished.', { exact: true }).nth(3).waitFor();
  assert.equal(await session(), semantic);
  // With no bound main view the native picker stages a choice for the next blank.
  for (const entry of ['展开会话', '新建 Semantic']) {
    await page.locator('.sw-native-sidebar [data-row-key="session:' + (await session()) + '"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Archive session', exact: true }).click();
    await page.waitForFunction(() => !JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
    await button('Standard mode').click();
    await page.getByRole('menuitem', { name: /^Semantic/u }).click();
    await button('Semantic').click();
    await page.getByRole('menuitem', { name: /^Standard/u }).click();
    await button('收起会话').click();
    await button(entry).click();
    await composer.waitFor();
    await button('Standard mode').waitFor();
    assert.notEqual(await session(), standard);
    await send('staged choice ' + entry, 0);
    assert.ok(JSON.stringify(requests.at(-1).system).includes('coding agent'));
  }
  assert.deepEqual(model.errors, []);
});

test('Semantic resumes a scoped Builder and verifies native tool receipts', { timeout: 180_000 }, async t => {
  const { home, start } = await hostFixture(t);
  const { root, store, sources, order } = ordersFixture(home);
  seedDocument(root, 'domain', domain);
  const { databases: [{ id: database_id }] } = await sources.list();
  const workspace = join(home, 'deepseek-harness', 'default-workspace');
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, 'sales.md'), 'BATCH_DOCUMENT_TEXT');
  await writeFile(join(workspace, 'other.md'), 'UNRELATED_DOCUMENT');
  const query = { database_id, sql: 'SELECT COUNT(*) AS BATCH_RAW_SQL, COUNT(DISTINCT order_id) AS orders FROM orders' };
  // Each handoff exceeds the former 8 KiB limit independently.
  const updates = Array.from({ length: 320 }, (_, i) => 'asset:sales.orders_archive_' + i);
  const steering = '核对订单明细。'.repeat(420) + '同时说明待审状态';
  const report = '明细已核对。'.repeat(480) + 'MODEL_CLAIMS_PUBLISHED';
  const args = { name: 'orders', prompt: '维护订单行号', database_ids: [database_id], files: ['sales.md'], create: ['field'], updates };
  const nextBatch = '下一批。我确认订单行号表示订单内的明细序号。';
  const confirmation = { source: 'user', detail: '行号为订单内的明细序号' };
  const parents = [], children = [], reports = [];
  const patch = columns => ({ asset_id: 'sales.orders', before: { columns }, proposal: { columns: [
    ...columns, { name: 'line_no', data_type: 'INTEGER', field_id: candidate.id },
  ] } });
  let next = 0, ownRef, candidate, accepted, candidateRef, summary;
  const model = await proposalModel(t, (blocks, body) => {
    const last = blocks.find(b => b.type === 'tool_result');
    const value = () => JSON.parse(last.content[0].text.split('\n').at(-1));
    const call = (key, tool, args) => ({ key, tool, args });
    if (JSON.stringify(body.system).includes('你是受限的语义建设助手')) {
      children.push(body);
      switch (++next) {
        case 1: return call('skills', 'skill', { name: 'semantic-proposal-tools' });
        case 2: return call('wrong-file', 'read', { file_path: 'other.md' });
        case 3: return call('local', 'read', { file_path: 'sales.md' });
        case 4: return call('wrong-db', 'query_sqlite', { ...query, database_id: 'other-db' });
        case 5: return call('schema', 'get_sqlite_schema', { database_id, table: 'orders' });
        case 6: return call('existing', 'get_knowledge', { kind: 'asset', id: 'sales.orders', expand: 'references', view: 'full' });
        case 7: return call('pending', 'list_knowledge_changes', { status: 'open' });
        case 8: return call('outside', 'submit_domain_proposal', { operation: 'create',
          domain: { name: 'outside' }, rationale: 'outside' });
        case 9: return call('check', 'validate_knowledge_candidate', { kind: 'field', operation: 'create',
          field: { name: 'line_no', description: 'BATCH_CANDIDATE', semantic_type: 'identifier' } });
        case 10:
          candidate = value().document;
          candidateRef = value().candidate_ref;
          return call('count', 'query_sqlite', query);
        case 11:
          ownRef = value().query_ref;
          return call('send', 'submit_field_proposal', { candidate_ref: candidateRef, rationale: '核对明细',
            evidence: [{ source: 'query_log', query_ref: ownRef, detail: '仅当前订单样本量' }] });
        case 12:
          accepted = store.listWorkbenchChanges()[0]?.id;
          return call('verify', 'get_knowledge_change', { ids: [accepted], view: 'verify' });
        case 13: return { answer: report };
        case 14: return call('prior', 'get_knowledge_change', { ids: [accepted], view: 'verify' });
        case 15: return call('stale', 'submit_asset_proposal', { ...patch([]), rationale: '旧读数' });
        case 16: return call('reread', 'get_knowledge', { kind: 'asset', id: 'sales.orders' });
        case 17: return call('bind', 'submit_asset_proposal', { read_ref: value().read_ref, proposal: patch(value().document.columns).proposal, rationale: '绑定已发布的订单行号',
          evidence: [{ source: 'ddl', detail: '订单表行号为 INTEGER', locator: 'sales.orders.line_no' }, confirmation] });
        case 18: return call('cross', 'submit_field_proposal', { operation: 'create',
          field: { name: 'bad_ref', semantic_type: 'identifier' }, rationale: '跨会话',
          evidence: [{ source: 'query_log', query_ref: ownRef, detail: '跨会话' }] });
        case 19: return call('other-child', 'submit_field_proposal', {
          candidate_ref: candidateRef, rationale: '前一个子会话' });
        case 20: return { answer: 'BINDING_DONE' };
        case 21: return call('still-scoped', 'read', { file_path: 'other.md' });
        case 22: return call('resumed-check', 'get_knowledge_change', { id: accepted });
        case 23: return call('resumed-db', 'get_sqlite_schema', { database_id: 'd_123456789123' });
        case 24: return { answer: report + '禁止传回 ' + ownRef };
      }
    }
    parents.push(body);
    if (blocks.some(block => block.text === 'PARENT_PRIVATE')) return call('load', 'skill', { name: 'semantic-build' });
    if (last?.tool_use_id === 'semantic-load') return call('first', 'subagent', args);
    if (last?.tool_use_id === 'semantic-first') return call('steer', 'send_message',
      { agent: 'orders', message: steering });
    if (blocks.some(block => block.text === nextBatch)) return call('second', 'subagent',
      { ...args, name: 'binding', prompt: '核实已批准共享字段并绑定 ' + accepted, updates: ['asset:sales.orders'],
        confirmed_facts: '订单行号表示订单内的明细序号。' });
    if (blocks.some(block => block.text === '续做')) return call('resume', 'send_message', { agent: 'orders', message: '补查首次登记结果，另核实 d_123456789123' });
    if (JSON.stringify(blocks).includes(report)) return call('pending-total', 'summarize_semantic_changes', {});
    if (last?.tool_use_id === 'semantic-pending-total') {
      reports.push(value());
      return { answer: '等待所有者' };
    }
    if (JSON.stringify(blocks).includes('BINDING_DONE')) return { answer: '第二批已回查' };
    if (JSON.stringify(blocks).includes('宿主已拦截报告（含会话引用）')) return call('totals', 'summarize_semantic_changes', { view: 'all' });
    if (['semantic-steer', 'semantic-second', 'semantic-resume'].includes(last?.tool_use_id))
      return call('wait-' + last.tool_use_id, 'wait_agent', {});
    if (last?.tool_use_id === 'semantic-totals') {
      summary = value();
      return { answer: '已补查' };
    }
    return { answer: '调用失败' };
  });
  const url = await start(0, { SEMANTIC_CATALOG_ROOT: root, DEEPSEEK_API_KEY: 'fixture', DEEPSEEK_BASE_URL: model.baseURL }).ready;
  const page = await openWorkbenchPage(t, url, { timeout: 20_000 });
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  await page.getByRole('button', { name: '新建 Semantic', exact: true }).last().click();
  await page.getByRole('button', { name: 'Semantic', exact: true }).last().waitFor();
  const session = () => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current')).sessionId);
  const parent = await session();
  const input = page.locator('[data-composer-input][contenteditable="true"]').first();
  async function send(text, expected) {
    await input.fill(text);
    await input.press('Enter');
    await page.getByText(expected, { exact: true }).waitFor({ timeout: 45_000 }).catch(cause => {
      throw new Error(JSON.stringify([model.errors, model.turns, model.results.map(r => [r.tool_use_id, r.is_error, r.content[0].text.slice(0,100)])]).slice(-2300), { cause });
    });
  }
  await send('PARENT_PRIVATE', '等待所有者');
  const result = key => model.results.find(b => b.tool_use_id === 'semantic-' + key);
  assert.equal(result('steer').is_error, false);
  assert.ok(JSON.stringify(children[12].messages).includes(steering));
  const first = reports[0];
  assert.equal(first.items[0]?.id, accepted, JSON.stringify(first));
  assert.equal(first.submitted.pending, 1, JSON.stringify(first));
  assert.equal(first.submitted.published, 0);
  assert.match(candidateRef, /^c_[a-f0-9]{24}$/u);
  assert.ok(!JSON.stringify(parents).includes(candidateRef));
  const change = store.get('change', accepted);
  assert.notEqual(change.dsh_session_id, parent);
  assert.equal(change.evidence[0].query_ref, ownRef);
  assert.deepEqual(JSON.parse(result('count').content[0].text).pairs, [['BATCH_RAW_SQL', 3], ['orders', 2]]);
  assert.equal(change.evidence[0].query.sql, query.sql);
  assert.deepEqual(change.evidence[0].query.pairs, [['BATCH_RAW_SQL', 3], ['orders', 2]]);
  assert.match(JSON.stringify(result('wrong-db')), /database_id.*完整/u);
  assert.match(JSON.stringify(result('wrong-file')), /批次的有效授权范围/u);
  assert.match(JSON.stringify(result('outside')), /未授权创建.*domain/u);
  assert.match(JSON.stringify(result('local')), /BATCH_DOCUMENT_TEXT/u);
  assert.match(result('skills').content[0].text, /<skill_content name="semantic-proposal-tools">.*verification/su);
  assert.match(JSON.stringify(children[0].system), /source=user.*confirmed_facts.*勿换成 other/u);
  assert.match(JSON.stringify(children[0].system), /简单计数.*假设.*反例.*暂停/u);
  const handoff = JSON.stringify(children[0].messages);
  assert.ok(updates.every(id => handoff.includes(id)));
  assertDomainCatalog(handoff);
  assert.match(handoff, /维护订单行号.*<available_skills>.*semantic-build.*semantic-proposal-tools/u);
  assert.doesNotMatch(handoff, /<skill_content name=|主会话决定是否委派|核对本批交付/u);
  assert.match(JSON.stringify(result('schema')), /line_no/u);
  assert.match(JSON.stringify(result('existing')), /前导零/u);
  const open = JSON.parse(result('pending').content[0].text.split('\n').at(-1));
  assert.deepEqual(open.changes, []);
  assert.equal(open.total, 0);
  assert.equal(open.truncated, false);
  assert.ok(children.every(b => b.tools.every(t => !/goal|withdraw|subagent|send_message|ask_user|office|spawn|shell|write|bash|session/u.test(t.name))));
  assert.doesNotMatch(JSON.stringify(children), /PARENT_PRIVATE|UNRELATED_DOCUMENT|当前语义实例/u);
  assert.equal((await page.request.post(new URL('/api/semantic-workbench.field-proposals', url).href,
    { data: { id: accepted, decision: 'approve' } })).status(), 200);
  store.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
  const skills = new URL('/api/semantic-workbench.skills', url);
  const { version } = await (await page.request.get(skills.href + '?id=build')).json();
  assert.ok((await page.request.post(skills.href, { data: { operation: 'delete', id: 'build', version } })).ok());
  await send(nextBatch, '第二批已回查');
  assert.doesNotMatch(JSON.stringify(children[13].messages), /`semantic-build`|<skill_content name=|BATCH_RAW_SQL|BATCH_DOCUMENT_TEXT|MODEL_CLAIMS_PUBLISHED/u);
  assert.match(JSON.stringify(result('stale')), /UPDATE_BEFORE_CONFLICT/u);
  assert.match(JSON.stringify(result('other-child')), /CANDIDATE_REFERENCE/u);
  assert.equal(result('cross').is_error, true);
  assert.match(JSON.stringify(result('cross')), /QUERY_REFERENCE/u);
  assert.equal(store.listWorkbenchChanges().length, 2);
  const binding = store.listWorkbenchChanges().find(row => row.id !== accepted);
  assert.notEqual(store.get('change', binding.id).dsh_session_id, change.dsh_session_id);
  assert.deepEqual(store.get('change', binding.id).evidence[1], confirmation);
  assert.equal(store.get('asset', 'sales.orders').columns.at(-1).field_id, candidate.id);
  seedDocument(root, 'domain', { ...domain, id: '01K00000000000000000000010', summary: 'NEW_DOMAIN_ON_RESUME' });
  await send('续做', '已补查');
  assert.match(JSON.stringify(children[20].messages), /NEW_DOMAIN_ON_RESUME/u);
  assert.match(JSON.stringify(children[20].messages), /BATCH_DOCUMENT_TEXT.*补查首次登记结果/u);
  assert.equal(JSON.stringify(children[20].messages).match(/<skill_content name=/gu)?.length, 1);
  assert.match(JSON.stringify(result('resumed-db')), /首次交接.*新增来源.*主会话/u);
  assert.equal(result('still-scoped').is_error, true);
  assert.ok(!result('resumed-check').is_error);
  assert.doesNotMatch(JSON.stringify(parents), /BATCH_RAW_SQL|BATCH_DOCUMENT_TEXT|BATCH_CANDIDATE/u);
  assert.ok(!JSON.stringify(parents).includes(ownRef));
  assert.match(ownRef, /^q_[0-9]{12}$/u);
  assert.ok(children.every(b => !b.tools.some(tool => tool.name === 'summarize_semantic_changes')));
  assert.equal(summary.submitted.total, 2);
  assert.equal(summary.submitted.published, 2);
  assert.equal(summary.submitted.create, 1);
  assert.equal(summary.submitted.update, 1);
  assert.equal(summary.checks, 0);
  assert.equal(summary.receipt_issues.incomplete_batches, 0);
  assert.ok(summary.receipt_issues.failed_calls >= 2);
  assert.deepEqual(summary.items.map(row => row.id), [accepted, binding.id]);
  assert.ok(summary.items.every(row => row.source === 'builder' && row.verified));
  assert.doesNotMatch(JSON.stringify(summary), /MODEL_CLAIMS|BATCH_|query_ref|candidate_ref|notes|rationale|evidence/u);
  assert.equal(await session(), parent);
  assert.deepEqual(model.errors, []);
});
