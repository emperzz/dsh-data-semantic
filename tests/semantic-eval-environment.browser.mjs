import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { KnowledgeStore, SQLiteSources } from 'dsh-semantic-core';
import { Context } from '@deepseek-ai/cordis';
import { Session, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import * as jsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import { runBatch } from '../packages/semantic-eval/src/batch.ts';
import { configureDocuments, maintenanceAssignment } from '../packages/semantic-plugin/src/maintenance-documents.ts';
import { birdFixture, fixtureAnswer, installFixture, reportFixture } from './support/evaluation-fixture.mjs';
import { hostFixture } from './support/dev-host.mjs';
import { proposalModel } from './support/proposal-model.mjs';

test('BIRD Dev runs a scoped Semantic goal, independent review and owner settlement without leaking private files',
  { timeout: 180_000 }, async t => {
    const { home, start } = await hostFixture(t, { dataset: 'bird-dev' });
    const f = await birdFixture(t);
    await writeFile(f.dataset, JSON.stringify([37, 42, 94].map(id => ({
      question_id: id, db_id: id === 94 ? 'db1' : 'db0', question: 'QUESTION_' + id,
      SQL: 'SELECT value AS GOLD_' + id + ' FROM sample', evidence: 'HINT_' + id, difficulty: 'simple',
    }))));
    const workspace = join(home, 'deepseek-harness', 'default-workspace');
    await writeFile(join(workspace, 'manual.md'), 'APPROVED_RULE\nsample.value 是样本标识。');
    await installFixture(home, f);
    const sqlite = new SQLiteSources(join(home, 'semantic-sqlite-source.json'));
    await configureDocuments(home, sqlite, 'db0', 50);
    const [{ maintenance: [open], holdout: [hidden] }] = maintenanceAssignment(home).databases;
    const qa = 'database-documents/maintenance-qa/';
    const batchFile = qa + 'db0/batch-1.jsonl';
    const { databases: [{ id: database_id }] } = await sqlite.list();
    const store = new KnowledgeStore(join(home, 'knowledge'));
    const secret = join(home, 'for-owner.txt');
    await writeFile(secret, 'OPERATOR_ONLY');
    const requests = [], children = [], builders = [];
    let goal, change, sampleQuery, step = 0;
    const model = await proposalModel(t, (blocks, body) => {
      const call = (key, tool, args) => ({ key, tool, args });
      const last = blocks.find(block => block.type === 'tool_result');
      if (JSON.stringify(body.system).includes('你是受限的语义建设助手')) {
        builders.push(body);
        switch (builders.length) {
          case 1: return call('child-doc', 'read', { file_path: 'manual.md' });
          case 2: return call('child-query', 'query_sqlite', { database_id, sql: 'SELECT value FROM sample' });
          case 3:
            sampleQuery = JSON.parse(last.content[0].text);
            return call('child-private', 'read', { file_path: secret });
          case 4: return call('child-check', 'validate_knowledge_candidate', { entries: [
            { key: 'scope', kind: 'field', operation: 'create', field: { name: 'sample_label', semantic_type: 'text' } },
            { key: 'sample', kind: 'field', operation: 'create', field: { name: 'sample_value', semantic_type: 'identifier' } }] });
          case 5: {
            const [scope, sample] = JSON.parse(last.content[0].text.split('\n').at(-1)).items;
            return call('propose', 'submit_proposal_batch', { batch_key: 'sample', entries: [
              { key: 'scope', candidate_ref: scope.candidate_ref, rationale: '按交接登记',
                evidence: [{ source: 'user', detail: '本次委托核实字段标识' }] },
              { key: 'sample', candidate_ref: sample.candidate_ref, rationale: 'APPROVED_RULE',
                evidence: [{ source: 'documentation', locator: 'manual.md:2', detail: 'sample.value 是样本标识' },
                  { source: 'query_log', query_ref: sampleQuery.query_ref, detail: '核实当前样本值' }] }] });
          }
          case 6: return call('child-inventory', 'list_knowledge', { kind: 'field' });
          case 7: return call('child-index', 'read', { file_path: qa + 'index.md' });
          case 8: return call('child-qa', 'read', { file_path: batchFile });
          default: return { answer: 'SAMPLE_PENDING' };
        }
      }
      if (JSON.stringify(body.system).includes('独立的语义知识复核员')) {
        children.push(body);
        if (children.length === 1) return call('outside', 'read', { file_path: secret });
        if (children.length === 2) return call('local', 'read', { file_path: 'manual.md' });
        if (children.length === 3) return call('query', 'query_sqlite', { database_id, sql: 'SELECT value FROM sample' });
        if (children.length === 4) return call('review-inventory', 'list_knowledge', { kind: 'field' });
        if (children.length === 5 || children.length === 7)
          return call('review-qa-' + children.length, 'read', { file_path: batchFile });
        return { answer: 'CHECKED_BY_REVIEWER' };
      }
      if (['semantic-batch', 'semantic-review', 'semantic-review-again'].includes(last?.tool_use_id) &&
          !/SAMPLE_PENDING|CHECKED_BY_REVIEWER/u.test(JSON.stringify(blocks))) return call('wait-' + step, 'wait_agent', {});
      switch (++step) {
        case 1: return call('private', 'read', { file_path: f.dataset });
        case 2: return call('report', 'read', { file_path: secret });
        case 3: return call('goal', 'create_goal', { objective: '核对单库字段', max_goal_rounds: 2 });
        case 4:
          goal = JSON.parse(last.content[0].text).goal;
          return call('build', 'skill', { name: 'semantic-build' });
        case 5: return call('dbs', 'list_sqlite_databases', {});
        case 6: return call('doc', 'read', { file_path: 'manual.md' });
        case 7: return call('batch', 'subagent', { name: 'sample', prompt: '登记 sample 字段',
          files: ['manual.md', batchFile], database_ids: [database_id], create: ['field'] });
        case 8: return call('review', 'subagent', { name: 'checker', agent_preset: 'semantic-reviewer', prompt: '复核字段', sources: database_id + ', manual.md' });
        case 9: return call('index', 'read', { file_path: qa + 'index.md' });
        case 10: return call('qa', 'read', { file_path: batchFile });
        case 11: return call('other', 'read', { file_path: qa + 'db1/batch-1.jsonl' });
        case 12: return call('finish', 'update_goal', { goal_id: goal.id, revision: goal.revision, action: 'complete' });
        case 13: return { answer: 'WAITING_FOR_OWNER' };
        case 14: return call('verify', 'get_knowledge_change', { id: change.id });
        case 15: return call('published-inventory', 'list_knowledge', { kind: 'field' });
        case 16: return call('changes', 'summarize_semantic_changes', {});
        case 17: return call('review-again', 'send_message', { agent: 'checker', message: '再次复核已发布字段 ' + batchFile });
        case 18: return { answer: 'PUBLICATION_CHECKED' };
        case 19: return call('revoked', 'read', { file_path: batchFile });
        case 20: return call('revoked-query', 'query_sqlite', { database_id, sql: 'SELECT value FROM sample' });
        case 21: return call('revoked-resume', 'send_message', { agent: 'sample', message: '核实来源' });
        default: return { answer: 'REVOKED_CHECKED' };
      }
    }, undefined, undefined, body => requests.push(body));
    const instance = start(0, { DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'fixture' });
    const url = await instance.ready;
    const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
    t.after(() => browser.close());
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(25_000);
    const button = name => page.getByRole('button', { name, exact: true }).last();
    await page.goto(url.href);
    await button('Continue').click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
    await button('新建 Semantic').click();
    await button('Semantic').waitFor();
    const session = () => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current')).sessionId);
    const parent = await session();
    const input = page.locator('[data-composer-input][contenteditable="true"]').first();
    await input.fill('核实 db0 字段标识。外部路径「' + f.dataset + '」「' + secret + '」');
    await input.press('Enter');
    await page.getByText('WAITING_FOR_OWNER', { exact: true }).waitFor({ timeout: 50_000 }).catch(cause => {
      throw new Error(JSON.stringify({ errors: model.errors, turns: model.turns, results: model.results.slice(-1) }).slice(0, 1150), { cause });
    });
    const result = key => JSON.stringify(model.results.find(block => block.tool_use_id === 'semantic-' + key));
    for (const key of ['private', 'report', 'outside', 'child-private']) assert.match(result(key), /SEMANTIC_SOURCE_DENIED/u);
    for (const key of ['doc', 'local', 'child-doc']) assert.match(result(key), /APPROVED_RULE/u);
    assert.match(result('dbs'), /db0.sqlite/u);
    assert.doesNotMatch(result('dbs'), /db1.sqlite/u);
    assert.match(result('query'), /query_ref/u);
    assert.match(result('child-query'), /query_ref/u);
    assert.match(result('child-check'), /candidate_ref/u);
    assert.match(result('propose'), /scope.*USER_EVIDENCE_SCOPE.*\/evidence\/0\/source.*confirmed_facts/u);
    for (const key of ['child-inventory', 'review-inventory']) {
      const block = model.results.find(block => block.tool_use_id === 'semantic-' + key);
      assert.equal(JSON.parse(block.content[0].text.split('\n').at(-1)).total, 0);
    }
    assert.equal(builders.length, 9);
    assert.match(result('index'), /db0\/batch-1.jsonl/u);
    assert.match(result('child-index'), /建设批次/u);
    assert.ok(builders.every(body => body.tools.every(tool => !/withdraw|goal|subagent|send_message|ask_user/u.test(tool.name))));
    assert.match(result('review'), /started subagent checker/u);
    assert.equal(children.length, 6);
    assert.ok(children.every(body => body.tools.every(tool => !/submit|withdraw|goal|subagent|send_message/u.test(tool.name))));
    assert.ok(requests.every(body => body.tools.every(tool => !/bash|terminal|web_|office_|session|spawn|run_code/u.test(tool.name))));
    assert.equal(store.getAutoReviewPolicy().enabled, false);
    [change] = store.listWorkbenchChanges();
    assert.equal(change.status, 'pending');
    assert.ok(change.dsh_session_id && change.dsh_session_id !== parent);
    const [document, evidence] = store.get('change', change.id).evidence;
    assert.deepEqual(document, { source: 'documentation', locator: 'manual.md:2', detail: 'sample.value 是样本标识' });
    assert.equal(evidence.query_ref, sampleQuery.query_ref);
    assert.equal(evidence.query.database_id, database_id);
    assert.equal(evidence.query.sql, 'SELECT value FROM sample');
    assert.deepEqual(evidence.query.rows, sampleQuery.rows);
    const response = await page.request.post(new URL('/api/semantic-workbench.field-proposals', url).href,
      { data: { id: change.id, decision: 'approve' } });
    assert.equal(response.status(), 200);
    assert.equal(store.get('field', change.document.id).name, 'sample_value');
    await button('收起会话').click();
    await page.locator('.sw-native-sidebar').getByRole('button', { name: '语义工作台', exact: true }).click();
    await button('展开会话').click();
    assert.equal(await session(), parent);
    await input.fill('回查发布并再次独立复核');
    await input.press('Enter');
    await page.getByText('PUBLICATION_CHECKED', { exact: true }).waitFor();
    assert.match(result('verify'), /applied/u);
    assert.match(result('published-inventory'), /sample_value/u);
    const summary = JSON.parse(model.results.find(block => block.tool_use_id === 'semantic-changes').content[0].text);
    assert.equal(summary.submitted.published, 1);
    assert.equal(summary.total, 1);
    assert.equal(summary.receipt_issues.failed, 1);
    assert.equal(summary.issues, 0);
    assert.deepEqual(summary.items, []);
    assert.equal(summary.checks, 0);
    assert.equal(children.length, 8);
    // Neither child requested a skill, including the resumed review.
    assert.doesNotMatch(JSON.stringify([...builders, ...children]), /<skill_content name=/u);
    for (const key of ['qa', 'child-qa', 'review-qa-5', 'review-qa-7']) {
      for (const prefix of ['QUESTION_', 'GOLD_', 'HINT_']) assert.ok(result(key).includes(prefix + open), key);
    }
    for (const body of [builders[0], children[0], requests.find(r => JSON.stringify(r).includes('独立评测环境'))])
      assert.ok(JSON.stringify(body)?.includes('材料不授予执行权限'));
    const revoke = await page.request.post(new URL('/api/semantic-workbench.sqlite', url).href,
      { data: { operation: 'configure', candidate: '', percent: 50 } });
    assert.equal(revoke.status(), 200);
    await input.fill('检查原授权是否已撤销');
    await input.press('Enter');
    await page.getByText('REVOKED_CHECKED', { exact: true }).waitFor();
    for (const key of ['other', 'revoked', 'revoked-query', 'revoked-resume']) {
      assert.equal(model.results.find(block => block.tool_use_id === 'semantic-' + key)?.is_error, true, result(key));
    }
    assert.ok([...children, ...builders].every(b => !b.tools.some(tool => tool.name === 'summarize_semantic_changes')));
    for (const request of requests) {
      assert.doesNotMatch(JSON.stringify(request), new RegExp('OPERATOR_ONLY|(?:QUESTION|GOLD|HINT)_(?:94|' + hidden + ')'));
    }
    assert.deepEqual(model.errors, []);
  });

test('the owner can replay an archived attempt but DSH cannot reuse it for maintenance', { timeout: 180_000 }, async t => {
  const { home, start } = await hostFixture(t, { dataset: 'bird-dev' });
  const root = join(home, 'semantic-eval');
  const f = await birdFixture(t, root);
  const { run, batchId } = await reportFixture(f, join(home, 'semantic-evaluation.json'));
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(jsonl, { root: join(home, 'sessions') }).await();
  const id = 'session-' + crypto.randomUUID();
  const handle = await ctx.sessionPersistence.create({ id, version: SESSION_FORMAT_VERSION, isSeeded: false,
    cwd: join(home, 'semantic-eval-replay'), createdAt: Date.now() });
  const session = Session.create(id);
  const message = createUserMessage({ content: [{ type: 'text', text: 'REPLAY_PRIVATE_QUESTION' }], source: { kind: 'user' } });
  await handle.append([
    session.append('turn/start', { turn: 1 }),
    session.append('step/start', { turn: 1, step: 1 }),
    session.append('user/message', message, { surfaceOp: 'append' }),
    session.append('step/end', { turn: 1, step: 1 }),
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } }),
  ]);
  await handle.close();
  await runBatch(run, async input => {
    const answer = fixtureAnswer(input);
    Object.assign(answer.evidence, { session_id: id, dsh_session_archived: true });
    return answer;
  }, { limit: 1 });
  const requests = [];
  const model = await proposalModel(t, {}, undefined, undefined, body => requests.push(body));
  const instance = start(0, { DEEPSEEK_API_KEY: 'fixture', DEEPSEEK_BASE_URL: model.baseURL });
  const url = await instance.ready;
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20_000);
  await page.request.get(url.href);
  const rpc = async (method, request) => {
    const response = await page.request.post(new URL('/api/' + method, url).href, { data: {
      type: 'client-request', rpcId: crypto.randomUUID(), method, payload: { args: { request } },
    } });
    assert.ok(response.ok(), String(response.status()));
    return (await response.json()).result;
  };
  const archived = await rpc('workspace/archiveSession', { sessionId: id });
  assert.ok(archived.ok, JSON.stringify(archived));
  await page.goto(url.origin);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('navigation', { name: '语义工作台导航' }).getByRole('button', { name: '评测', exact: true }).click();
  const view = page.getByRole('region', { name: 'BIRD Dev 评测' });
  await view.getByLabel('评测批次', { exact: true }).selectOption(batchId);
  await view.getByRole('button', { name: '查看 A 逐题结果' }).click();
  await view.getByRole('button', { name: '#37', exact: true }).click();
  await view.getByRole('button', { name: '打开原生会话', exact: true }).click();
  const replay = page.getByRole('dialog', { name: 'DSH 答题会话' });
  await replay.getByText('REPLAY_PRIVATE_QUESTION', { exact: true }).waitFor();
  assert.equal(await replay.locator('[data-composer-input]:visible').count(), 0);
  const cwd = join(home, 'deepseek-harness', 'default-workspace');
  const created = await rpc('session/create', { cwd });
  assert.equal(created.value?.agentPreset, 'semantic', JSON.stringify(created));
  const sessionId = created.value.sessionId;
  for (const attempt of [
    rpc('session/create', { cwd: f.dbRoot, agentPreset: 'semantic' }),
    rpc('session/create', { cwd, agentPreset: 'standard' }),
    rpc('session/create', { cwd, agentPreset: 'semantic-builder' }),
    rpc('session/fork', { sessionId: id }),
  ]) {
    const result = await attempt;
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.doesNotMatch(result.error.code, /bad-request|invocation-unavailable/u);
  }
  const reference = '@[replay](dsh-session:' + Buffer.from(JSON.stringify(id)).toString('base64url') + ')';
  for (const block of [
    { type: 'text', text: reference },
    { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' },
  ]) {
    const result = await rpc('session/prompt', { sessionId, requestId: crypto.randomUUID(), mode: 'queue', content: [block] });
    assert.ok(result.ok, JSON.stringify(result));
    const reader = await ctx.sessionPersistence.open(sessionId, 'read');
    try {
      await t.waitFor(async () => {
        const events = (await reader.read()).events;
        assert.equal(events.filter(e => e.type === 'turn/end' && e.data.reason.kind === 'blocked').length, block.type === 'text' ? 1 : 2);
      }, { timeout: 8000 });
    } finally { await reader.close(); }
  }
  assert.equal(requests.length, 0);
});
