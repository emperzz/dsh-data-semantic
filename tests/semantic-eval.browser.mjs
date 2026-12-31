import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, readdir, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { batchSnapshotDirectory, createExecution, planDigest, readItem, readPlan, runBatch } from '../packages/semantic-eval/src/batch.ts';
import { reviewSource } from '../packages/semantic-plugin/src/evaluation-reviews.ts';
import { KnowledgeStore } from 'dsh-semantic-core';
import { atomic, branded, seedMetrics } from './support/metric-discovery.mjs';
import { seedDocument } from './support/seed-document.mjs';
import { localAnswerImage, semanticAnswerImage } from '../packages/semantic-eval/src/container.ts';
import { scoreAnswer } from '../packages/semantic-eval/src/single.ts';
import { maintenanceAssignment } from '../packages/semantic-plugin/src/maintenance-documents.ts';
import { EvaluationControl } from '../packages/semantic-plugin/src/evaluation-control.ts';
import { EvaluationJobs } from '../packages/semantic-plugin/src/evaluation-jobs.ts';
import { birdFixture, completeSampledExecutions, fixtureAnswer, installFixture, publishFixture, reportFixture,
  seedReportAnswer } from './support/evaluation-fixture.mjs';
import { hostFixture } from './support/dev-host.mjs';
import { prepareStrategy, settled, strategyPreview } from './support/evaluation-job-fixture.mjs';
import { proposalModel } from './support/proposal-model.mjs';

const cli = async (...args) => JSON.parse((await promisify(execFile)(process.execPath, ['packages/semantic-eval/src/cli.ts', ...args])).stdout);
const api = 'api/semantic-workbench.evaluation';
const launch = () => chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
const skipContainer = process.env.EVAL_TEST_CONTAINER !== '1';

async function controlledEvaluationModel(questions, { outputLimit, truncateId, compareNative, nativeOnly, simpleNative, semantic, review, failFirstReview } = {}) {
  const counts = new Map();
  const first = [], pages = [];
  const databases = new Map(questions.map(({ question_id, db_id }) => [question_id, db_id]));
  const errors = [];
  let gate;
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.url, '/chat/completions');
      assert.equal(request.headers.authorization, 'Bearer locked-eval-test-key');
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const raw = Buffer.concat(chunks).toString();
      if (review) {
        const { messages, tools } = JSON.parse(raw);
        const names = tools.map(({ function: tool }) => tool.name);
        assert.ok(names.includes('submit_review') && !names.includes('submit_answer'));
        const step = messages.some(message => message.role === 'tool') ? 1 : 0;
        counts.set(step, (counts.get(step) ?? 0) + 1);
        if (gate) {
          const waiting = gate;
          gate = undefined;
          waiting.enter();
          await waiting.wait;
        }
        const call = step ? { name: 'submit_review', arguments: JSON.stringify({ verdict: 'reference_error',
          reason: failFirstReview && counts.get(1) === 1 ? '' : '已核对样本数据，提交符合题意，参考结果少了一列。' }) }
          : { name: 'query_sqlite', arguments: JSON.stringify({ sql: 'SELECT COUNT(value) FROM sample' }) };
        const chunk = { id: 'review', model: 'synthetic', object: 'chat.completion.chunk', created: 1,
          choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call' + step, type: 'function', function: call }] }, finish_reason: 'tool_calls' }] };
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n');
        return;
      }
      assert.doesNotMatch(raw, /SCORE_ONLY|reference SQL|SELECT value FROM sample/u);
      const { messages, tools, max_tokens, max_completion_tokens } = JSON.parse(raw);
      if (outputLimit) assert.equal(max_tokens ?? max_completion_tokens, outputLimit);
      const names = tools.map(({ function: tool }) => tool.name).sort();
      const native = (nativeOnly || simpleNative || compareNative) && names.includes('read');
      if (nativeOnly) assert.ok(native, 'An A request reached a B-only evaluation');
      if (semantic) {
        assert.deepEqual(names, ['get_knowledge', 'get_sqlite_schema', 'list_knowledge', 'list_sqlite_databases', 'match_metric',
          'query_sqlite', 'search_knowledge', 'submit_answer']);
        assert.match(messages[0].content, /use applicable published definitions/iu);
        const read = tools.find(t => t.function.name === 'get_knowledge').function;
        assert.match(read.description, /expand=references.*expand=referenced_by/u);
        assert.deepEqual(read.parameters.properties.expand.enum, ['references', 'referenced_by']);
        assert.deepEqual(read.parameters.properties.view.enum, ['summary', 'full', 'ids']);
        assert.equal(read.parameters.properties.recursive.type, 'boolean');
        assert.equal(messages[1].content, questions[0].question);
        assert.match(messages[2].content, /01K00000000000000000000004.*Sample.*规则/u);
        assert.doesNotMatch(raw, /dev\.json|LIVE_EDIT|OPERATOR_ONLY|ONLY_IN_CSV|按行统计/);
      } else assert.deepEqual(names, ['get_sqlite_schema', 'list_sqlite_databases', 'query_sqlite',
        ...(native ? ['read'] : []), 'submit_answer']);
      const questionId = Number(messages[1].content.split('\n\nEvidence:\n')[0].split(' ').at(-1));
      const row = questions.find(q => q.question_id === questionId);
      assert.equal(messages[1].content, native && row.evidence?.trim()
        ? 'Question:\n' + row.question + '\n\nEvidence:\n' + row.evidence : row.question);
      counts.set(questionId, (counts.get(questionId) ?? 0) + 1);
      const step = messages.filter(message => message.role === 'tool').length;
      if ((compareNative || simpleNative) && !step) {
        first.push({ names, system: messages[0].content, user: messages[1].content });
        assert.doesNotMatch(raw, /ONLY_IN_CSV|wrong-source|SCORE_ONLY/);
      }
      if (!native) assert.doesNotMatch(raw, /ONLY_IN_CSV|private evidence|Green = 0/);
      if (step === 0 && gate && (gate.questionId === undefined || gate.questionId === questionId)) {
        const waiting = gate;
        gate = undefined;
        waiting.enter(questionId);
        await waiting.wait;
      }
      if (questionId === truncateId && counts.get(questionId) === 1) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end('data: ' + JSON.stringify({ id: 'synthetic-truncated', model: 'synthetic',
          object: 'chat.completion.chunk', created: 1, choices: [{ index: 0, delta: { content: 'Truncated' }, finish_reason: 'length' }] }) +
          '\n\ndata: [DONE]\n\n');
        return;
      }
      const tool = (name, args) => ({ tool_calls: [{ index: 0, id: 'synthetic-' + step, type: 'function',
        function: { name, arguments: JSON.stringify(args) } }] });
      const db = databases.get(questionId);
      assert.ok(db);
      const wrong = compareNative && (native ? questionId === 1 : questionId === 37);
      const sql = wrong ? 'SELECT DISTINCT value + 7 FROM sample' : 'SELECT DISTINCT value FROM sample';
      let delta;
      if (step === 0) delta = tool('list_sqlite_databases', {});
      if (step > 0) {
        const listed = JSON.parse(messages.find(message => message.role === 'tool').content);
        assert.equal(listed.databases.length, 11);
        const id = name => listed.databases.find(({ path }) => path === name + '/' + name + '.sqlite').id;
        const scopes = native && compareNative && questionId === 37
          ? ['/state/work/documents/index.md', '/state/work/documents/db-0/table-0.md'] : [];
        if (step > 1 && step <= scopes.length + 1) pages.push(messages.at(-1).content);
        const tryDocumentRef = native && compareNative && questionId === 37;
        const knowledgeResult = () => {
          const text = messages.at(-1).content;
          return JSON.parse(text.slice(text.indexOf('\n{') + 1));
        };
        const queryStep = semantic ? 7 : scopes.length + (tryDocumentRef ? 2 : 1);
        if (semantic && step === 1) delta = tool('search_knowledge', { kind: 'asset', query: 'sample' });
        else if (semantic && step === 2) {
          const hit = knowledgeResult().matches[0];
          assert.equal(hit.id, 'db0.sample');
          delta = tool('get_knowledge', { kind: hit.kind, ids: [hit.id], expand: 'references', view: 'full' });
        } else if (semantic && step === 3) {
          const [asset, field] = knowledgeResult().items;
          assert.equal(asset.document.columns[0].notes, 'CURRENT_SEMANTIC_ONLY');
          assert.deepEqual(field.via, [{ from: { kind: 'asset', id: asset.id }, column: 'value', path: '/columns/0/field_id' }]);
          assert.ok(!field.read_ref && !asset.read_ref);
          assert.ok(field.document.aliases.includes('结算点数'));
          delta = tool('search_knowledge', { kind: 'field', queries: [{ key: 'v', query: 'NSP' }] });
        } else if (semantic && step === 4) {
          const [resolved] = knowledgeResult().items;
          assert.equal(resolved.status, 'exact');
          assert.equal(resolved.candidates[0].bindings[0].column, 'value');
          delta = tool('match_metric', { draft: { parent_metric_ids: [atomic.id], where: branded.where } });
        } else if (semantic && step === 5) {
          const [hit] = knowledgeResult().identical;
          assert.equal(hit.id, branded.id);
          delta = tool('get_knowledge', { kind: 'metric', id: hit.id, expand: 'references', recursive: true, view: 'full' });
        } else if (semantic && step === 6) {
          const { items, unresolved } = knowledgeResult();
          assert.equal(unresolved, 0);
          assert.deepEqual(items.find(item => item.id === atomic.id).document.calculation, atomic.calculation);
          const input = items.find(item => item.id === branded.where.conditions[0].field_id);
          assert.equal(input.document.name, 'brand');
          delta = tool('get_knowledge', { kind: 'field', id: input.id, expand: 'referenced_by' });
        } else if (step <= scopes.length) delta = tool('read', { file_path: scopes[step - 1] });
        else if (step < queryStep) delta = tool('submit_answer', { query_ref: 'synthetic-' + scopes.length });
        else if (step === queryStep) {
          if (semantic) {
            const { items, scope } = knowledgeResult();
            assert.equal(scope.view, 'summary');
            assert.equal(items[1].id, branded.id);
            assert.deepEqual(items[1].via[0].to, { kind: 'field', id: items[0].id });
            assert.ok(items.every(item => !item.document && !item.read_ref));
          }
          if (tryDocumentRef) assert.match(messages.at(-1).content, /successful query_ref/);
          delta = tool('query_sqlite', { database_id: id(db), sql });
        } else if (step === queryStep + 1) {
          const latest = JSON.parse(messages.at(-1).content);
          assert.deepEqual(latest.rows, [[Number(db.slice(2)) + (wrong ? 7 : 0)]]);
          delta = tool('submit_answer', { query_ref: latest.query_ref });
        }
      }
      assert.ok(delta);
      const event = (data, finish_reason) => JSON.stringify({ id: 'synthetic-turn', model: 'synthetic',
        object: 'chat.completion.chunk', created: 1, choices: [{ index: 0, delta: data, finish_reason }],
        ...(finish_reason && { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }) });
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const reasoning = step === 0 ? 'data: ' + event({ reasoning_content: `Inspect candidates for ${questionId}.` }, null) + '\n\n' : '';
      response.end(reasoning + 'data: ' + event(delta, null) + '\n\ndata: ' + event({}, 'tool_calls') + '\n\ndata: [DONE]\n\n');
    } catch (error) {
      errors.push(error);
      response.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { baseURL: 'http://127.0.0.1:' + server.address().port, counts, errors, first, pages,
    hold(questionId) {
      const arrived = Promise.withResolvers();
      const release = Promise.withResolvers();
      gate = { questionId, enter: arrived.resolve, wait: release.promise };
      return { arrived: arrived.promise, release: release.resolve };
    },
    async stop() {
      if (!server.listening) return;
      const done = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await done;
    },
  };
}

async function persisted(path) {
  for (let i = 0; i < 150; i++) {
    try { return await readFile(path); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await setTimeout(200);
  }
  assert.fail('Timed out waiting for a published artifact: ' + path);
}

async function openEvaluation(page, url, firstStart = true) {
  page.setDefaultTimeout(12_000);
  await page.goto(url.href);
  if (firstStart) {
    await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue' }).click();
  }
  await page.getByRole('complementary', { name: '工作台侧栏' }).getByRole('button', { name: '语义工作台', exact: true }).click();
  await page.getByRole('banner').getByText('BIRD Dev 评测', { exact: true }).waitFor();
  await page.getByRole('navigation', { name: '语义工作台导航' }).getByRole('button', { name: '评测', exact: true }).click();
  return page.getByRole('region', { name: 'BIRD Dev 评测' });
}

async function selectStrategy(view, strategy) {
  const button = name => view.getByRole('button', { name, exact: true });
  await button(strategy === 'A' ? '策略 A · 基础工具' : '策略 B · 额外文本资料').click({ timeout: 30_000 });
  await button('确认创建 ' + strategy).click({ timeout: 30_000 });
  await button('启动模型答题').waitFor({ timeout: 30_000 });
  const id = await view.getByLabel('评测执行', { exact: true }).inputValue();
  assert.match(id, /^exec-/);
  return id;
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

async function configureEvaluationModel(home, { baseURL }, maxTokens = 8192) {
  const profile = join(home, 'profiles', 'semantic-workbench-fullpage');
  await mkdir(profile, { recursive: true });
  await writeFile(join(profile, 'cordis.patch.yml'), JSON.stringify([{ id: 'llm-pi-ai', config: {
    providers: { 'eval-fixture': { apiKeyEnv: 'EVAL_FIXTURE_API_KEY', api: 'openai-completions',
      baseURL, retryPolicy: { mode: 'normal', maxRetries: 0 }, models: [{ id: 'synthetic', contextWindow: 65_536, maxTokens }] } },
  } }]));
  await writeFile(join(home, '.credentials.yaml'), 'version: 1\nrefs:\n  EVAL_FIXTURE_API_KEY: locked-eval-test-key\n', { mode: 0o600 });
}

async function managedEvaluationHost(t, fixture, questions, options) {
  await writeFile(fixture.dataset, JSON.stringify(questions));
  const model = await controlledEvaluationModel(questions, options);
  t.after(() => model.stop());
  const { home, start } = await hostFixture(t, { dataset: 'bird-dev' });
  await configureEvaluationModel(home, model);
  await installFixture(home, fixture);
  const config = join(home, 'semantic-evaluation.json');
  const runRoot = join(home, 'semantic-eval');
  await writeFile(config, JSON.stringify({ version: 1, runRoot, legacyBatches: [],
    models: [{ id: 'synthetic', label: '合成模型', protocol: 'dsh', provider: 'eval-fixture', name: 'synthetic' }],
  }));
  const chatModel = await proposalModel(t, {});
  const environment = { DEEPSEEK_BASE_URL: chatModel.baseURL, DEEPSEEK_API_KEY: 'browser-chat-key' };
  return { model, runRoot, catalogRoot: join(home, 'knowledge'), start: (port) => start(port, environment) };
}

test('locked DSH saves evaluation settings from a fresh browser and loads them after restart', { timeout: 300_000 }, async (t) => {
  const fixture = await birdFixture(t);
  const { home, start } = await hostFixture(t, { dataset: 'bird-dev' });
  const key = 'locked-eval-test-key';
  const registry = join(home, 'semantic-evaluation.json');
  const data = JSON.parse(await readFile(fixture.dataset, 'utf8')).map((row) =>
    ({ ...row, question: 'Find the values for question ' + row.question_id }));
  await writeFile(fixture.dataset, JSON.stringify(data));
  await installFixture(home, fixture);
  const outputLimit = 12_345;
  const model = await controlledEvaluationModel(data, { outputLimit, truncateId: 1 });
  // Keep the report polling while the first question's replay loses access.
  const held = skipContainer ? undefined : model.hold(1);
  t.after(() => model.stop());
  await configureEvaluationModel(home, model, outputLimit);
  let host = start(0);
  let url = await host.ready;
  const browser = await launch();
  try {
    const context = await browser.newContext({ locale: 'en-US' });
    const page = await context.newPage();
    let view = await openEvaluation(page, url);
    const nav = page.getByRole('navigation', { name: '语义工作台导航' });
    await nav.getByRole('button', { name: '数据源', exact: true }).click();
    const sqlite = page.getByRole('region', { name: 'SQLite 数据源' });
    const ratio = sqlite.getByLabel('维护问答比例（%）');
    const save = sqlite.getByRole('button', { name: '保存数据源' });
    await sqlite.getByLabel('BIRD Dev 维护范围').selectOption('db0');
    const counts = sqlite.getByRole('table', { name: '维护问答划分预览' }).locator('tfoot td');
    await ratio.fill('101');
    assert.ok(await save.isDisabled());
    await ratio.fill('0');
    assert.deepEqual(await counts.allTextContents(), ['0', '2']);
    await ratio.fill('50');
    assert.deepEqual(await counts.allTextContents(), ['1', '1']);
    await save.click();
    await sqlite.getByText(/比例已固定为 50%/u).waitFor();
    assert.ok(await ratio.isDisabled());
    await sqlite.getByLabel('BIRD Dev 维护范围').selectOption('');
    await save.click();
    await sqlite.getByText('尚未配置 SQLite 数据源。').waitFor();
    assert.ok(await ratio.isDisabled());
    await nav.getByRole('button', { name: '评测', exact: true }).click();
    const settingsUrl = () => new URL(api + '-settings', url).href;
    const readSettings = async () => (await page.request.get(settingsUrl())).json();
    const post = (body) => page.request.post(settingsUrl(), { data: body, maxRedirects: 0 });
    await view.getByRole('button', { name: '评测设置', exact: true }).click();
    const settings = view.getByRole('region', { name: '评测设置' });
    const initial = await readSettings();
    assert.doesNotMatch(JSON.stringify(initial), new RegExp(key, 'u'));
    const native = initial.models.find(({ label }) => label.includes('synthetic'));
    assert.ok(native, JSON.stringify(initial));
    const draft = { revision: initial.revision, modelId: native.id };
    const guest = await browser.newContext();
    try {
      const result = await guest.request.post(settingsUrl(), { data: draft, maxRedirects: 0 });
      assert.ok([302, 401, 403].includes(result.status()));
    } finally { await guest.close(); }
    assert.equal((await post({ ...draft, endpoint: 'https://other.invalid' })).status(), 400);
    assert.equal((await post({ ...draft, datasetFile: 'relative.json' })).status(), 400);
    await assert.rejects(readFile(registry), { code: 'ENOENT' });

    await settings.getByText(/受管 BIRD Dev 已就绪/u).waitFor();
    assert.equal(await settings.locator('input').count(), 0);
    await settings.getByLabel('评测模型', { exact: true }).selectOption(native.id);
    const concurrency = settings.getByLabel('并行题数', { exact: true });
    assert.equal(await concurrency.inputValue(), '1');
    await concurrency.selectOption('2');
    await settings.getByRole('button', { name: '保存设置' }).click();
    await settings.getByText('2 题 · 11 个候选库', { exact: true }).waitFor();
    const saved = await readFile(registry, 'utf8');
    assert.doesNotMatch(saved, new RegExp(key, 'u'));
    assert.deepEqual(JSON.parse(saved).models, [{ id: native.id, label: native.label, protocol: 'dsh',
      provider: 'eval-fixture', name: 'synthetic' }]);
    assert.equal((await post(draft)).status(), 409);
    assert.equal(await readFile(registry, 'utf8'), saved);

    await settings.getByRole('button', { name: '去运行模型' }).click();
    await view.getByLabel('数据集', { exact: true }).selectOption('dev');
    await view.getByLabel('模型', { exact: true }).selectOption(native.id);
    await view.getByLabel('题号', { exact: true }).fill('37,1');
    await view.getByRole('button', { name: '预检', exact: true }).click();
    await view.getByText('2 题 · 11 个候选库', { exact: true }).waitFor();
    const image = skipContainer ? undefined : await localAnswerImage();
    if (image) {
      const received = Promise.withResolvers();
      const release = Promise.withResolvers();
      await page.route('**/' + api, async (route) => {
        if (route.request().method() !== 'POST' || route.request().postDataJSON().action !== 'create') return route.continue();
        const response = await route.fetch();
        received.resolve();
        await release.promise;
        await route.fulfill({ response });
      });
      try {
        await view.getByRole('button', { name: '创建批次', exact: true }).click();
        await received.promise;
        await view.getByRole('button', { name: '评测设置', exact: true }).click();
        await view.getByRole('button', { name: '返回评测', exact: true }).click();
      } finally { release.resolve(); }
      await view.getByText(/尚无策略执行/).waitFor({ timeout: 30_000 });
      assert.equal(model.counts.size, 0);
      assert.equal(await view.getByRole('button', { name: '启动模型答题', exact: true }).count(), 0);
      await selectStrategy(view, 'A');
      assert.equal(await view.getByText('宿主回执待确认。', { exact: true }).count(), 0);
    }
    await host.stop();
    host = start(0);
    url = await host.ready;
    const reopened = await browser.newContext({ locale: 'en-US' });
    const restartedPage = await reopened.newPage();
    view = await openEvaluation(restartedPage, url, false);
    await view.getByRole('button', { name: '评测设置', exact: true }).click();
    await view.getByText(/受管 BIRD Dev 已就绪/u).waitFor();
    assert.equal(await view.getByLabel('评测模型', { exact: true }).inputValue(), native.id);
    assert.equal(await view.getByLabel('并行题数', { exact: true }).inputValue(), '2');
    if (image) {
      const { batches: [batch] } = await (await restartedPage.request.get(new URL(api + '?view=batches', url).href)).json();
      assert.equal(batch.controlState, 'frozen');
      const executionsUrl = new URL(api + '?view=executions&batchId=' + batch.batchId, url).href;
      const { executions: [execution] } = await (await restartedPage.request.get(executionsUrl)).json();
      assert.equal(execution.controlState, 'ready');
      const { executionId } = execution;
      // The persisted parent uses the canonical DSH home. Windows TEMP may use a short alias.
      const run = join(await realpath(home), 'semantic-eval', 'batches', executionId);
      const { retryPolicy, settingsFingerprint, ...binding } = readPlan(run).model;
      assert.deepEqual(binding, { protocol: 'dsh', provider: 'eval-fixture', name: 'synthetic',
        contextWindow: 65_536, maxTokens: outputLimit });
      assert.equal(retryPolicy.maxRetries, 0);
      assert.match(settingsFingerprint, /^[a-f0-9]{64}$/u);
      await view.getByRole('button', { name: '返回评测', exact: true }).click();
      const startResponse = await restartedPage.request.post(new URL(api, url).href, {
        data: { action: 'start', batchId: batch.batchId, executionId, expectedRevision: execution.revision, requestId: crypto.randomUUID() },
      });
      assert.ok(startResponse.ok(), await startResponse.text());
      const end = async (id, number = 1) => JSON.parse(await persisted(join(run, 'questions', String(id), 'attempts', String(number), 'end.json')));
      const scored = await end(37);
      assert.equal(scored.status, 'scored', JSON.stringify({ scored, errors: model.errors.map(String) }));
      const grades = JSON.parse(await readFile(join(run, 'questions', '37', 'score', 'results.json'), 'utf8'));
      assert.equal(grades[0].ex, 1, JSON.stringify(grades));
      const savedAnswer = JSON.parse(await readFile(join(run, 'questions', '37', 'answer.json'), 'utf8'));
      assert.equal(savedAnswer.evidence.access.snapshot_read_only, true);
      assert.equal(savedAnswer.evidence.access.loopback_only, true);
      assert.ok(Object.values(savedAnswer.evidence.access.unreadable).every((count) => count > 0));
      assert.deepEqual(savedAnswer.evidence.usage, { input_tokens: 9, output_tokens: 6, requests_with_usage: 3 });
      assert.equal(savedAnswer.evidence.sql_validation.status, 'verified');
      assert.equal(savedAnswer.evidence.dsh_session_archived, true);
      const detailUrl = new URL(`${api}?view=question&batchId=${batch.batchId}&questionId=37&executionId=${executionId}`, url);
      const detailResponse = await restartedPage.request.get(detailUrl.href);
      assert.ok(detailResponse.ok(), await detailResponse.text());
      assert.equal((await detailResponse.json()).answer.sessionId, savedAnswer.evidence.session_id);
      const unauthorized = await browser.newContext();
      try {
        const response = await unauthorized.request.get(detailUrl.href, { maxRedirects: 0 });
        assert.ok([302, 401, 403].includes(response.status()));
        assert.doesNotMatch(await response.text(), new RegExp(savedAnswer.evidence.session_id));
      } finally { await unauthorized.close(); }
      await view.getByLabel('评测批次', { exact: true }).selectOption(batch.batchId);
      await view.getByRole('button', { name: '查看 A 逐题结果' }).click();
      await view.getByRole('button', { name: '#37', exact: true }).click();
      const selection = () => restartedPage.evaluate(() => localStorage.getItem('dsh.sessions.current'));
      const previousSession = await selection();
      await view.getByRole('button', { name: '打开原生会话', exact: true }).click();
      const replay = restartedPage.getByRole('dialog', { name: 'DSH 答题会话' });
      await replay.getByText('Find the values for question 37', { exact: true }).waitFor();
      assert.equal(await replay.locator('[data-composer-input]:visible').count(), 0);
      await replay.getByRole('tab', { name: '轨迹' }).click();
      const trajectory = replay.getByRole('tabpanel', { name: '轨迹' });
      await trajectory.getByRole('row', { name: /assistant/i }).first().click();
      await trajectory.getByRole('tab', { name: 'Preview', exact: true }).click();
      await trajectory.getByRole('tabpanel', { name: 'Preview' }).getByText('Inspect candidates for 37.', { exact: true }).waitFor();
      await trajectory.getByRole('row', { name: /query_sqlite/ }).first().click();
      await trajectory.getByRole('tab', { name: 'Result', exact: true }).click();
      await trajectory.getByRole('tabpanel', { name: 'Result' }).getByText(/rows/).first().waitFor();
      await restartedPage.route(detailUrl.href, route => route.fulfill({ status: 403 }));
      await replay.waitFor({ state: 'hidden' });
      await restartedPage.unroute(detailUrl.href);
      assert.equal(await selection(), previousSession);
      assert.equal(await view.getByRole('button', { name: '#37', exact: true }).getAttribute('aria-expanded'), 'true');
      held.release();
      const truncated = await end(1);
      assert.equal(truncated.status, 'model_error', JSON.stringify(truncated));
      assert.equal(truncated.code, 'model_max_tokens');
      assert.equal(truncated.evidence.dsh_reason, 'max-tokens');
      assert.equal(truncated.evidence.dsh_session_archived, true);
      assert.notEqual(truncated.evidence.session_id, savedAnswer.evidence.session_id);
      assert.deepEqual(model.counts, new Map([[37, 3], [1, 1]]));
      let current;
      for (let i = 0; i < 100; i++) {
        [current] = (await (await restartedPage.request.get(executionsUrl)).json()).executions;
        if (current?.controlState === 'completed_with_failures') break;
        await setTimeout(200);
      }
      assert.equal(current?.controlState, 'completed_with_failures');
      const resumed = await restartedPage.request.post(new URL(api, url).href, { data: {
        action: 'resume', batchId: batch.batchId, executionId, expectedRevision: current.revision, requestId: crypto.randomUUID(),
      } });
      assert.ok(resumed.ok(), await resumed.text());
      const retried = await end(1, 2);
      assert.equal(retried.status, 'scored', JSON.stringify(retried));
      const second = await cli('show', '--run', run, '--question-id', '1');
      assert.equal(second.ex, 1);
      assert.deepEqual(model.counts, new Map([[37, 3], [1, 4]]));
      t.diagnostic(JSON.stringify({ image, outputLimit, scores: [37, 1].map((id) => ({ id, ex: 1 })),
        truncated: truncated.evidence.dsh_reason, requests: [...model.counts], usage: savedAnswer.evidence.usage }));
      assert.deepEqual(model.errors, []);
      await host.stop();
      host = start(0);
      const replayPage = await reopened.newPage();
      const replayView = await openEvaluation(replayPage, await host.ready, false);
      await replayView.getByLabel('评测批次', { exact: true }).selectOption(batch.batchId);
      await replayView.getByRole('button', { name: '查看 A 逐题结果' }).click();
      await replayView.getByRole('button', { name: '#37', exact: true }).click();
      await replayView.getByRole('button', { name: '打开原生会话', exact: true }).click();
      await replayPage.getByRole('dialog', { name: 'DSH 答题会话' })
        .getByText('Find the values for question 37', { exact: true }).waitFor();
      assert.deepEqual(model.counts, new Map([[37, 3], [1, 4]]));
    }
  } finally {
    held?.release();
    await browser.close();
    await host.stop();
  }
});

test('locked DSH strategy C consults the isolated current Semantic catalog and scores the submitted query', {
  skip: skipContainer, timeout: 180_000,
}, async t => {
  await localAnswerImage(semanticAnswerImage);
  const f = await birdFixture(t);
  const questions = JSON.parse(await readFile(f.dataset, 'utf8')).slice(0, 1);
  const { start, model, runRoot, catalogRoot } = await managedEvaluationHost(t, f, questions, { semantic: true });
  new KnowledgeStore(catalogRoot);
  seedMetrics(catalogRoot, [atomic, branded]);
  const field = { id: '01K00000000000000000000003', name: 'net_settlement_points',
    aliases: ['结算点数', 'NSP'], semantic_type: 'measure' };
  seedDocument(catalogRoot, 'field', field);
  seedDocument(catalogRoot, 'asset', { id: 'db0.sample', database: 'db0', table_name: 'sample', kind: 'table',
    source_system: 'sqlite', columns: [{ name: 'value', data_type: 'int', field_id: field.id, notes: 'SEMANTIC_ONLY' }] });
  seedDocument(catalogRoot, 'domain', { id: '01K00000000000000000000004', title: 'Sample', summary: '规则',
    status: 'active', body: '按行统计\n## 依据\ndev.json OPERATOR_ONLY' });
  const host = start(0);
  const browser = await launch();
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 1000 } });
    const view = await openEvaluation(page, await host.ready);
    const button = name => view.getByRole('button', { name, exact: true });
    await button('运行模型').click();
    await view.getByLabel('数据集', { exact: true }).selectOption('dev');
    await view.getByLabel('模型', { exact: true }).selectOption('synthetic');
    await view.getByLabel('题号', { exact: true }).fill('37');
    await button('预检').click();
    await button('创建批次').click();
    await view.getByText(/尚无策略执行/).waitFor({ timeout: 30_000 });
    const batch = view.getByLabel('评测批次', { exact: true });
    const batchId = await batch.inputValue();
    await button('查看结果').click();
    await batch.selectOption('');
    await button('补齐 C · 缺 1 题').click();
    await button('预检执行计划').click();
    const planner = view.getByRole('region', { name: '评测执行计划' });
    await planner.getByText(/已发布知识 · 资产 1 · 字段 3/).waitFor();
    await planner.getByText(/自动提供可用领域卡/u).waitFor();
    await planner.getByText(/待答 1 题.*待评分 0 题/).waitFor();
    assert.equal(model.counts.size, 0);
    await batch.selectOption(batchId);
    await button('运行模型').click();
    await button('策略 C · 本地 Semantic 知识').click({ timeout: 30_000 });
    await view.getByText(/已发布知识 · 资产 1 · 字段 3 · 指标 2 · 领域卡 1|无法读取或校验/).waitFor();
    assert.match(await view.innerText(), /已发布知识 · 资产 1 · 字段 3 · 指标 2 · 领域卡 1/);
    await page.setViewportSize({ width: 390, height: 850 });
    await page.waitForFunction(() => {
      const pane = document.querySelector('.sw-evaluation').closest('.sw-pane');
      return pane.scrollWidth <= pane.clientWidth && document.documentElement.scrollWidth <= innerWidth;
    });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await button('确认创建 C').click();
    await button('启动模型答题').waitFor({ timeout: 30_000 });
    assert.equal(model.counts.size, 0);
    const executionId = await view.getByLabel('评测执行', { exact: true }).inputValue();
    const run = join(runRoot, 'batches', executionId);
    const plan = readPlan(run);
    assert.equal(plan.image.tag, semanticAnswerImage);
    assert.ok(!('material_version' in plan.execution));
    const [asset] = await readdir(join(catalogRoot, 'assets'));
    const file = join(catalogRoot, 'assets', asset);
    await writeFile(file, (await readFile(file, 'utf8')).replace('SEMANTIC_ONLY', 'CURRENT_SEMANTIC_ONLY'));
    await button('启动模型答题').click();
    await button('确认启动').click();
    await view.getByText(/^(已完成|已结束，有基础设施失败|运行受阻)$/u).first().waitFor({ timeout: 100_000 });
    assert.equal(model.errors.length, 0, model.errors.map(String).join('\n'));
    assert.ok(await view.getByText('已完成', { exact: true }).isVisible(), await view.innerText());
    const { evidence } = JSON.parse(await readFile(join(run, 'questions', '37', 'answer.json'), 'utf8'));
    assert.equal(evidence.access.semantic_read_only, true);
    assert.equal(evidence.access.unreadable.native_descriptions, 1);
    assert.equal(evidence.question_only_verified, true);
    assert.equal(evidence.sql_validation.status, 'verified');
    assert.match(evidence.material_sha256, /^[a-f0-9]{64}$/);
    assert.equal(evidence.access.material_version, evidence.material_sha256);
    await button('查看结果').click();
    await view.getByLabel('对照策略', { exact: true }).selectOption({ label: 'C 相对 A' });
    await button('查看 C 逐题结果').click();
    await view.getByRole('button', { name: /#37/ }).first().click();
    await view.getByText('题目 #37', { exact: true }).first().waitFor();
    assert.equal(model.counts.get(37), 9);
  } finally {
    await browser.close();
    await host.stop();
  }
});

test('locked DSH strategy B sends only the current hint and keeps the selected comparison on return', {
  skip: skipContainer, timeout: 300_000,
}, async t => {
  await localAnswerImage();
  const f = await birdFixture(t);
  const questions = JSON.parse(await readFile(f.dataset, 'utf8'));
  questions[0].evidence = 'Green = 0\nUse the value column.  ';
  questions[1].evidence = '   ';
  questions[1].db_id = 'db1';
  const dir = join(f.dbRoot, 'db0', 'database_description');
  await mkdir(dir);
  await writeFile(join(dir, 'sample.csv'), 'original_column_name,column_name,column_description,data_format,value_description\nvalue,,synthetic,,');
  const { start, model, runRoot } = await managedEvaluationHost(t, f, questions, { simpleNative: true });
  const host = start(0);
  const browser = await launch();
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 1000 } });
  const view = page.getByRole('region', { name: 'BIRD Dev 评测' });
  const button = name => view.getByRole('button', { name, exact: true });
  page.on('pageerror', error => model.errors.push(error));
  const pair = view.getByLabel('对照策略', { exact: true });
  const group = view.getByLabel('分组分析', { exact: true });
  const snapshots = process.env.SEMANTIC_B_EVIDENCE_DIR;
  const capture = async name => {
    if (!snapshots) return;
    await mkdir(snapshots, { recursive: true });
    await page.screenshot({ path: join(snapshots, name + '.png'), animations: 'disabled' });
  };
  try {
    await openEvaluation(page, await host.ready);
    await button('运行模型').click();
    await view.getByLabel('数据集', { exact: true }).selectOption('dev');
    await view.getByLabel('模型', { exact: true }).selectOption('synthetic');
    await view.getByLabel('题号', { exact: true }).fill('37,1');
    await button('预检').click();
    await button('创建批次').click();
    await button('策略 B · 额外文本资料').click({ timeout: 30000 });
    await view.getByRole('region', { name: 'B 执行预检' }).getByText(/随题提供非空 evidence/).waitFor();
    assert.equal(model.first.length, 0);
    await button('确认创建 B').click();
    await button('启动模型答题').waitFor({ timeout: 30000 });
    const b = await view.getByLabel('评测执行', { exact: true }).inputValue();
    for (const strategy of ['B', 'A']) {
      if (strategy === 'A') await selectStrategy(view, 'A');
      await button('启动模型答题').click();
      await button('确认启动').click();
      await view.getByText('已完成', { exact: true }).waitFor({ timeout: 90000 });
    }
    const [hinted, blank, basic, second] = model.first;
    assert.equal(hinted.user, 'Question:\n' + questions[0].question + '\n\nEvidence:\nGreen = 0\nUse the value column.  ');
    assert.equal(basic.user, questions[0].question);
    assert.equal(blank.user, second.user);
    assert.equal(blank.user, questions[1].question);
    const answer = async id => JSON.parse(await readFile(join(runRoot, 'batches', b, 'questions', id, 'answer.json'), 'utf8'));
    const { evidence } = await answer('37');
    assert.equal(evidence.question_with_evidence_verified, true);
    assert.equal(evidence.question_only_verified, undefined);
    assert.equal(evidence.access.descriptions_read_only, true);
    assert.equal((await answer('1')).evidence.question_only_verified, true);
    await button('查看结果').click();
    await view.getByLabel('评测批次', { exact: true }).selectOption('');
    await pair.selectOption({ label: 'C 相对 B' });
    assert.doesNotMatch(await group.textContent(), /查阅/u);
    await pair.selectOption({ label: 'B 相对 A' });
    await view.getByText(/可比 2 \/ 2 题 · 净变化 0.0/).waitFor();
    await view.getByText(/无法单独归因于说明或提示/).waitFor();
    await group.selectOption('evidence');
    await button('无题目提示').waitFor();
    await capture('groups');
    await button('有题目提示').click();
    const table = view.getByRole('table', { name: '逐题比较' });
    await table.getByRole('button', { name: /#37/ }).click();
    const hint = view.getByRole('region', { name: 'B 详情' }).getByText(/Green = 0/);
    await hint.waitFor();
    assert.doesNotMatch(await view.getByRole('region', { name: 'A 详情' }).innerText(), /Green = 0/);
    await button('本批对照 · 匹配 1 题').click();
    await button('返回汇总结果').waitFor();
    await hint.waitFor();
    await pair.selectOption({ label: 'C 相对 A' });
    await view.getByText('A 和 C 均有可读报告时才能计算同题变化。').waitFor();
    assert.equal(await group.inputValue(), '');
    assert.equal(await table.count(), 0);
    await button('返回汇总结果').click();
    await hint.waitFor();
    assert.equal(await pair.locator('option:checked').textContent(), 'B 相对 A');
    assert.equal(await group.inputValue(), 'evidence');
    await page.setViewportSize({ width: 390, height: 850 });
    await hint.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => {
      const pane = document.querySelector('.sw-evaluation').closest('.sw-pane');
      return pane.scrollWidth <= pane.clientWidth && document.documentElement.scrollWidth <= innerWidth;
    });
    await capture('detail-narrow');
    await view.getByRole('region', { name: 'B 详情' }).getByRole('button', { name: '打开原生会话' }).click();
    await page.getByRole('dialog', { name: 'DSH 答题会话' }).getByText(/Green = 0/).first().waitFor();
    assert.equal(model.first.length, 4);
    assert.deepEqual(model.errors, []);
  } catch (error) {
    await capture('failed');
    throw new Error(String(error) + '\n' + await page.locator('body').innerText() + '\n' + model.errors.map(String).join('\n'), { cause: error });
  } finally {
    await browser.close();
    await host.stop();
  }
});

test('locked DSH samples B first then A, compares both sessions and restores the selected run', {
  skip: skipContainer, timeout: 240_000,
}, async t => {
  await localAnswerImage();
  const f = await birdFixture(t);
  const questions = JSON.parse(await readFile(f.dataset, 'utf8'));
  questions[1].db_id = 'db1';
  const dir = join(f.dbRoot, 'db0', 'database_description');
  await mkdir(dir);
  await writeFile(join(dir, 'sample.csv'), 'original_column_name,column_name,column_description,data_format,value_description\nvalue,,synthetic,,');
  const { start, model, runRoot } = await managedEvaluationHost(t, f, questions, { simpleNative: true });
  const host = start(0);
  const browser = await launch();
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 960 } });
  const url = await host.ready;
  let view = await openEvaluation(page, url);
  const button = name => view.getByRole('button', { name, exact: true });
  const launchModel = async () => {
    await button('启动模型答题').click();
    await button('确认启动').click();
    await view.getByText('已完成', { exact: true }).waitFor({ timeout: 75_000 });
  };
  try {
    await button('运行模型').click();
    await view.getByLabel('数据集', { exact: true }).selectOption('dev');
    await view.getByLabel('模型', { exact: true }).selectOption('synthetic');
    await button('预检下一批').click();
    await button('确认生成批次').click();
    await view.getByText(/尚无策略执行/).waitFor({ timeout: 30_000 });
    const nativeId = await selectStrategy(view, 'B');
    assert.equal(model.counts.size, 0);
    await launchModel();
    const batchId = await view.getByLabel('评测批次').inputValue();
    assert.ok(model.first.every(call => call.names.includes('read')));
    assert.equal(await button('策略 B · 额外文本资料').count(), 0);
    const executionId = await selectStrategy(view, 'A');
    assert.match(executionId, /^exec-/u);
    assert.deepEqual([...model.counts].sort(([a], [b]) => b - a), [[37, 3], [1, 3]]);
    await launchModel();
    await button('查看结果').click();
    assert.deepEqual(model.first.slice(0, 2).map(call => call.user),
      model.first.slice(2).map(call => 'Question:\n' + call.user + '\n\nEvidence:\nprivate evidence'));
    assert.ok(model.first.slice(2).every(call => !call.names.includes('read')));
    const overview = view.getByRole('region', { name: '批次策略总览' });
    await overview.getByText(/可比 2 \/ 2 题 · 净变化 0.0/u).waitFor();
    assert.equal(await view.getByLabel('评测执行').count(), 0);
    assert.equal(await button('比较执行').count(), 0);
    assert.match(await overview.innerText(), /B 相对 A/);
    await button('双方都对 2').click();
    const table = view.getByRole('table', { name: '逐题比较' });
    await table.getByRole('button', { name: /#37/u }).click();
    const sessions = new Set();
    for (const [name, id] of [['A ', executionId], ['B ', nativeId]]) {
      const section = view.getByRole('region', { name: name + '详情' });
      await section.getByText('SELECT DISTINCT value FROM sample', { exact: true }).waitFor();
      await section.getByText(/含重试合计.*输出/u).waitFor();
      const answer = JSON.parse(await readFile(join(runRoot, 'batches', id, 'questions', '37', 'answer.json'), 'utf8'));
      sessions.add(answer.evidence.session_id);
      await section.getByText(id, { exact: true }).waitFor();
      await section.getByRole('button', { name: '打开原生会话' }).click();
      const dialog = page.getByRole('dialog', { name: 'DSH 答题会话' });
      await dialog.getByText(/Compare .*37/u).first().waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
    }
    assert.equal(sessions.size, 2);
    if (process.env.SEMANTIC_EVAL_EVIDENCE_DIR) {
      await mkdir(process.env.SEMANTIC_EVAL_EVIDENCE_DIR, { recursive: true });
      await page.setViewportSize({ width: 1440, height: 2000 });
      await view.getByRole('region', { name: '差异明细' }).screenshot({
        path: join(process.env.SEMANTIC_EVAL_EVIDENCE_DIR, 'eval-ba.png'), animations: 'disabled',
      });
    }
    await page.setViewportSize({ width: 390, height: 850 });
    await page.waitForFunction(() => {
      const pane = document.querySelector('.sw-evaluation').closest('.sw-pane');
      return pane.scrollWidth <= pane.clientWidth && document.documentElement.scrollWidth <= innerWidth;
    });
    await page.setViewportSize({ width: 1440, height: 960 });
    await button('返回批次总览').click();
    await overview.waitFor();
    await button('查看 A 逐题结果').click();
    const target = view.getByLabel('目标库', { exact: true });
    await target.selectOption('db0');
    assert.equal(await button('#37').getAttribute('aria-expanded'), 'true');
    await button('#37').click();
    const held = Promise.withResolvers(), release = Promise.withResolvers();
    const delayed = '**/' + api + '?view=question&batchId=' + batchId + '&questionId=37&executionId=' + executionId;
    await page.route(delayed, async route => {
      const response = await route.fetch();
      held.resolve();
      await release.promise;
      await route.fulfill({ response }).catch(() => {});
    }, { times: 1 });
    try {
      await button('#37').click();
      await Promise.race([held.promise, setTimeout(10_000, undefined, { ref: false }).then(() => assert.fail('Missing question request'))]);
      await button('B 逐题结果').click();
      await view.getByRole('heading', { name: '题目 #37' }).waitFor();
      assert.equal(await target.inputValue(), 'db0');
    } finally { release.resolve(); }
    await page.unrouteAll({ behavior: 'wait' });
    const hint = view.getByText(questions[0].evidence, { exact: true });
    await hint.waitFor();
    await button('刷新评测').click();
    await button('返回批次总览').click();
    await button('查看 B 逐题结果').click();
    await view.getByRole('heading', { name: '题目 #37' }).waitFor();
    assert.equal(await target.inputValue(), 'db0');
    await button('A 逐题结果').click();
    await view.getByText(/策略 A · exec-/).waitFor();
    await view.getByRole('heading', { name: '题目 #37' }).waitFor();
    assert.equal(await hint.count(), 0);
    const guest = await browser.newContext();
    const endpoint = new URL(api, url);
    for (const query of ['view=overview&batchId=' + batchId, 'view=executions&batchId=' + batchId,
      'view=report&batchId=' + batchId + '&executionId=' + nativeId]) {
      assert.ok([302, 401, 403].includes((await guest.request.get(endpoint.href + '?' + query, { maxRedirects: 0 })).status()));
    }
    assert.ok([302, 401, 403].includes((await guest.request.post(endpoint.href, { maxRedirects: 0,
      data: { action: 'add-execution', strategy: 'A', batchId, requestId: crypto.randomUUID() },
    })).status()));
    await guest.close();
    view = await openEvaluation(page, url, false);
    await button('运行模型').click();
    await view.getByText('已完成', { exact: true }).waitFor();
    assert.equal(await view.getByLabel('评测执行').inputValue(), executionId);
    assert.deepEqual([...model.counts].sort(([a], [b]) => b - a), [[37, 6], [1, 6]]);
    await button('查看结果').click();
    await view.getByLabel('评测批次', { exact: true }).selectOption('');
    assert.equal(await view.getByLabel('评测轮次').count(), 0);
    const round = view.getByRole('region', { name: '评测汇总' });
    for (const [strategy, expected] of [['B', nativeId], ['A', executionId]]) {
      await round.getByText(/可比 2 \/ 2 题/).waitFor();
      await round.getByText(/模型 合成模型/).waitFor();
      await button('查看 ' + strategy + ' 逐题结果').click();
      await round.getByText(new RegExp('策略 ' + strategy)).waitFor();
      const detail = page.waitForResponse(response => {
        const params = new URL(response.url()).searchParams;
        return params.get('view') === 'question' && params.get('executionId') === expected;
      });
      await button('#37').click();
      assert.equal((await (await detail).json()).executionId, expected);
      await button('#37').click();
      await button('返回评测总览').click();
    }
    await button('双方都对 2').click();
    await button('#37').click();
    for (const name of ['A 详情', 'B 详情']) {
      const section = round.getByRole('region', { name });
      await section.getByRole('button', { name: '打开原生会话' }).click();
      const dialog = page.getByRole('dialog', { name: 'DSH 答题会话' });
      await dialog.getByText(/Compare .*37/u).first().waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
    }
    await button('返回评测总览').click();
    const selectedPlan = join(runRoot, 'batches', executionId, 'batch.json');
    await rename(selectedPlan, selectedPlan + '.held');
    try {
      await button('刷新评测').click();
      await round.getByRole('alert').filter({ hasText: '批次缺失' }).waitFor();
      await round.getByText('可比 0 / 2 题', { exact: false }).waitFor();
      await round.getByRole('region', { name: '策略 B', exact: true }).getByText('完整判分').waitFor();
    } finally { await rename(selectedPlan + '.held', selectedPlan); }
    await button('刷新评测').click();
    await round.getByText(/可比 2 \/ 2 题/).waitFor();
    assert.deepEqual(model.errors, []);
  } catch (error) {
    throw new Error(String(error) + '\n' + await view.innerText() + '\n' + model.errors.map(String).join('\n'), { cause: error });
  } finally {
    await browser.close();
    await host.stop();
  }
});

test('locked DSH A/B previews native CSV, isolates both contracts and replays visible descriptions after refresh', {
  skip: skipContainer, timeout: 300_000,
}, async t => {
  const image = await localAnswerImage();
  const f = await birdFixture(t);
  const questions = JSON.parse(await readFile(f.dataset, 'utf8'));
  questions[0].evidence = 'Use the value column.';
  questions[0].SQL += ' /* SCORE_ONLY */';
  questions[1].db_id = 'db1';
  questions.push({ ...questions[1], question_id: 2, question: 'Direct answer for 2', db_id: 'db2' });
  const cols = Array.from({ length: 10 }, (_, i) => 'c' + i);
  const db = new DatabaseSync(join(f.dbRoot, 'db0', 'db0.sqlite'));
  db.exec('CREATE TABLE samples (' + cols.join(',') + ')');
  db.close();
  const csv = async (name, table, data) => {
    const dir = join(f.dbRoot, name, 'database_description');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, table + '.csv'), 'original_column_name,column_name,column_description,data_format,value_description\n' + data);
  };
  const { start, model, runRoot } = await managedEvaluationHost(t, f, questions, { compareNative: true });
  const host = start(0);
  const browser = await launch();
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 1000 } });
  const url = await host.ready;
  let view = await openEvaluation(page, url);
  const button = name => view.getByRole('button', { name, exact: true });
  const launchModel = async () => {
    await button('启动模型答题').click();
    await button('确认启动').click();
    await view.getByText(/^(已完成|已结束，有基础设施失败|运行受阻)$/u).first().waitFor({ timeout: 100_000 });
    assert.equal(model.errors.length, 0, model.errors.map(String).join('\n'));
    assert.ok(await view.getByText('已完成', { exact: true }).isVisible());
  };
  try {
    await button('运行模型').click();
    await view.getByLabel('数据集', { exact: true }).selectOption('dev');
    await view.getByLabel('模型', { exact: true }).selectOption('synthetic');
    await view.getByLabel('题号', { exact: true }).fill('37,1,2');
    await button('预检').click();
    await button('创建批次').click();
    const basicId = await selectStrategy(view, 'A');
    await launchModel();
    const batchId = await view.getByLabel('评测批次').inputValue();
    await button('查看结果').click();
    await view.getByLabel('评测批次').selectOption(batchId);
    await button('策略 B · 额外文本资料').click();
    const preview = view.getByRole('region', { name: 'B 执行预检' });
    await preview.getByText(/没有有效说明/).waitFor({ timeout: 25000 });
    assert.equal(await button('确认创建 B').isDisabled(), true);
    await csv('db0', 'sample', 'value,,code,integer,0 means GREEN_ONLY_IN_CSV');
    await csv('db1', 'sample', 'value,,code,integer,1 means RED_ONLY_IN_CSV');
    await csv('db0', 'samples', cols.map(c => c + ',,a number,,').join('\n'));
    await publishFixture(f.dbRoot);
    await button('策略 B · 额外文本资料').click();
    await view.getByText(/库 2 \/ 11.*表 3 \/ 12.*列 12 \/ 21/).waitFor({ timeout: 25000 });
    await preview.getByText(/导入诊断/).click();
    await preview.getByText(/缺少说明文件/).first().waitFor();
    const evidence = process.env.SEMANTIC_EVAL_EVIDENCE_DIR;
    if (evidence) {
      await mkdir(evidence, { recursive: true });
      await preview.screenshot({ path: join(evidence, 'eval-ab-preview.png'), animations: 'disabled' });
    }
    await preview.getByText(/运行条件 · 差异项/).click();
    await preview.getByRole('cell', { name: 'bird-sqlite-v6-native-evidence-v1', exact: true }).waitFor();
    assert.doesNotMatch(await preview.innerText(), /镜像|sha256:/u);
    await button('确认创建 B').click();
    await view.getByText('待启动', { exact: true }).waitFor({ timeout: 25000 });
    const executionId = await view.getByLabel('评测执行').inputValue();
    assert.match(executionId, /^exec-/);
    assert.deepEqual([...model.counts], [[37, 3], [1, 3], [2, 3]]);
    await csv('db0', 'sample', 'value,,code,integer,0 means UPDATED_ONLY_IN_CSV');
    await publishFixture(f.dbRoot);
    await launchModel();
    assert.equal(model.first.length, 6);
    for (let i = 0; i < 3; i++) {
      const [a, b] = [model.first[i], model.first[i + 3]];
      assert.equal(a.user, questions[i].question);
      assert.equal(b.user, 'Question:\n' + a.user + '\n\nEvidence:\n' + questions[i].evidence);
      assert.ok(b.system.startsWith(a.system + '\n'));
      assert.deepEqual(b.names, [...a.names, 'read'].sort());
    }
    const answer = async id => JSON.parse(await readFile(join(runRoot, 'batches', id, 'questions', '37', 'answer.json'), 'utf8'));
    const a = await answer(basicId), b = await answer(executionId);
    assert.equal(a.evidence.access.unreadable.native_descriptions, 1);
    assert.equal(b.evidence.access.descriptions_read_only, true);
    for (const data of [a, b]) {
      const { unreadable } = data.evidence.access;
      assert.ok(unreadable.csv_descriptions >= 11 && unreadable.dataset && unreadable.reference_sql && unreadable.scoring_files);
      assert.equal(data.evidence.dsh_session_archived, true);
    }
    assert.match(model.pages.join('\n'), /UPDATED_ONLY_IN_CSV/);
    assert.doesNotMatch(model.pages.join('\n'), /GREEN_ONLY_IN_CSV/);
    await button('查看结果').click();
    const table = view.getByRole('table', { name: '逐题比较' });
    const right = view.getByRole('region', { name: 'B 详情' });
    const overview = view.getByRole('region', { name: '批次策略总览' });
    assert.equal(await table.count(), 0);
    if (evidence) await overview.screenshot({ path: join(evidence, 'p1-overview.png'), animations: 'disabled' });
    await overview.getByText(/双方均正确的配对成本/).click();
    await button('仅 A 对 1').click();
    await table.getByRole('button', { name: /#1$/ }).click();
    await button('仅 B 对 1').click();
    await table.getByRole('button', { name: /#37/ }).click();
    await right.getByRole('button', { name: '打开原生会话' }).click();
    const dialog = page.getByRole('dialog', { name: 'DSH 答题会话' });
    await dialog.getByRole('tab', { name: '轨迹' }).click();
    const trajectory = dialog.getByRole('tabpanel', { name: '轨迹' });
    await trajectory.getByRole('row', { name: /read/ }).first().waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await view.getByLabel('分组分析', { exact: true }).inputValue(), '');
    assert.equal(await table.getByRole('button', { name: /#37/ }).getAttribute('aria-expanded'), 'true');
    if (evidence) {
      await page.setViewportSize({ width: 1440, height: 3400 });
      await view.getByRole('region', { name: '差异明细' }).screenshot({ path: join(evidence, 'eval-ab.png'), animations: 'disabled' });
    }
    await page.setViewportSize({ width: 390, height: 850 });
    await page.waitForFunction(() => {
      const pane = document.querySelector('.sw-evaluation').closest('.sw-pane');
      return pane.scrollWidth <= pane.clientWidth && document.documentElement.scrollWidth <= innerWidth;
    });
    await page.setViewportSize({ width: 1440, height: 960 });
    view = await openEvaluation(page, url, false);
    await button('查看结果').click();
    await view.getByLabel('评测批次').selectOption(batchId);
    await button('查看 B 逐题结果').click();
    await view.getByRole('table', { name: '逐题结果' }).getByRole('button', { name: /#37/ }).click();
    await view.getByText('题目 #37', { exact: true }).first().waitFor();
    await view.getByText('本题资料摘要 ' + b.evidence.material_sha256).first().waitFor();
    t.diagnostic(JSON.stringify({ image: image.id, material: b.evidence.material_sha256, counts: [...model.counts],
      sessions: [a.evidence.session_id, b.evidence.session_id] }));
  } catch (error) {
    const dialog = page.getByRole('dialog', { name: 'DSH 答题会话' });
    const visible = await dialog.isVisible() ? dialog : view;
    throw new Error(String(error) + '\n' + await visible.innerText() + '\n' + model.errors.map(String).join('\n'), { cause: error });
  } finally {
    await browser.close();
    await host.stop();
  }
});

test('locked DSH continues and pauses managed batches across page and host lifetimes', {
  skip: skipContainer, timeout: 420_000,
}, async (t) => {
  const image = await localAnswerImage();
  const fixture = await birdFixture(t);
  const dataset = JSON.parse(await readFile(fixture.dataset, 'utf8'));
  dataset[1].db_id = 'db1';
  const managed = await managedEvaluationHost(t, fixture, dataset);
  const { model, runRoot, start } = managed;
  let host = start(0);
  let url = await host.ready;
  const browser = await launch();
  const releases = [];
  try {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
    let page = await context.newPage();
    let view = await openEvaluation(page, url);
    const post = (body) => page.request.post(new URL(api, url).href, { data: body, maxRedirects: 0 });
    const guest = await browser.newContext();
    assert.ok([302, 401, 403].includes((await guest.request.post(new URL(api, url).href, {
      data: { action: 'preview', datasetId: 'dev', modelId: 'synthetic', questionIds: [37, 1] }, maxRedirects: 0,
    })).status()));
    await guest.close();
    assert.equal((await post({ action: 'preview', datasetId: 'dev', modelId: 'synthetic', questionIds: [37], image: 'forged' })).status(), 400);

    const state = (status) => view.getByText(status, { exact: true }).waitFor({ timeout: 60_000 })
      .catch(async (error) => {
        const batchId = await selected();
        const address = new URL(api + '?view=batches', url);
        const { batches } = await (await page.request.get(address.href)).json();
        const batch = batches?.find((entry) => entry.batchId === batchId);
        throw new Error(JSON.stringify({ expected: status, batch, requests: [...model.counts], errors: model.errors.map(String) }) +
          '\n' + await view.innerText(), { cause: error });
      });
    const selected = () => view.getByLabel('评测批次').inputValue();
    const gate = () => {
      const pending = model.hold(37);
      releases.push(pending.release);
      return pending;
    };
    const arrive = async (pending) => {
      await Promise.race([pending.arrived, setTimeout(60_000, undefined, { ref: false }).then(async () => {
        const batchId = await selected();
        const checkpoint = await readFile(join(runRoot, 'batches', runs.get(batchId), 'questions', '37', 'attempts', '1', 'end.json'), 'utf8')
          .then((text) => { const { status, code, evidence } = JSON.parse(text); return { status, code, evidence }; }, () => undefined);
        assert.fail('Upstream requests ' + JSON.stringify([...model.counts]) + ' · ' + model.errors.map(String).join(' · ') +
          '\n' + JSON.stringify(checkpoint) + '\n' + await view.innerText());
      })]);
    };
    const runs = new Map();
    async function create(checkBadInput = false, ids = [37, 1]) {
      await view.getByRole('button', { name: '运行模型', exact: true }).click();
      await view.getByLabel('数据集', { exact: true }).selectOption('dev').catch(async (error) => {
        throw new Error(await view.innerText(), { cause: error });
      });
      await view.getByLabel('模型', { exact: true }).selectOption('synthetic');
      if (checkBadInput) {
        await view.getByLabel('题号', { exact: true }).fill('37,INVALID');
        await view.getByRole('button', { name: '预检', exact: true }).click();
        await view.getByRole('alert').filter({ hasText: '非负整数题号' }).waitFor();
      }
      await view.getByLabel('题号', { exact: true }).fill(ids.join(','));
      await view.getByRole('button', { name: '预检', exact: true }).click();
      await view.getByText(`${ids.length} 题 · 11 个候选库`, { exact: true }).waitFor();
      const createButton = view.getByRole('button', { name: '创建批次', exact: true });
      const accepted = () => page.waitForResponse((res) => res.request().method() === 'POST' && res.status() === 202);
      let receipt;
      if (checkBadInput) {
        let original;
        const requestIds = [];
        const route = async (route) => {
          if (route.request().method() !== 'POST') return route.continue();
          const { action, requestId } = route.request().postDataJSON();
          if (action !== 'create') return route.continue();
          requestIds.push(requestId);
          if (requestIds.length === 1) {
            const reply = await route.fetch();
            assert.equal(reply.status(), 202);
            original = await reply.json();
            return route.abort();
          }
          if (requestIds.length === 2) return route.fulfill({ status: 401, body: 'expired session' });
          return route.continue();
        };
        await page.route('**/' + api, route);
        await createButton.click();
        await view.getByRole('alert').filter({ hasText: '宿主的连接中断' }).waitFor();
        const retry = view.getByRole('button', { name: '重试上次提交', exact: true });
        await retry.click();
        await view.getByRole('alert').filter({ hasText: '评测访问已失效' }).waitFor();
        assert.equal(await retry.count(), 0);
        await view.getByRole('button', { name: '刷新评测' }).click();
        const reply = accepted();
        await retry.click();
        receipt = await (await reply).json();
        await page.unroute('**/' + api, route);
        assert.equal(requestIds.length, 3);
        assert.equal(new Set(requestIds).size, 1);
        assert.equal(receipt.jobId, original.jobId);
      } else {
        const reply = accepted();
        await createButton.click();
        receipt = await (await reply).json();
      }
      try {
        runs.set(receipt.batchId, await selectStrategy(view, 'A'));
      } catch (error) {
        const read = async query => (await page.request.get(new URL(api + '?' + query, url).href)).json();
        const job = await read('view=job&jobId=' + receipt.jobId);
        const entries = await read('view=executions&batchId=' + receipt.batchId);
        throw new Error(JSON.stringify({ job, entries }) + '\n' + await view.innerText(), { cause: error });
      }
      await state('待启动');
      assert.equal(await selected(), receipt.batchId);
      return receipt.batchId;
    }
    async function launchModel(resume = false) {
      await view.getByRole('button', { name: '运行模型', exact: true }).click();
      await view.getByRole('button', { name: resume ? '继续运行' : '启动模型答题', exact: true }).click();
      await view.getByRole('button', { name: resume ? '确认继续' : '确认启动', exact: true }).click();
    }
    const answerPath = (id, question) => join(runRoot, 'batches', runs.get(id), 'questions', String(question), 'answer.json');
    const scorePath = (id, question) => join(runRoot, 'batches', runs.get(id), 'questions', String(question), 'score', 'results.json');
    async function verify(id) {
      const answers = await Promise.all([37, 1].map(async (question) => JSON.parse(await persisted(answerPath(id, question)))));
      for (const { evidence } of answers) {
        assert.equal(evidence.question_only_verified, true);
        assert.equal(evidence.access.databases.length, 11);
        assert.equal(evidence.access.snapshot_read_only, true);
        assert.equal(evidence.access.loopback_only, true);
        assert.equal(evidence.model_requests, 3);
      }
      assert.equal(new Set(answers.map(({ evidence }) => evidence.session_id)).size, 2);
      for (const question of [37, 1]) assert.equal(JSON.parse(await persisted(scorePath(id, question)))[0].ex, 1);
    }
    const closed = await create(true);
    assert.equal(model.counts.size, 0);
    const store = join(runRoot, 'snapshots');
    const batchPath = (id) => join(runRoot, 'batches', id);
    const firstPlan = readPlan(batchPath(closed));
    assert.equal(firstPlan.format_version, 3);
    const sharedRoot = join(store, firstPlan.snapshot_id, 'databases');
    const sharedFiles = firstPlan.snapshot.map(({ path }) => join(sharedRoot, path));
    const footprint = async () => Promise.all(sharedFiles.map(async (file) => {
      const { size, ino } = await stat(file);
      return [size, ino];
    }));
    const originalFootprint = await footprint();
    const subset = await create(false, [1]);
    assert.equal(readPlan(batchPath(subset)).snapshot_id, firstPlan.snapshot_id);
    assert.deepEqual(readPlan(batchPath(subset)).questions.map(({ question_id }) => question_id), [1]);
    assert.deepEqual(await footprint(), originalFootprint);
    assert.deepEqual((await readdir(store, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map(({ name }) => name),
      [firstPlan.snapshot_id]);
    await assert.rejects(access(join(batchPath(subset), 'snapshot')), { code: 'ENOENT' });
    assert.equal(model.counts.size, 0);
    await view.getByLabel('评测批次').selectOption(closed);
    const first = gate();
    await launchModel();
    await arrive(first);
    await page.close();
    first.release();
    await persisted(scorePath(closed, 37));
    page = await context.newPage();
    view = await openEvaluation(page, url, false);
    await view.getByLabel('评测批次').selectOption(closed);
    await view.getByRole('region', { name: '策略 A' }).getByText('已完成', { exact: true }).waitFor({ timeout: 60_000 });
    await verify(closed);

    const paused = await create();
    const runModel = view.getByRole('button', { name: '运行模型', exact: true });
    assert.equal(await runModel.getAttribute('aria-pressed'), 'true');
    await runModel.click();
    assert.equal(await selected(), paused, 'Clicking the active model view keeps the newly created batch selected');
    const pausedGate = gate();
    await launchModel();
    await arrive(pausedGate);
    await state('正在运行');
    const countSecond = model.counts.get(1);
    await view.getByRole('button', { name: '暂停', exact: true }).click();
    await state('正在处理的题目完成后暂停');
    pausedGate.release();
    await state('已暂停');
    assert.equal(model.counts.get(1), countSecond);
    const firstScore = createHash('sha256').update(await persisted(scorePath(paused, 37))).digest('hex');
    const countFirst = model.counts.get(37);
    await launchModel(true);
    await state('已完成');
    assert.equal(model.counts.get(37), countFirst);
    assert.equal(createHash('sha256').update(await persisted(scorePath(paused, 37))).digest('hex'), firstScore);
    await verify(paused);

    const interrupted = await create();
    const restartGate = gate();
    await launchModel();
    await arrive(restartGate);
    await host.interrupt();
    restartGate.release();
    const beforeRestart = [...model.counts];
    host = start(Number(url.port));
    url = await host.ready;
    view = await openEvaluation(page, url, false);
    await view.getByLabel('评测批次').selectOption(interrupted);
    await state('宿主已中断');
    assert.deepEqual([...model.counts], beforeRestart);
    await launchModel(true);
    await state('已完成');
    await verify(interrupted);
    assert.deepEqual(model.errors, []);
    assert.deepEqual([...model.counts], [[37, 10], [1, 9]]);
    const source = new DatabaseSync(join(fixture.dbRoot, 'db1', 'db1.sqlite'));
    source.exec('DROP TABLE sample');
    source.close();
    await publishFixture(fixture.dbRoot);
    const updated = await create(false, [1]);
    const newVersion = readPlan(batchPath(updated)).snapshot_id;
    assert.notEqual(newVersion, firstPlan.snapshot_id);
    assert.deepEqual(await footprint(), originalFootprint);
    await view.getByLabel('评测批次').selectOption(interrupted);
    await view.getByRole('button', { name: '查看结果', exact: true }).click();
    const restored = view.getByRole('region', { name: '策略 A', exact: true });
    await restored.getByText('2 / 2', { exact: true }).waitFor();
    assert.deepEqual([...model.counts], [[37, 10], [1, 9]]);
    t.diagnostic(JSON.stringify({ image, closed, paused, interrupted, upstreamRequests: [...model.counts], preservedScore: firstScore,
      sharedVersion: firstPlan.snapshot_id, newVersion, databaseFiles: originalFootprint.length,
      databaseBytes: originalFootprint.reduce((bytes, [size]) => bytes + size, 0) }));
    const collapse = page.getByRole('button', { name: '收起会话' });
    if (await collapse.isVisible()) await collapse.click();
    await page.setViewportSize({ width: 390, height: 850 });
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth &&
      document.querySelector('.sw-evaluation').closest('.sw-pane').scrollWidth <=
        document.querySelector('.sw-evaluation').closest('.sw-pane').clientWidth);
    if (process.env.SEMANTIC_EVAL_EVIDENCE_DIR) {
      await mkdir(process.env.SEMANTIC_EVAL_EVIDENCE_DIR, { recursive: true });
      await restored.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(process.env.SEMANTIC_EVAL_EVIDENCE_DIR, 'dsh-evaluation-restored-narrow.png'), animations: 'disabled' });
    }
  } finally {
    releases.forEach((release) => release());
    await browser.close();
    await host.stop();
  }
});

test('locked DSH freezes samples without executions, runs B alone and restores strategy progress', {
  skip: skipContainer, timeout: 360_000,
}, async (t) => {
  const image = await localAnswerImage();
  const fixture = await birdFixture(t);
  const dataset = JSON.parse(await readFile(fixture.dataset, 'utf8'));
  dataset[1].db_id = 'db1';
  dataset.push({ ...dataset[1], question_id: 91, db_id: 'db2', question: 'Compare fixture for 91' });
  const dir = join(fixture.dbRoot, 'db0', 'database_description');
  await mkdir(dir);
  await writeFile(join(dir, 'sample.csv'), 'original_column_name,column_name,column_description,data_format,value_description\nvalue,,synthetic,,');
  const managed = await managedEvaluationHost(t, fixture, dataset, { nativeOnly: true });
  const { model, runRoot, start } = managed;
  let host = start(0);
  let url = await host.ready;
  const browser = await launch();
  const gates = [];
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
    let view;
    async function openSampling(firstStart) {
      view = await openEvaluation(page, url, firstStart);
      await view.getByRole('button', { name: '运行模型', exact: true }).click();
      await view.getByLabel('数据集', { exact: true }).selectOption('dev');
      await view.getByLabel('模型', { exact: true }).selectOption('synthetic');
    }
    const button = (name) => view.getByRole('button', { name, exact: true });
    const batchSize = () => view.getByLabel('每批题数', { exact: true });
    const progress = (name, graded, total) => view.getByRole('region', { name, exact: true })
      .getByText(`已判分 · A 0 / ${total} · B ${graded} / ${total} · C 0 / ${total}`, { exact: true }).waitFor({ timeout: 60_000 });
    const waitForRound = (graded) => progress('分配进度', graded, 3);
    async function setSize(size) {
      await batchSize().fill(String(size));
      const response = page.waitForResponse((reply) => reply.url() === new URL(api, url).href &&
        reply.request().method() === 'POST' && reply.request().postDataJSON().action === 'set-batch-size');
      await button('保存每批题数').click();
      assert.equal((await response).ok(), true);
    }
    async function sampling() {
      const address = new URL(api + '?view=sampling&datasetId=dev&modelId=synthetic', url);
      const response = await page.request.get(address.href);
      assert.equal(response.ok(), true);
      return response.json();
    }
    async function preview(expected, available) {
      await button('预检下一批').click();
      await view.getByText(`预计抽样 ${expected} 题 · 剩余可分配 ${available} 题`, { exact: true }).waitFor();
    }
    function holdNext() {
      const pending = model.hold();
      gates.push(pending);
      return pending;
    }
    const arrive = (pending) => Promise.race([pending.arrived, setTimeout(60_000, undefined, { ref: false }).then(async () => {
      assert.fail('Upstream requests ' + JSON.stringify([...model.counts]) + ' · ' + model.errors.map(String).join(' · ') +
        '\n' + await view.innerText());
    })]);
    const batchPath = (id) => join(runRoot, 'batches', id);
    const ids = (id) => readPlan(batchPath(id)).questions.map(({ question_id }) => question_id);
    const score = (id, questionId) => persisted(join(batchPath(id), 'questions', String(questionId), 'score', 'results.json'));

    await openSampling(true);
    await setSize(2);
    await preview(2, 3);
    assert.equal(model.counts.size, 0);
    assert.equal((await sampling()).current, undefined);
    await button('确认生成批次').click();
    await view.getByText(/尚无策略执行/).waitFor({ timeout: 30_000 });
    const frozen = (await sampling()).current.latestBatch;
    assert.equal(frozen.state, 'frozen');
    const executions = async id => (await (await page.request.get(new URL(api + '?view=executions&batchId=' + id, url).href)).json()).executions;
    assert.deepEqual(await executions(frozen.batchId), []);
    await button('查看结果').click();
    const empty = view.getByRole('region', { name: '批次策略总览' });
    await empty.getByText(/批次 .* · 2 题/).waitFor();
    assert.equal(await empty.getByText('未创建执行', { exact: true }).count(), 3);
    assert.doesNotMatch(await empty.innerText(), /0\.0%/);
    await view.getByLabel('评测批次', { exact: true }).selectOption('');
    const allocation = view.getByRole('region', { name: '评测汇总', exact: true });
    await allocation.getByText('尚未运行策略，暂无成绩。').waitFor();
    await allocation.getByText('2 / 3', { exact: true }).waitFor();
    await allocation.getByText('已冻结题号 ' + ids(frozen.batchId).map(id => '#' + id).join('、')).waitFor();
    assert.equal(await view.getByRole('region', { name: '端到端准确率' }).count(), 0);
    await button('Agent 复核').click();
    await view.getByText('当前范围暂无可复核的已评分题。').waitFor();
    await button('运行模型').click();
    assert.deepEqual(await executions(frozen.batchId), []);
    await preview(1, 1);
    await button('取消').click();
    assert.equal(model.counts.size, 0);
    const firstRun = await selectStrategy(view, 'B');
    assert.equal(model.counts.size, 0);
    const first = holdNext();
    await button('启动模型答题').click();
    await button('确认启动').click();
    const firstQuestion = await arrive(first);
    await waitForRound(0);
    await progress('最近批次进度', 0, 2);
    const initial = (await sampling()).current;
    const firstBatch = initial.latestBatch.batchId;
    const assigned = ids(firstBatch);
    assert.equal(assigned.length, 2);
    assert.equal(assigned[0], firstQuestion);

    await setSize(1);
    const second = holdNext();
    first.release();
    const secondQuestion = await arrive(second);
    assert.equal(assigned[1], secondQuestion);
    await waitForRound(1);
    await progress('最近批次进度', 1, 2);
    const firstScore = await score(firstRun, firstQuestion);
    assert.equal(JSON.parse(firstScore)[0].ex, 1);
    await host.interrupt();
    second.release();
    const previousRequests = [...model.counts];
    host = start(Number(url.port));
    url = await host.ready;
    await openSampling(false);
    await waitForRound(1);
    await progress('最近批次进度', 1, 2);
    assert.equal(await batchSize().inputValue(), '1');
    const recovered = (await sampling()).current;
    assert.equal(recovered.roundId, initial.roundId);
    assert.equal(recovered.latestBatch.batchId, firstBatch);
    assert.deepEqual(ids(firstBatch), assigned);
    assert.deepEqual([...model.counts], previousRequests);
    const batchSelector = view.getByLabel('评测批次', { exact: true });
    await batchSelector.selectOption('');
    await button('查看最近批次').click();
    await view.getByRole('status').getByText('宿主已中断', { exact: true }).waitFor({ timeout: 60_000 });
    assert.equal(await batchSelector.inputValue(), firstBatch);
    const interruptedScore = join(batchPath(firstRun), 'questions', String(firstQuestion), 'score', 'results.json');
    const executionProgress = view.getByRole('region', { name: '批次进度', exact: true });
    await executionProgress.waitFor();
    await button('继续运行').waitFor();
    await rename(interruptedScore, interruptedScore + '.held');
    try {
      const failed = page.waitForResponse(response => response.status() === 422 &&
        response.url().includes('view=report&batchId=' + firstBatch + '&executionId=' + firstRun));
      await button('刷新评测').click();
      await failed;
      await button('继续运行').waitFor({ state: 'hidden' });
      await button('策略 A · 基础工具').waitFor();
      assert.equal(await executionProgress.count(), 0);
      assert.deepEqual([...model.counts], previousRequests);
    } finally { await rename(interruptedScore + '.held', interruptedScore); }
    await button('刷新评测').click();
    await executionProgress.waitFor();
    await button('继续运行').click();
    const resumed = page.waitForResponse((reply) => reply.url() === new URL(api, url).href &&
      reply.request().method() === 'POST' && reply.request().postDataJSON().action === 'resume');
    await button('确认继续').click();
    const receipt = await resumed;
    assert.equal(receipt.status(), 202, await receipt.text());
    await waitForRound(2).catch(async (error) => {
      const question = join(batchPath(firstRun), 'questions', String(secondQuestion), 'attempts');
      const attempts = await readdir(question).catch(() => []);
      const checkpoints = await Promise.all(attempts.map((attempt) => readFile(join(question, attempt, 'end.json'), 'utf8')
        .then((data) => { const { status, code } = JSON.parse(data); return { attempt, status, code }; }, () => ({ attempt }))));
      throw new Error(JSON.stringify({ sampling: await sampling(), requests: [...model.counts], checkpoints,
        errors: model.errors.map(String) }) + '\n' + await view.innerText(), { cause: error });
    });
    await progress('最近批次进度', 2, 2);
    assert.equal(model.counts.get(firstQuestion), 3);
    assert.deepEqual(await score(firstRun, firstQuestion), firstScore);
    assert.equal(JSON.parse(await score(firstRun, secondQuestion))[0].ex, 1);

    const beforePreview = [...model.counts];
    await preview(1, 1);
    assert.equal((await sampling()).current.latestBatch.batchId, firstBatch);
    assert.deepEqual([...model.counts], beforePreview);
    await button('确认生成批次').click();
    await view.getByText(/尚无策略执行/).waitFor({ timeout: 30_000 });
    assert.deepEqual([...model.counts], beforePreview);
    await waitForRound(2);
    const tailRun = await selectStrategy(view, 'B');
    await button('启动模型答题').click();
    await button('确认启动').click();
    await waitForRound(3).catch(async error => {
      throw new Error(JSON.stringify({ sampling: await sampling(), requests: [...model.counts], errors: model.errors.map(String) }) +
        '\n' + await view.innerText(), { cause: error });
    });
    await progress('最近批次进度', 1, 1);
    await view.getByRole('region', { name: '分配进度', exact: true })
      .getByText('全部题目已分配', { exact: true }).waitFor();
    const finished = (await sampling()).current;
    assert.equal(finished.roundId, initial.roundId);
    assert.equal(finished.remaining, 0);
    const tailBatch = finished.latestBatch.batchId;
    assert.notEqual(tailBatch, firstBatch);
    const tailIds = ids(tailBatch);
    assert.deepEqual([...assigned, ...tailIds].sort((a, b) => a - b), [1, 37, 91]);
    assert.equal(JSON.parse(await score(tailRun, tailIds[0]))[0].ex, 1);
    assert.equal(model.counts.get(tailIds[0]), 3);
    for (const id of [firstBatch, tailBatch]) {
      assert.deepEqual((await executions(id)).map(row => row.conditions.strategy), ['B']);
      assert.deepEqual(await readdir(batchPath(id)), ['batch.json']);
    }
    assert.deepEqual(model.errors, []);
    const finalRequests = [...model.counts];
    assert.equal(await button('预检下一批').isEnabled(), false);
    assert.equal(await view.getByLabel('轮次记录').count(), 0);
    assert.equal((await sampling()).current.roundId, initial.roundId);
    assert.deepEqual([...model.counts], finalRequests);

    await button('查看结果').click();
    await batchSelector.selectOption('');
    const roundProgress = view.getByRole('region', { name: '评测汇总', exact: true });
    const endToEnd = view.getByRole('region', { name: '端到端准确率', exact: true });
    await roundProgress.getByText('已分配 3 / 3 题', { exact: false }).waitFor({ timeout: 35_000 }).catch(async error => {
      throw new Error(String(error) + '\n' + await view.innerText(), { cause: error });
    });
    assert.equal(await batchSelector.inputValue(), '');
    await roundProgress.getByRole('region', { name: '策略 B' }).getByText('完整判分').waitFor();
    await button('查看 B 逐题结果').click();
    await endToEnd.getByText('100.0%', { exact: true }).waitFor({ timeout: 35_000 });
    await button(`#${tailIds[0]}`).click();
    await view.getByRole('heading', { name: `题目 #${tailIds[0]}`, exact: true }).waitFor({ timeout: 35_000 });
    assert.equal(await view.getByRole('region', { name: '批次进度', exact: true }).count(), 0);
    const firstOption = await batchSelector.locator(`option[value="${firstBatch}"]`).textContent();
    const tailOption = await batchSelector.locator(`option[value="${tailBatch}"]`).textContent();
    assert.notEqual(firstOption?.trim(), tailOption?.trim(), 'Same-round batches must have distinct visible labels');
    await batchSelector.selectOption({ label: firstOption.trim() });
    const reportProgress = view.getByRole('region', { name: '批次进度', exact: true });
    const onlyB = view.getByRole('region', { name: '批次策略总览' });
    await onlyB.getByRole('region', { name: '策略 A' }).getByText('未创建执行').waitFor();
    await onlyB.getByRole('region', { name: '策略 B' }).getByText('2 / 2', { exact: true }).waitFor();
    await button('查看 B 逐题结果').click();
    await reportProgress.getByText('2 / 2', { exact: true }).waitFor();
    assert.equal(await roundProgress.count(), 0);
    await endToEnd.getByText('100.0%', { exact: true }).waitFor();
    await button(`#${firstQuestion}`).click();
    await view.getByRole('heading', { name: `题目 #${firstQuestion}`, exact: true }).waitFor();
    assert.equal(await button(`#${tailIds[0]}`).count(), 0);
    assert.deepEqual([...model.counts], finalRequests);

    await batchSelector.selectOption('');
    await button('运行模型').click();
    assert.equal(await button('预检下一批').isEnabled(), false);
    await button('查看结果').click();
    await roundProgress.getByRole('region', { name: '策略 B' }).getByText('完整判分').waitFor();
    assert.equal(await view.getByLabel('评测轮次').count(), 0);
    const earlyScore = join(batchPath(firstRun), 'questions', String(firstQuestion), 'score', 'results.json');
    await rename(earlyScore, earlyScore + '.held');
    try {
      await button('刷新评测').click();
      await view.getByRole('alert').filter({ hasText: /批次缺失/u }).waitFor({ timeout: 35_000 });
      await roundProgress.getByText('部分来源不可用').waitFor();
      const label = await batchSelector.locator('option:checked').innerText();
      assert.match(label, /有不可用来源/);
      assert.doesNotMatch(label, /有完整成绩/);
      await roundProgress.getByRole('region', { name: '策略 B' }).getByText('1 / 3', { exact: true }).waitFor();
    } finally {
      await rename(earlyScore + '.held', earlyScore);
    }
    await button('刷新评测').click();
    await roundProgress.getByText('完整判分').waitFor({ timeout: 35_000 });
    t.diagnostic(JSON.stringify({ image, roundId: initial.roundId, firstBatch, tailBatch, assigned, tailIds }));
  } finally {
    gates.forEach(({ release }) => release());
    await browser.close();
    await host.stop();
  }
});

test('locked DSH drills into unequal A/B coverage and uses only the selected question evidence', { timeout: 150_000 }, async t => {
  const f = await birdFixture(t);
  const { home, start } = await hostFixture(t, { dataset: 'bird-dev' });
  const config = join(home, 'semantic-evaluation.json');
  const ids = [37, 1, 2, 3, 4, 5];
  const [example] = JSON.parse(await readFile(f.dataset, 'utf8'));
  const db = id => [37, 3].includes(id) ? 'db1' : 'db0';
  await writeFile(f.dataset, JSON.stringify(ids.map(id => ({ ...example, question_id: id, question: 'Find values for ' + id,
    db_id: db(id), difficulty: [2, 3, 4].includes(id) ? 'moderate' : 'simple' }))));
  const csv = join(f.dbRoot, 'db0', 'database_description');
  await mkdir(csv);
  await writeFile(join(csv, 'sample.csv'), 'original_column_name,column_name,column_description,data_format,value_description\nvalue,,test,,');
  const runRoot = join(home, 'semantic-eval');
  await installFixture(home, f);
  await writeFile(config, JSON.stringify({ version: 1, runRoot,
    models: [{ id: 'fixture', label: '合成模型', ...f.model }],
  }));
  const gate = Promise.withResolvers(), release = Promise.withResolvers();
  const requests = [];
  const jobs = new EvaluationJobs(config, home, {
    worker: new URL('./support/evaluation-worker.mjs', import.meta.url),
    dshModels: { async prepare(model) { return { model }; }, async answer(input) {
      const id = Number(input.question.split(' ').at(-1));
      const native = !!input.descriptions;
      requests.push([id, native]);
      if (native && id === 4) {
        gate.resolve();
        await release.promise;
        return { status: 'model_error', code: 'TIMEOUT', evidence: {} };
      }
      const wrong = id === 2 || id === (native ? 3 : 1);
      const sql = wrong ? 'SELECT 42 FROM sample' : id === 37 && !native ? 'SELECT 99, value FROM sample' : 'SELECT value FROM sample';
      const answer = fixtureAnswer(input, { sql, database: db(id) + '/' + db(id) + '.sqlite' });
      answer.evidence.tool_calls[0].call_id = 'list';
      answer.evidence.usage.input_tokens = native ? 20 : 10;
      return answer;
    } },
  });
  async function settle(receipt, state = 'completed') {
    for (let i = 0; i < 600 && ['queued', 'running'].includes(jobs.job(receipt.jobId)?.state); i++) await setTimeout(50);
    const job = jobs.job(receipt.jobId);
    assert.equal(job.state, state, JSON.stringify(job));
    return job;
  }
  let batchId, a, b, otherBatch;
  try {
    await jobs.ready;
    const preview = await jobs.preview({ datasetId: 'dev', modelId: 'fixture', questionIds: ids });
    ({ batchId } = await settle(jobs.create(preview.previewId, crypto.randomUUID())));
    const extra = await jobs.preview({ datasetId: 'dev', modelId: 'fixture', questionIds: [37] });
    otherBatch = (await settle(jobs.create(extra.previewId, crypto.randomUUID()))).batchId;
    for (const strategy of ['A', 'B']) {
      const choice = await strategyPreview(jobs, batchId, strategy);
      const ready = await settle(await jobs.addExecution(batchId, crypto.randomUUID(), choice));
      if (strategy === 'A') a = ready.executionId;
      const running = jobs.change('start', ready.executionId, ready.revision, crypto.randomUUID());
      if (strategy === 'B') {
        b = ready.executionId;
        await Promise.race([gate.promise, setTimeout(15_000, undefined, { ref: false }).then(() => assert.fail('Missing B checkpoint'))]);
        jobs.change('pause', b, jobs.executions(batchId).find(row => row.id === b).revision, crypto.randomUUID());
        release.resolve();
      }
      await settle(running, strategy === 'B' ? 'paused' : 'completed');
    }
  } finally { release.resolve(); await jobs.close(); }
  assert.equal(requests.length, 11);
  const model = await proposalModel(t, {});
  const host = start(0, { DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'browser-chat-key' });
  const browser = await launch();
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 1200 } });
  try {
    await page.clock.install();
    const url = await host.ready;
    setExecutionState(runRoot, b, 'running');
    const view = await openEvaluation(page, url);
    const button = name => view.getByRole('button', { name, exact: true });
    const overview = view.getByRole('region', { name: '批次策略总览' });
    const reads = [];
    page.on('request', req => {
      const { pathname, searchParams } = new URL(req.url());
      if (pathname.endsWith('/' + api)) reads.push([req.method(), searchParams.get('view'), searchParams.get('questionId')]);
    });
    // A gives this round a completion date while B is still publishing.
    const round = view.getByRole('region', { name: '评测汇总' });
    await round.getByText('B · 正在运行', { exact: true }).waitFor();
    const pair = round.getByLabel('对照策略', { exact: true });
    assert.deepEqual(await pair.locator('option').allTextContents(), ['B 相对 A', 'C 相对 A', 'C 相对 B']);
    const split = round.getByLabel('分组分析', { exact: true });
    await split.selectOption('maintenance');
    await round.getByText('维护集 4 题 · 留出集 2 题').waitFor();
    await button('留出集').click();
    await round.getByRole('table', { name: '组内成绩' }).waitFor();
    await button('返回分组').click();
    await split.selectOption('');
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000));
    await button('全部 6').press('Enter');
    await button('#37').press('Enter');
    for (const side of ['A', 'B']) {
      const detail = round.getByRole('region', { name: side + ' 详情' });
      await detail.getByText('题目 #37').waitFor();
      assert.equal(await detail.getByText('private evidence', { exact: true }).count(), side === 'B' ? 1 : 0);
    }
    reads.length = 0;
    const again = page.waitForResponse('**/' + api + '?view=round-overview&resultId=' + batchId);
    const detail = page.waitForResponse(response => response.url().includes('questionId=37&executionId=' + b));
    await page.clock.runFor(2001);
    await Promise.all((await Promise.all([again, detail])).map(response => response.finished()));
    const reportReads = () => reads.splice(0).map(([, kind]) => kind)
      .filter(kind => kind !== 'results' && kind !== 'batches').sort();
    assert.deepEqual(reportReads(), ['question', 'round-overview']);
    setExecutionState(runRoot, b, 'paused');
    await page.clock.runFor(2001);
    await round.getByText('B · 已暂停', { exact: true }).waitFor();
    reportReads();
    const settledList = page.waitForResponse('**/' + api + '?view=batches');
    await page.clock.runFor(10_001);
    await (await settledList).finished();
    assert.deepEqual(reportReads(), [], 'The list catching up must not restart either side');
    // Only a different batch is busy. Its list update may refresh the catalog,
    // but must not wake this round unless the catalog actually withdraws A.
    const list = await (await settledList).json();
    list.batches.find(entry => entry.batchId === otherBatch).hasActiveExecution = true;
    await page.route('**/' + api + '?view=batches', route => route.fulfill({ json: list }), { times: 2 });
    const refreshCatalog = async () => {
      const next = page.waitForResponse('**/' + api + '?view=results');
      await page.clock.runFor(5001);
      return (await next).json();
    };
    await refreshCatalog();
    assert.deepEqual(reportReads(), []);
    const executionPlan = join(runRoot, 'batches', a, 'batch.json');
    await rename(executionPlan, executionPlan + '.held');
    try {
      await page.route('**/' + api + '?view=round-overview&resultId=' + batchId,
        route => route.fulfill({ status: 503 }), { times: 1 });
      const withdrawn = await refreshCatalog();
      assert.ok(withdrawn.completed.some(item => item.resultId === a && item.unavailable));
      await round.getByRole('region', { name: 'A 详情' }).waitFor({ state: 'hidden' });
      await round.getByRole('region', { name: 'B 详情' }).getByText('题目 #37').waitFor();
      await view.getByText(/上次数据已过时/).waitFor();
      assert.deepEqual(reportReads(), ['round-overview']);
    } finally { await rename(executionPlan + '.held', executionPlan); }
    await page.clock.resume();
    reads.length = 0;
    await view.getByLabel('评测批次').selectOption(batchId);
    await overview.getByText(/可比 4 \/ 6 题 · 净变化 0.0/).waitFor();
    const region = id => overview.getByRole('region', { name: '策略 ' + id, exact: true });
    await region('A').getByText('6 / 6', { exact: true }).waitFor();
    await region('B').getByText('已暂停', { exact: true }).waitFor();
    await region('B').getByText('4 / 6', { exact: true }).waitFor();
    await overview.getByText(/各自有效题正确率.*66.7%（4 \/ 6）.*50.0%（2 \/ 4）/).waitFor();
    await overview.getByText(/可比题正确率.*50.0%（2 \/ 4）.*50.0%（2 \/ 4）/).waitFor();
    await overview.getByText('净改善 0 题', { exact: true }).waitFor();
    await overview.getByText(/额外 token.*正确题数没有净增/).waitFor();
    assert.ok((await overview.getByLabel('同题结论').boundingBox()).y < (await region('A').boundingBox()).y);
    assert.equal(reads.filter(([, kind]) => kind === 'question').length, 0);
    const evidence = process.env.SEMANTIC_EVAL_EVIDENCE_DIR;
    if (evidence) {
      await mkdir(evidence, { recursive: true });
      await overview.screenshot({ path: join(evidence, 'p1-partial.png'), animations: 'disabled' });
    }
    await page.setViewportSize({ width: 390, height: 850 });
    await page.waitForFunction(() => {
      const pane = document.querySelector('.sw-evaluation').closest('.sw-pane');
      return pane.scrollWidth <= pane.clientWidth && document.documentElement.scrollWidth <= innerWidth;
    });
    if (evidence) {
      await page.setViewportSize({ width: 390, height: 2000 });
      await overview.screenshot({ path: join(evidence, 'p1-narrow.png'), animations: 'disabled' });
    }
    await page.setViewportSize({ width: 1440, height: 1200 });
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000));
    reads.length = 0;
    const groupBy = view.getByLabel('分组分析', { exact: true });
    const groups = view.getByRole('region', { name: '分组对照' });
    await groupBy.selectOption('target');
    await groups.getByRole('button', { name: 'db1 · 仅 A 对 1' }).waitFor();
    await groups.getByRole('button', { name: 'db0 · 仅 B 对 1' }).waitFor();
    const groupEvidence = process.env.SEMANTIC_GROUP_EVIDENCE_DIR;
    if (groupEvidence) {
      await mkdir(groupEvidence, { recursive: true });
      await page.setViewportSize({ width: 1440, height: 1900 });
      await overview.screenshot({ path: join(groupEvidence, 'batch-target.png'), animations: 'disabled' });
      await page.setViewportSize({ width: 1440, height: 1200 });
    }
    await groupBy.selectOption('difficulty');
    await button('moderate · 仅 A 对 1').click();
    await view.getByText('可比 2 / 3 题 · 净变化 -50.0 个百分点', { exact: true }).waitFor();
    await button('#3').waitFor();
    assert.equal(await button('#2').count(), 0);
    assert.deepEqual(reads, []);
    await button('#3').click();
    await view.getByRole('region', { name: 'B 详情' }).getByText('SELECT 42 FROM sample').waitFor();
    assert.deepEqual(reads.splice(0), [['GET', 'question', '3'], ['GET', 'question', '3']]);
    await button('返回分组').click();
    assert.equal(await groupBy.inputValue(), 'difficulty');
    await groupBy.selectOption('right');
    await button('SQL 结果不一致 · 仅 A 对 1').click();
    await button('#3').waitFor();
    await button('返回分组').click();
    await groupBy.selectOption('');
    await button('不可比 2').click();
    const table = view.getByRole('table', { name: '逐题比较' });
    assert.equal(await table.getByRole('rowheader').count(), 2);
    await button('B 待答题 1').click();
    assert.equal(await table.getByRole('rowheader').count(), 1);
    await button('#5').waitFor();
    const pending = await table.getByRole('cell').nth(1).innerText();
    assert.match(pending, /待答题/u);
    assert.doesNotMatch(pending, /版本未知/u);
    await view.getByLabel('判定方法').selectOption('bird');
    assert.equal(await button('B 待答题 1').getAttribute('aria-pressed'), 'true');
    assert.equal(await table.getByRole('rowheader').count(), 1);
    await view.getByLabel('判定方法').selectOption('current');
    await button('B 模型故障 · TIMEOUT 1').click();
    await button('#4').waitFor();
    await button('双方都错 1').click();
    await button('#2').waitFor();
    await view.getByLabel('判定方法').selectOption('bird');
    await view.getByText(/净变化 \+25.0 个百分点/).waitFor();
    await button('仅 B 对 2').click();
    assert.deepEqual(reads, [], 'Changing categories and scoring basis uses the same projected rows');
    await button('#37').click();
    await table.getByText('SELECT 99, value FROM sample').waitFor();
    await view.getByRole('region', { name: 'B 详情' }).getByText(/含重试合计/).waitFor();
    assert.deepEqual(reads, [['GET', 'question', '37'], ['GET', 'question', '37']]);
    const answerRow = table.getByRole('row').filter({ has: page.getByRole('button', { name: '#37', exact: true }) });
    const checkPair = async (basis, judgmentA, judgmentB, outcome) => {
      const cells = answerRow.getByRole('cell');
      assert.match(await cells.nth(0).innerText(), new RegExp(basis + ' ' + judgmentA));
      assert.match(await cells.nth(1).innerText(), new RegExp(basis + ' ' + judgmentB));
      assert.equal(await cells.last().innerText(), outcome);
      for (const [side, judgment] of [['A', judgmentA], ['B', judgmentB]]) {
        await view.getByRole('region', { name: side + ' 详情' }).getByText(basis + ' ' + judgment, { exact: true }).waitFor();
      }
    };
    await checkPair('EX0', '错误', '正确', '仅 B 对');
    assert.equal(await answerRow.getByText('EX1 正确', { exact: true }).count(), 2);
    if (evidence) {
      await page.setViewportSize({ width: 1440, height: 2400 });
      await view.getByRole('region', { name: '差异明细' }).screenshot({ path: join(evidence, 'p1-bird-basis.png'), animations: 'disabled' });
    }
    await button('返回批次总览').click();
    await button('全部 6').click();
    assert.equal(await button('#37').getAttribute('aria-expanded'), 'true');
    await view.getByLabel('判定方法').selectOption('current');
    await checkPair('EX1', '正确', '正确', '双方都对');
    await view.getByText(/同题用量变化.*输入 token \+10.*输出 token —/).waitFor();
    await view.getByLabel('判定方法').selectOption('bird');
    await button('仅 B 对 2').click();
    assert.equal(await button('#37').getAttribute('aria-expanded'), 'true');
    await table.getByText('SELECT 99, value FROM sample').waitFor();
    await button('返回批次总览').click();
    assert.equal(await view.getByLabel('判定方法').inputValue(), 'bird');
    await button('仅 B 对 2').click();
    await table.getByText('SELECT 99, value FROM sample').waitFor();
    await button('双方都错 1').click();
    await button('全部 6').click();
    assert.equal(await button('#37').getAttribute('aria-expanded'), 'false');
    await button('B 逐题结果').click();
    await button('Agent 复核').click();
    const selection = view.getByRole('group', { name: '复核策略' });
    await selection.getByLabel('策略 B').waitFor();
    assert.equal(await selection.getByLabel('策略 B').isChecked(), true);
    assert.equal(await selection.getByLabel('策略 A').isChecked(), false);
    await selection.getByLabel('策略 A').check();
    await view.getByText('2 个执行 · 10 份答卷', { exact: true }).waitFor();
    const ids = view.getByLabel('复核题号', { exact: true });
    await ids.fill('37, 5');
    await view.getByText('2 个执行 · 3 份答卷', { exact: true }).waitFor();
    await ids.fill('99');
    await view.getByRole('alert').filter({ hasText: '#99' }).waitFor();
    assert.ok(await button('预览复核').isDisabled());
    assert.ok(reads.every(([method]) => method === 'GET'));
    t.diagnostic('6/6 and 4/6 graded, 4 comparable. Switching basis changed net from 0 to +25 pp. Two detail reads for #37.');
  } catch (error) {
    throw new Error(String(error) + '\n' + await page.getByRole('region', { name: 'BIRD Dev 评测' }).innerText(), { cause: error });
  } finally { await browser.close(); await host.stop(); }
});

test('locked DSH reviews one question and a whole round with a separate model, restoring verdicts and traces', { timeout: 210_000 }, async (t) => {
  const fixture = await birdFixture(t);
  const { home, start } = await hostFixture(t, { dataset: 'bird-dev' });
  const config = join(home, 'semantic-evaluation.json');
  const runRoot = join(home, 'semantic-eval');
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  await installFixture(home, fixture);
  await writeFile(config, JSON.stringify({ version: 1, runRoot, legacyBatches: [],
    models: [{ id: pair.modelId, label: '合成模型', ...fixture.model }],
  }));
  const jobs = new EvaluationJobs(config, home, {
    worker: new URL('./support/evaluation-worker.mjs', import.meta.url),
    dshModels: { async prepare(model) { return { model }; },
      async answer(input) { return fixtureAnswer(input, { sql: 'SELECT 99, value FROM sample' }); } },
  });
  const batches = [];
  try {
    await jobs.ready;
    jobs.setBatchSize(pair, 1);
    for (const id of fixture.ids) {
      const { previewId } = await jobs.samplePreview(pair);
      const receipt = await jobs.sampleConfirm(previewId, crypto.randomUUID());
      for (let attempt = 0; attempt < 200 && ['queued', 'running'].includes(jobs.job(receipt.jobId)?.state); attempt++) {
        await setTimeout(100);
      }
      assert.equal(jobs.job(receipt.jobId)?.state, 'completed');
      const created = await jobs.addExecution(receipt.batchId, crypto.randomUUID(), await strategyPreview(jobs, receipt.batchId));
      const waitForJob = async job => {
        for (let i = 0; i < 200 && ['queued', 'running'].includes(jobs.job(job.jobId)?.state); i++) await setTimeout(100);
        assert.equal(jobs.job(job.jobId)?.state, 'completed', 'Process synthetic sample ' + id);
        return jobs.job(job.jobId);
      };
      const ready = await waitForJob(created);
      await waitForJob(jobs.change('start', ready.executionId, ready.revision, crypto.randomUUID()));
      batches.push(receipt.batchId);
    }
  } finally { await jobs.close(); }

  // A broken live catalog must not block independent, already scored results or question details.
  const catalog = new KnowledgeStore(join(home, 'knowledge'));
  const change = catalog.submitKnowledgeProposal({ kind: 'field', operation: 'create',
    document: { id: '01K00000000000000000000001', name: 'value', semantic_type: 'identifier' },
    dshSessionId: 'fixture', proposer: 'assistant', rationale: '核对值' });
  await writeFile(join(catalog.catalogRoot, 'changes', change.id + '.yaml'), JSON.stringify({ ...change,
    evidence: [{ source: 'query_log', locator: 'query', query_ref: 'q_' + 'a'.repeat(24) }] }));
  const reviewer = await controlledEvaluationModel([], { review: true, failFirstReview: true });
  t.after(() => reviewer.stop());
  await configureEvaluationModel(home, reviewer);
  const model = await proposalModel(t, {});
  const host = start(0, { DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'browser-chat-key' });
  const browser = await launch();
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  try {
    await page.clock.install();
    const view = await openEvaluation(page, await host.ready);
    const changes = await page.request.get(new URL('/api/semantic-workbench.changes', await host.ready).href);
    assert.equal(changes.status(), 500);
    assert.match(await changes.text(), /query_ref/u);
    const chooseBatch = view.getByLabel('评测批次', { exact: true });
    const button = (name) => view.getByRole('button', { name, exact: true });
    const region = (name) => view.getByRole('region', { name, exact: true });
    const reportProgress = region('批次进度');
    const roundProgress = region('评测汇总');
    const endToEnd = region('端到端准确率');
    const [first, tail] = batches;
    await roundProgress.getByText('全部批次 · 2 题 · 2 批').waitFor({ timeout: 35_000 });
    const firstQuestion = readPlan(join(runRoot, 'batches', first)).questions[0].question_id;
    const tailQuestion = readPlan(join(runRoot, 'batches', tail)).questions[0].question_id;
    await roundProgress.getByText('已分配 2 / 2 题', { exact: false }).waitFor({ timeout: 35_000 });
    assert.equal(await chooseBatch.inputValue(), '');
    assert.equal(await reportProgress.count(), 0);
    await button('查看 A 逐题结果').click();
    await endToEnd.getByText('100.0%', { exact: true }).waitFor();
    await button(`#${tailQuestion}`).click();
    await view.getByRole('heading', { name: `题目 #${tailQuestion}`, exact: true }).waitFor();
    const judgment = id => view.getByRole('row').filter({ has: page.getByRole('button', { name: '#' + id, exact: true }) })
      .getByRole('cell').nth(2);
    assert.equal(await judgment(tailQuestion).innerText(), 'EX1 正确\nEX0 错误');
    await chooseBatch.selectOption(first);
    await region('策略 B').getByText('未创建执行').waitFor();
    await button('查看 A 逐题结果').click();
    await reportProgress.getByText('1 / 1', { exact: true }).waitFor();
    assert.equal(await roundProgress.count(), 0);
    await button(`#${firstQuestion}`).waitFor();
    assert.equal(await button(`#${tailQuestion}`).count(), 0);

    const method = view.getByLabel('判定方法', { exact: true });
    await method.selectOption('bird');
    await endToEnd.getByText('0.0%', { exact: true }).waitFor();
    assert.equal(await judgment(firstQuestion).innerText(), 'EX0 错误\nEX1 正确');
    await button('#' + firstQuestion).click();
    await button('Agent 复核').click();
    assert.equal(await view.getByLabel('复核题号', { exact: true }).inputValue(), String(firstQuestion));
    const reviewModel = view.getByLabel('复核模型', { exact: true });
    const chooseReviewer = async () => {
      const option = reviewModel.locator('option').filter({ hasText: 'synthetic' });
      await option.waitFor({ state: 'attached' });
      await reviewModel.selectOption(await option.getAttribute('value'));
    };
    assert.ok(await button('预览复核').isDisabled());
    await chooseReviewer();
    await button('预览复核').click();
    await view.getByText(/将调用.*synthetic.*可能产生费用/).waitFor();
    assert.equal(reviewer.counts.size, 0);
    const commands = [];
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/' + api)) commands.push(request.postDataJSON());
    });
    await button('确认启动复核').click();
    const history = region('复核记录');
    await history.getByRole('button', { name: /重试未完成的 1 题/ }).click({ timeout: 35_000 });
    await history.getByText(/已完成.*1 \/ 1/).first().waitFor({ timeout: 35_000 });
    assert.equal(commands[1].action, 'resume-review');
    assert.equal(commands[1].groupId, commands[0].requestId);
    assert.ok(commands[1].jobId);
    assert.equal(commands[0].onlyMissing, true);
    assert.equal(commands[0].targets[0].batchId, first);
    assert.deepEqual(commands[0].targets[0].questionIds, [firstQuestion]);
    assert.notEqual(commands[0].modelId, 'fixture');
    await chooseBatch.selectOption('');
    await view.getByText('1 个执行 · 1 份答卷', { exact: true }).waitFor();
    await view.getByRole('checkbox', { name: /同时重新复核已有结论的 1 份/ }).check();
    await view.getByText('2 个执行 · 2 份答卷', { exact: true }).waitFor();
    await chooseReviewer();
    await button('预览复核').click();
    const gate = reviewer.hold();
    try {
      await button('确认启动复核').click();
      await Promise.race([gate.arrived, setTimeout(15_000, undefined, { ref: false }).then(() => assert.fail('Missing review request'))]);
      const paused = page.waitForResponse(response => response.url().endsWith('/' + api) &&
        response.request().method() === 'POST' && response.request().postDataJSON().action === 'pause-review');
      await history.getByText(/正在处理 #/).waitFor();
      assert.equal(await view.getByRole('checkbox', { name: /同时重新复核/ }).isChecked(), false);
      await button('暂停复核').click();
      assert.equal((await paused).status(), 202);
    } finally { gate.release(); }
    await button('继续复核').click({ timeout: 35_000 });
    await history.getByText(/已完成.*2 \/ 2/).waitFor({ timeout: 35_000 });
    assert.deepEqual(reviewer.errors, []);
    assert.equal(reviewer.counts.get(0), 4);
    await button('查看结果').click();
    await button('查看 A 逐题结果').click();
    const profile = method.locator('option').filter({ hasText: /Agent 复核.*synthetic/ });
    await profile.waitFor({ state: 'attached' });
    await method.selectOption(await profile.getAttribute('value'));
    await endToEnd.getByText('100.0%', { exact: true }).waitFor();
    const difficulty = region('统计范围').getByLabel('难度');
    await difficulty.selectOption('simple');
    await button('参考错误提交正确 1').waitFor();
    assert.equal(await judgment(37).innerText(), 'Agent 复核 参考错误提交正确\nEX0 错误 · EX1 正确');
    await difficulty.selectOption('');
    await button('参考错误提交正确 2').click();
    await button('#' + firstQuestion).click();
    const attempts = view.getByLabel('复核历史', { exact: true });
    await view.locator('.sw-eval-access p').filter({ hasText: '已核对样本数据' }).waitFor();
    assert.equal(await attempts.locator('option').count(), 2);
    const older = await attempts.locator('option').nth(1).getAttribute('value');
    const previous = page.waitForResponse(response =>
      response.url().includes('view=review&jobId=' + older + '&questionId=' + firstQuestion) && response.ok());
    await attempts.selectOption({ index: 1 });
    await previous;
    assert.match(await attempts.locator('option').first().innerText(), /当前计分/u);
    await view.getByText(/仅供查阅/).first().waitFor();
    const replay = page.getByRole('dialog', { name: 'DSH 复核会话' });
    for (let i = 0; i < 2; i++) {
      await button('打开复核会话').click();
      await replay.getByText(/已核对样本数据/).first().waitFor();
      assert.equal(await replay.locator('[data-composer-input]:visible').count(), 0);
      await replay.getByRole('tab', { name: '轨迹', exact: true }).click();
      const trajectory = replay.getByRole('tabpanel', { name: '轨迹' });
      await trajectory.getByRole('row', { name: /query_sqlite/ }).first().click();
      await trajectory.getByRole('tab', { name: 'Result', exact: true }).click();
      await trajectory.getByRole('tabpanel', { name: 'Result' }).getByText(/returned_rows/).first().waitFor();
      await replay.getByRole('button', { name: '关闭复核会话' }).click();
    }
    assert.equal(await attempts.inputValue(), older);
    const file = join(runRoot, 'batches', commands[0].targets[0].executionId, 'questions',
      String(firstQuestion), 'review-' + older + '.json');
    await rename(file, file + '.held');
    try {
      await button('打开复核会话').click();
      await view.locator('.sw-eval-access [role="alert"]').waitFor();
      assert.equal(await replay.count(), 0);
      assert.equal(await view.getByText(/已核对样本数据/).count(), 0);
      assert.equal(await button('打开复核会话').count(), 0);
    } finally { await rename(file + '.held', file); }
    const held = Promise.withResolvers();
    const started = Promise.withResolvers();
    await page.route('**/' + api + '?view=review&jobId=' + older + '&*', async route => {
      started.resolve();
      await held.promise;
      await route.continue();
    }, { times: 1 });
    try {
      await button('刷新评测').click();
      await started.promise;
      assert.equal(await view.getByText(/已核对样本数据/).count(), 0);
      assert.equal(await button('打开复核会话').count(), 0);
    } finally { held.resolve(); }
    await button('打开复核会话').waitFor();
    await page.setViewportSize({ width: 390, height: 850 });
    await page.waitForFunction(() => {
      const pane = document.querySelector('.sw-evaluation').closest('.sw-pane');
      return pane.scrollWidth <= pane.clientWidth && document.documentElement.scrollWidth <= innerWidth;
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    assert.equal(reviewer.counts.get(0), 4);
    await button('#' + firstQuestion).click();
    await method.selectOption('current');

    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000));
    const requests = [];
    const readView = (request) => {
      const url = new URL(request.url());
      if (request.method() === 'GET' && url.pathname.endsWith('/' + api)) return url.searchParams.get('view');
    };
    page.on('request', (request) => {
      const kind = readView(request);
      if (kind) requests.push(kind);
    });
    await button(`#${tailQuestion}`).press('Enter');
    await view.getByRole('heading', { name: `题目 #${tailQuestion}`, exact: true }).waitFor();
    await view.locator('.sw-eval-access small').filter({ hasText: /synthetic.*参考错误提交正确/ }).waitFor();
    assert.deepEqual(requests.splice(0), ['question'], 'Expanding a question in the round report');

    async function idle(label) {
      const list = page.waitForResponse('**/' + api + '?view=batches');
      await page.clock.runFor(10_001);
      await (await list).finished();
      assert.deepEqual(requests.splice(0), ['batches'], label);
    }
    async function checkSettings(views) {
      await button('评测设置').press('Enter');
      await view.getByRole('region', { name: '评测设置' }).waitFor();
      requests.length = 0;
      await page.clock.runFor(20_000);
      assert.deepEqual(requests, [], 'Hidden round poll');
      const reads = views.map((kind) => page.waitForResponse((response) => response.ok() && readView(response.request()) === kind));
      await button('返回评测').press('Enter');
      await Promise.all(reads);
      assert.deepEqual(requests.splice(0).sort(), [...views].sort(), 'Immediate round refresh');
    }
    await idle('Completed round and expanded question');
    await checkSettings(['batches', 'results', 'round-overview', 'question']);
    let sampling = 0;
    await page.route('**/' + api + '?view=sampling&*', route => ++sampling === 1
      ? route.fulfill({ status: 422, json: { code: 'model_unavailable', message: '模型暂不可用' } })
      : route.fulfill({ json: { batchSize: 2 } }));
    await button('运行模型').press('Enter');
    await view.getByLabel('数据集', { exact: true }).selectOption('dev');
    await view.getByLabel('模型', { exact: true }).selectOption('fixture');
    await view.getByText('模型暂不可用', { exact: true }).waitFor();
    await page.clock.runFor(2500);
    await view.getByText('当前输入尚未分配题目。', { exact: true }).waitFor();
    assert.equal(await button('预检下一批').isEnabled(), true);
    assert.equal(sampling, 2);
    t.diagnostic('After review, the two-question round retained the single-question history and original EX.');
  } catch (error) {
    throw new Error(String(error) + '\n' + reviewer.errors.map(String).join('\n') +
      '\n' + await page.getByRole('region', { name: 'BIRD Dev 评测' }).allInnerTexts(), { cause: error });
  } finally {
    await browser.close();
    await host.stop();
  }
});

test('locked DSH shows setup guidance for missing and empty evaluation registries', { timeout: 210_000 }, async (t) => {
  const { home, start } = await hostFixture(t, { dataset: 'bird-dev' });
  const config = join(home, 'semantic-evaluation.json');
  const model = await proposalModel(t, {});
  const environment = { DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'semantic-browser-test-key' };
  const browser = await launch();
  try {
    const absent = start(0, environment);
    const page = await browser.newPage({ locale: 'en-US' });
    const url = await absent.ready;
    await (await openEvaluation(page, url)).getByText('尚未配置评测', { exact: true }).waitFor();
    await absent.stop();
    await writeFile(config, '{"version":1,"legacyBatches":[]}');
    const empty = start(Number(url.port), environment);
    const view = await openEvaluation(page, await empty.ready, false);
    await view.getByText('暂无评测批次', { exact: true }).waitFor();
    await view.getByRole('button', { name: '运行模型', exact: true }).click();
    await view.getByText('请在「评测设置」中核对受管数据并选择模型。', { exact: true }).waitFor();
  } finally { await browser.close(); }
});

test('locked DSH groups by environment maintenance membership and withdraws stale drill-downs on refresh', { timeout: 150_000 }, async t => {
  const f = await birdFixture(t);
  const { home, start } = await hostFixture(t, { dataset: 'bird-dev' });
  await installFixture(home, f);
  const config = join(home, 'semantic-evaluation.json');
  const runRoot = join(home, 'semantic-eval');
  const catalogRoot = join(home, 'knowledge');
  new KnowledgeStore(catalogRoot);
  seedDocument(catalogRoot, 'field', { id: '01K00000000000000000000001', name: 'value', semantic_type: 'identifier' });
  await writeFile(config, JSON.stringify({ version: 1, runRoot, models: [{ id: 'fixture', label: '合成模型', ...f.model }] }));
  const jobs = new EvaluationJobs(config, home, { catalogRoot,
    worker: new URL('./support/evaluation-worker.mjs', import.meta.url),
    dshModels: { async prepare(model) { return { model }; } },
  });
  let file, selectedBatch, selectedC, held, member;
  try {
    await jobs.ready;
    const preview = await jobs.samplePreview({ datasetId: 'dev', modelId: 'fixture' });
    const { batchId, jobId } = await jobs.sampleConfirm(preview.previewId, crypto.randomUUID());
    assert.equal((await settled(jobs, jobId)).state, 'completed');
    const a = await prepareStrategy(jobs, batchId);
    const c = await prepareStrategy(jobs, batchId, await strategyPreview(jobs, batchId, 'C'));
    file = f.dataset;
    selectedBatch = batchId;
    selectedC = c.id;
    [{ maintenance: [member], holdout: [held] }] = maintenanceAssignment(home).databases;
    for (const { id } of [a, c]) {
      const run = jobs.batchPath(id);
      const plan = readPlan(run);
      const ex = Number(id === c.id);
      for (const question of plan.questions) await seedReportAnswer(run, plan, question, {
        sql: ex ? 'SELECT value FROM sample' : 'SELECT 42 FROM sample', ex, birdEx: ex,
      });
    }
    completeSampledExecutions(runRoot);
  } finally { await jobs.close(); }
  const model = await proposalModel(t, {});
  const host = start(0, { DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'browser-chat-key' });
  const browser = await launch();
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 1000 } });
    const view = await openEvaluation(page, await host.ready);
    const button = name => view.getByRole('button', { name, exact: true });
    const group = view.getByLabel('分组分析', { exact: true });
    await view.getByLabel('对照策略', { exact: true }).selectOption({ label: 'C 相对 A' });
    await group.selectOption({ label: '维护集归属' });
    await view.getByText('维护集 1 题 · 留出集 1 题').waitFor();
    assert.doesNotMatch(await view.innerText(), /曾开放|未开放|混合范围|C 冻结范围/u);
    await button('留出集 · 仅 C 对 1').click();
    await view.getByText('组内可比 1 / 1', { exact: true }).waitFor();
    await view.getByText(/判分 2 \/ 2 · 组内 EX1 100.0%（1 \/ 1）/u).waitFor();
    await view.getByRole('table', { name: '组内成绩' }).waitFor();
    assert.equal(await button('#' + member).count(), 0);
    await button('#' + held).click();
    const detail = view.getByRole('region', { name: 'C 详情' }).getByText('题目 #' + held, { exact: true });
    await detail.waitFor();
    await button('本批对照 · 匹配 1 题').click();
    await view.getByRole('region', { name: '批次下钻' }).waitFor();
    assert.equal(await group.inputValue(), 'maintenance');
    await button('返回汇总结果').click();
    await detail.waitFor();
    await page.setViewportSize({ width: 390, height: 850 });
    await page.waitForFunction(() => {
      const pane = document.querySelector('.sw-evaluation').closest('.sw-pane');
      return pane.scrollWidth <= pane.clientWidth && document.documentElement.scrollWidth <= innerWidth;
    });
    await rename(file, file + '.held');
    try {
      // A review on C discovers that membership evidence vanished for both strategies.
      const db = new DatabaseSync(join(runRoot, 'control.sqlite'));
      try {
        db.prepare("INSERT INTO jobs(id,batch_id,action,state,input) VALUES (?,?,'review','completed','{}')")
          .run(crypto.randomUUID(), selectedC);
      } finally { db.close(); }
      await view.getByText(/该组已无匹配题目/u).waitFor({ timeout: 30_000 });
      assert.equal(await detail.count(), 0);
      await button('返回分组').click();
      await view.getByText(/归属不可用 2 题/u).waitFor();
      await view.getByText('可比 2 / 2 题 · 净变化 +100.0 个百分点').waitFor();
    } finally { await rename(file + '.held', file); }
    await button('刷新评测').click();
    await button('维护集').click();
    assert.equal(await button('#' + member).getAttribute('aria-expanded'), 'false');
    await button('A 逐题结果').click();
    const scope = view.getByRole('region', { name: '统计范围' });
    const membership = scope.getByLabel('维护集归属', { exact: true });
    assert.equal(await membership.inputValue(), 'maintenance');
    await scope.getByLabel('目标库').selectOption('db0');
    await view.getByText('EX1 错误（SQL 结果不一致）', { exact: true }).waitFor();
    await scope.getByLabel('难度').selectOption(held === 37 ? 'simple' : 'moderate');
    await scope.getByText('当前范围 0 题 · EX1 已判定 0 题 · 无样本').waitFor();
    await view.getByRole('region', { name: '端到端准确率' }).getByText('—', { exact: true }).waitFor();
    await membership.selectOption({ label: '留出集' });
    await view.getByText('当前范围 1 题 · EX1 已判定 1 题').waitFor();
    for (const name of ['选库准确率', '选对库后的 SQL 准确率', '端到端准确率']) {
      await view.getByRole('region', { name, exact: true }).getByText(/ \/ 1 ·/u).waitFor();
    }
    await view.getByRole('region', { name: '策略进度' }).getByText('2 / 2', { exact: true }).waitFor();
    await button('#' + held).waitFor();
    assert.equal(await button('#' + member).count(), 0);
    await button('#' + held).click();
    await rename(file, file + '.held');
    try {
      await button('刷新评测').click();
      await view.getByText('没有符合筛选条件的题目。').waitFor();
    } finally { await rename(file + '.held', file); }
    await button('刷新评测').click();
    assert.equal(await button('#' + held).getAttribute('aria-expanded'), 'false');
    await button('C 逐题结果').click();
    await button('#' + held).click();
    await view.getByText('题目 #' + held, { exact: true }).waitFor();
    const score = join(runRoot, 'batches', selectedC, 'questions', String(held), 'score', 'results.json');
    await rename(score, score + '.held');
    try {
      await button('刷新评测').click();
      await view.getByText('所选策略没有可读报告，请刷新或返回评测总览。').waitFor();
    } finally { await rename(score + '.held', score); }
    await button('刷新评测').click();
    assert.equal(await button('#' + held).getAttribute('aria-expanded'), 'false');
    await button('运行模型').click();
    await view.getByLabel('评测批次', { exact: true }).selectOption(selectedBatch);
    await view.getByLabel('评测执行', { exact: true }).selectOption({ index: 0 });
    await view.getByRole('table', { name: '逐题结果' }).waitFor();
    assert.equal(await view.getByLabel('维护集归属', { exact: true }).count(), 0);
    assert.doesNotMatch(await view.innerText(), /归属不可用/u);
  } finally {
    await browser.close();
    await host.stop();
  }
});

test('locked DSH compares an eight-question round by matched scope and returns to the selected batch evidence', { timeout: 180_000 }, async t => {
  const f = await birdFixture(t);
  const { home, start } = await hostFixture(t, { dataset: 'bird-dev' });
  const config = join(home, 'semantic-evaluation.json');
  const runRoot = join(home, 'semantic-eval');
  const [sample] = JSON.parse(await readFile(f.dataset, 'utf8'));
  await writeFile(f.dataset, JSON.stringify(Array.from({ length: 8 }, (_, i) =>
    ({ ...sample, question_id: i, question: 'Find values for ' + i, difficulty: '题组 ' + i }))));
  await installFixture(home, f);
  const csv = join(f.dbRoot, 'db0', 'database_description');
  await mkdir(csv);
  const pair = { datasetId: 'dev', modelId: 'fixture' };
  await writeFile(config, JSON.stringify({ version: 1, runRoot,
    models: [{ id: 'fixture', label: '合成模型', ...f.model }, { ...f.model, id: 'other', label: '另一模型' }],
  }));
  const order = [], batches = [];
  const jobs = new EvaluationJobs(config, home, {
    worker: new URL('./support/evaluation-worker.mjs', import.meta.url),
    dshModels: { async prepare(model) { return { model }; } },
  });
  async function done(receipt) {
    for (let i = 0; i < 300 && ['queued', 'running'].includes(jobs.job(receipt.jobId)?.state); i++) await setTimeout(50);
    const job = jobs.job(receipt.jobId);
    assert.equal(job.state, 'completed', JSON.stringify(job));
    return job;
  }
  async function allocate(size) {
    jobs.setBatchSize(pair, size);
    const preview = await jobs.samplePreview(pair);
    const { batchId } = await done(await jobs.sampleConfirm(preview.previewId, crypto.randomUUID()));
    return batchId;
  }
  let id, next, fixed, subset;
  try {
    await jobs.ready;
    pair.modelId = 'other';
    next = 'all/' + jobs.roundId(await allocate(2));
    pair.modelId = 'fixture';
    for (const size of [3, 4, 4]) {
      const batchId = await allocate(size);
      const original = jobs.batchPath(batchId);
      const plan = readPlan(original);
      order.push(...plan.questions.map(q => q.question_id));
      const batch = { batchId };
      batches.push(batch);
      await writeFile(join(csv, 'sample.csv'), 'original_column_name,column_name,column_description,data_format,value_description\nvalue,,sample value,' + batches.length + ',');
      await publishFixture(f.dbRoot);
      for (const strategy of batches.length === 2 ? ['A'] : ['B', 'A']) {
        const choice = await strategyPreview(jobs, batchId, strategy);
        const ready = await done(await jobs.addExecution(batchId, crypto.randomUUID(), choice));
        batch[strategy] = ready.executionId;
        const run = jobs.batchPath(ready.executionId);
        const execution = readPlan(run);
        // A wins four unpaired questions. Its first answer needs column projection.
        for (const question of execution.questions) {
          const position = order.indexOf(question.question_id);
          const projected = strategy === 'A' && position === 0;
          const correct = strategy === 'B' ? position < 2 : projected || (position >= 3 && position < 7);
          const sql = correct ? 'SELECT value FROM sample' : 'SELECT 42 FROM sample';
          await seedReportAnswer(run, execution, question, {
            sql: projected ? 'SELECT 99, value FROM sample' : sql,
            ex: Number(correct), birdEx: Number(correct && !projected),
            usage: strategy === 'B' ? { input_tokens: 20 } : { input_tokens: 10, output_tokens: 3 },
          });
        }
      }
    }
    completeSampledExecutions(runRoot);
    id = jobs.roundId(batches[0].batchId);
    const freeze = async questionIds => {
      const preview = await jobs.preview({ ...pair, questionIds });
      return (await done(jobs.create(preview.previewId, crypto.randomUUID()))).batchId;
    };
    fixed = await freeze(order);
    subset = await freeze(order.slice(0, 3));
    assert.deepEqual(jobs.round(id).graded, { A: 8, B: 4, C: 0 });
  } finally { await jobs.close(); }

  const model = await proposalModel(t, {});
  const host = start(0, { DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'browser-chat-key' });
  const browser = await launch();
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 1100 } });
  const evidence = process.env.SEMANTIC_ROUND_EVIDENCE_DIR;
  try {
    await page.clock.install();
    const view = await openEvaluation(page, await host.ready);
    const round = view.getByRole('region', { name: '评测汇总', exact: true });
    const select = view.getByLabel('评测批次', { exact: true });
    const button = name => view.getByRole('button', { name, exact: true });
    const batch = n => round.getByRole('region', { name: '批次 ' + batches[n].batchId.slice(6, 14) });
    const basis = view.getByLabel('判定方法');
    const requests = [];
    page.on('request', request => {
      const { pathname, searchParams } = new URL(request.url());
      if (pathname.endsWith('/' + api)) requests.push([request.method(), searchParams.get('view'), searchParams.get('executionId')]);
    });
    await round.getByText('可比 4 / 8 题 · 净变化 +25.0 个百分点', { exact: true }).waitFor();
    await round.getByText(/各自有效题正确率.*62.5%（5 \/ 8）.*50.0%（2 \/ 4）/).waitFor();
    await round.getByText(/可比题正确率.*25.0%（1 \/ 4）.*50.0%（2 \/ 4）/).waitFor();
    await round.getByText(/改善 1 题 · 退化 0 题 · 净改善 \+1 题/).waitFor();
    await round.getByText(/额外 token.*输入或输出记录不全/).waitFor();
    const strategyA = round.getByRole('region', { name: '策略 A', exact: true });
    assert.ok((await round.getByLabel('同题结论').boundingBox()).y < (await strategyA.boundingBox()).y);
    const averages = strategyA.getByText('每题平均与累计用量');
    await averages.click();
    await strategyA.getByRole('table', { name: '含重试的策略用量' }).getByText('每题平均').waitFor();
    await averages.click();
    assert.doesNotMatch(await round.innerText(), /说明版本|知识版本/);
    assert.equal(await view.getByLabel('评测轮次').count(), 0);
    assert.equal(await select.inputValue(), '');
    assert.match(await select.locator('option:checked').innerText(), /全部批次.*8 题/);
    assert.equal(await select.locator('option').filter({ hasText: /全部批次.*另一模型/ }).count(), 1);
    assert.equal(await select.locator('option').filter({ hasText: '有完整成绩' }).count(), 1);
    await select.selectOption(next);
    await round.getByText('已分配 2 / 8 题', { exact: false }).waitFor();
    await openEvaluation(page, await host.ready, false);
    await round.getByText('已分配 8 / 8 题', { exact: false }).waitFor();
    assert.equal(await select.inputValue(), '');
    assert.equal(await select.locator('option[value="' + subset + '"]').count(), 1);
    await batch(1).getByText('B · 未创建执行').waitFor();
    await batch(2).getByText('第 3 批 · 1 题').waitFor();
    await button('Agent 复核').click();
    await view.getByText('5 个执行 · 12 份答卷', { exact: true }).waitFor();
    await select.selectOption(batches[0].batchId);
    await view.getByText('2 个执行 · 6 份答卷', { exact: true }).waitFor();
    await select.selectOption('');
    await view.getByText('5 个执行 · 12 份答卷', { exact: true }).waitFor();
    await button('查看结果').click();
    await round.getByText(/净变化 \+25/).waitFor();
    await button('查看 B 逐题结果').click();
    await button('返回评测总览').click();
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000));
    assert.ok(requests.every(([method]) => method === 'GET'));
    requests.length = 0;
    const summaryEvidence = process.env.SEMANTIC_SUMMARY_EVIDENCE_DIR;
    if (summaryEvidence) {
      await mkdir(summaryEvidence, { recursive: true });
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 850 });
        await page.waitForFunction(() => {
          const pane = document.querySelector('.sw-evaluation').closest('.sw-pane');
          pane.scrollTop = 0;
          return pane.scrollWidth <= pane.clientWidth && document.documentElement.scrollWidth <= innerWidth;
        });
        await page.screenshot({ path: join(summaryEvidence, 'conclusion-' + width + '.png'), animations: 'disabled' });
      }
    }
    if (evidence) {
      await mkdir(evidence, { recursive: true });
      await page.setViewportSize({ width: 1440, height: 2100 });
      await round.screenshot({ path: join(evidence, 'round.png'), animations: 'disabled' });
    }
    await view.getByText(/双方均正确的配对成本/).click();
    const costs = round.getByRole('table', { name: '配对成本' });
    assert.deepEqual(await costs.getByRole('row').nth(1).getByRole('cell').allInnerTexts(), ['10', '20', '+10', '1']);
    assert.deepEqual(await costs.getByRole('row').nth(2).getByRole('cell').allInnerTexts(), ['—', '—', '—', '0']);
    const groupBy = view.getByLabel('分组分析', { exact: true });
    const groups = view.getByRole('region', { name: '分组对照' });
    await groupBy.selectOption('right');
    assert.deepEqual(requests, []);
    const save = process.env.SEMANTIC_GROUP_EVIDENCE_DIR;
    if (save) {
      await mkdir(save, { recursive: true });
      await page.setViewportSize({ width: 1440, height: 2450 });
      await round.screenshot({ path: join(save, 'round-groups.png'), animations: 'disabled' });
    }
    await button('无覆盖 · 不可比 4').click();
    await round.getByText('可比 0 / 4 题 · 净变化 —', { exact: true }).waitFor();
    assert.equal(await batch(0).count(), 0);
    assert.equal(await batch(2).count(), 0);
    await button('#' + order[3]).click();
    await round.getByRole('region', { name: 'A 详情' }).getByText('题目 #' + order[3]).waitFor();
    assert.equal(await round.getByRole('region', { name: 'B 详情' }).count(), 0);
    assert.deepEqual(requests.splice(0), [['GET', 'question', batches[1].A]]);
    await button('返回分组').click();
    await groupBy.selectOption('difficulty');
    await button('题组 ' + order[1] + ' · 仅 B 对 1').click();
    await round.getByText('可比 1 / 1 题 · 净变化 +100.0 个百分点').waitFor();
    assert.deepEqual(requests, []);
    await button('#' + order[1]).click();
    await round.getByRole('region', { name: 'B 详情' }).getByText('题目 #' + order[1], { exact: true }).waitFor();
    assert.deepEqual(requests.splice(0).sort(), ['A', 'B'].map(key => ['GET', 'question', batches[0][key]]).sort());
    await button('本批对照 · 匹配 1 题').click();
    await view.getByRole('region', { name: '批次下钻' }).waitFor();
    assert.equal(await groupBy.inputValue(), 'difficulty');
    await basis.selectOption('bird');
    await button('返回汇总结果').click();
    await round.getByRole('region', { name: 'B 详情' }).getByText('题目 #' + order[1], { exact: true }).waitFor();
    assert.equal(await groupBy.inputValue(), 'difficulty');
    assert.equal(await basis.inputValue(), 'current');
    assert.equal(await button('仅 B 对 1').getAttribute('aria-pressed'), 'true');
    await button('Agent 复核').click();
    await view.getByRole('group', { name: '复核策略' }).waitFor();
    await button('查看结果').click();
    await round.getByRole('region', { name: 'B 详情' }).getByText('题目 #' + order[1], { exact: true }).waitFor();
    assert.equal(await groupBy.inputValue(), 'difficulty');
    assert.equal(await button('仅 B 对 1').getAttribute('aria-pressed'), 'true');
    assert.equal(await button('#' + order[1]).getAttribute('aria-expanded'), 'true');
    await page.setViewportSize({ width: 390, height: 850 });
    const fits = () => page.waitForFunction(() => {
      const pane = document.querySelector('.sw-evaluation').closest('.sw-pane');
      return pane.scrollWidth <= pane.clientWidth && document.documentElement.scrollWidth <= innerWidth;
    });
    await fits();
    if (save) {
      await page.setViewportSize({ width: 390, height: 4280 });
      await round.screenshot({ path: join(save, 'group-evidence-narrow.png'), animations: 'disabled' });
    }
    await button('返回分组').click();
    await page.setViewportSize({ width: 390, height: 850 });
    await fits();
    if (save) {
      await page.setViewportSize({ width: 390, height: 1650 });
      await groups.screenshot({ path: join(save, 'groups-narrow.png'), animations: 'disabled' });
    }
    await groupBy.selectOption('');
    await page.setViewportSize({ width: 1440, height: 1100 });
    assert.ok(requests.every(([method]) => method === 'GET'));
    requests.length = 0;
    await basis.selectOption('bird');
    await round.getByText('可比 4 / 8 题 · 净变化 +50.0 个百分点').waitFor();
    await round.getByText('净改善 +2 题', { exact: true }).waitFor();
    await groupBy.selectOption('difficulty');
    await button('题组 ' + order[1] + ' · 仅 B 对 1').click();
    await button('#' + order[1]).click();
    const evidenceB = round.getByRole('region', { name: 'B 详情' });
    await evidenceB.getByText('题目 #' + order[1], { exact: true }).waitFor();
    await button('运行模型').click();
    await button('查看结果').click();
    await round.getByText(/净变化/).first().waitFor();
    assert.deepEqual([await basis.inputValue(), await groupBy.inputValue(), await button('#' + order[1]).count()],
      ['bird', 'difficulty', 1]);
    await evidenceB.getByText('题目 #' + order[1], { exact: true }).waitFor();
    assert.equal(await button('仅 B 对 1').getAttribute('aria-pressed'), 'true');
    // A deliberate selection supersedes the report. On the next round trip
    // the same previously chosen run is only a remembered default.
    const modelBatch = view.getByLabel('评测批次', { exact: true });
    await button('运行模型').click();
    await modelBatch.selectOption(batches[2].batchId);
    await button('查看结果').click();
    await view.getByRole('region', { name: '批次策略总览' }).waitFor();
    assert.equal(await modelBatch.inputValue(), batches[2].batchId);
    assert.equal(await groupBy.inputValue(), '');
    await modelBatch.selectOption('');
    await round.getByText(/净变化/).first().waitFor();
    await basis.selectOption('bird');
    await groupBy.selectOption('difficulty');
    await button('题组 ' + order[1] + ' · 仅 B 对 1').click();
    await button('#' + order[1]).click();
    await evidenceB.getByText('题目 #' + order[1], { exact: true }).waitFor();
    await button('运行模型').click();
    assert.equal(await modelBatch.inputValue(), batches[2].batchId);
    await button('查看结果').click();
    await evidenceB.getByText('题目 #' + order[1], { exact: true }).waitFor();
    assert.deepEqual([await modelBatch.inputValue(), await basis.inputValue(),
      await groupBy.inputValue(), await button('仅 B 对 1').getAttribute('aria-pressed')], ['', 'bird', 'difficulty', 'true']);
    await button('返回分组').click();
    await groupBy.selectOption('');
    assert.ok(requests.every(([method]) => method === 'GET'));
    requests.length = 0;
    await button('仅 B 对 2').click();
    assert.equal(await batch(1).count(), 0);
    assert.equal(await batch(2).count(), 0);
    assert.deepEqual(requests, []);
    const first = button('#' + order[0]);
    await first.click();
    await round.getByText('SELECT 99, value FROM sample', { exact: true }).waitFor();
    await round.getByRole('region', { name: 'B 详情' }).getByText('EX0 正确', { exact: true }).waitFor();
    assert.deepEqual(requests.splice(0).sort(), ['A', 'B'].map(key => ['GET', 'question', batches[0][key]]).sort());
    await page.setViewportSize({ width: 390, height: 850 });
    const narrow = () => page.waitForFunction(() => {
      const pane = document.querySelector('.sw-evaluation').closest('.sw-pane');
      return pane.scrollWidth <= pane.clientWidth && document.documentElement.scrollWidth <= innerWidth;
    });
    await narrow();
    if (evidence) {
      await page.setViewportSize({ width: 390, height: 3900 });
      await round.screenshot({ path: join(evidence, 'paired-narrow.png'), animations: 'disabled' });
    }
    await button('本批对照 · 匹配 2 题').click();
    await view.getByRole('region', { name: '批次下钻' }).waitFor();
    assert.equal(await basis.inputValue(), 'bird');
    await view.getByText('SELECT 99, value FROM sample', { exact: true }).waitFor();
    await basis.selectOption('current');
    await button('返回汇总结果').click();
    await round.getByText('SELECT 99, value FROM sample', { exact: true }).waitFor();
    assert.equal(await basis.inputValue(), 'bird');
    assert.equal(await button('仅 B 对 2').getAttribute('aria-pressed'), 'true');
    assert.equal(await select.inputValue(), '');
    await button('返回评测总览').click();
    await page.setViewportSize({ width: 390, height: 850 });
    await narrow();
    await button('B 未创建执行 4').click();
    await button('定位缺少 B 的批次').click();
    await button('策略 B · 额外文本资料').waitFor();
    assert.equal(await view.getByLabel('评测批次').inputValue(), batches[1].batchId);
    await groupBy.selectOption('target');
    await button('db0 · 不可比 4').click();
    const only = button('#' + order[3]);
    await only.click();
    const singleDetail = view.getByRole('region', { name: 'A 详情' }).getByText('题目 #' + order[3]);
    await singleDetail.waitFor();
    const original = join(runRoot, 'batches', batches[1].batchId, 'batch.json');
    const singleScore = join(runRoot, 'batches', batches[1].A, 'questions', String(order[3]), 'score', 'results.json');
    await rename(singleScore, singleScore + '.held');
    try {
      await button('刷新评测').click();
      await view.getByText(/该组已无匹配题目/).waitFor();
      await button('返回分组').waitFor();
      assert.equal(await singleDetail.count(), 0);
    } finally { await rename(singleScore + '.held', singleScore); }
    requests.length = 0;
    await button('刷新评测').click();
    await only.waitFor();
    assert.equal(await only.getAttribute('aria-expanded'), 'false');
    assert.equal(requests.some(([, name]) => name === 'question'), false);
    await only.click();
    await singleDetail.waitFor();
    const batchUrl = '**/' + api + '?view=overview&batchId=' + batches[1].batchId;
    await page.route(batchUrl, route => route.fulfill({ status: 503 }), { times: 1 });
    await rename(original, original + '.held');
    try {
      await button('刷新评测').click();
      // A faster question request can report the same failure before the list has settled.
      await view.getByLabel('评测批次').locator('option:checked').filter({ hasText: '不可用' }).waitFor({ state: 'attached' });
      await view.getByRole('alert').filter({ hasText: '冻结题单' }).first().waitFor();
      assert.equal(await groupBy.count(), 0);
      assert.equal(await singleDetail.count(), 0);
      assert.equal(await button('策略 B · 额外文本资料').count(), 0);
      assert.doesNotMatch(await view.innerText(), /SELECT|可比题正确率/);
    } finally { await rename(original + '.held', original); }
    await button('刷新评测').click();
    await only.waitFor();
    assert.equal(await only.getAttribute('aria-expanded'), 'false');
    await button('返回汇总结果').click();
    await button('定位缺少 B 的批次').waitFor();
    await button('返回评测总览').click();
    await button('查看 A 逐题结果').click();
    const scope = view.getByRole('region', { name: '统计范围' });
    await scope.getByLabel('目标库').selectOption('db0');
    await scope.getByLabel('难度').selectOption('题组 ' + order[7]);
    await scope.getByText('当前范围 1 题 · EX0 已判定 1 题').waitFor();
    await scope.getByText('每题平均与累计用量').click();
    assert.deepEqual(await scope.getByRole('row', { name: /输入 token/ }).getByRole('cell').allTextContents(), ['10', '10', '1']);
    await button('#' + order[7]).click();
    await view.getByRole('heading', { name: '题目 #' + order[7] }).waitFor();
    await button('批次 ' + batches[2].batchId.slice(6, 14)).click();
    await view.getByRole('region', { name: '批次进度' }).waitFor();
    await button('返回汇总结果').click();
    await view.getByRole('heading', { name: '题目 #' + order[7] }).waitFor();
    assert.equal(await view.getByLabel('目标库', { exact: true }).inputValue(), 'db0');
    await button('返回评测总览').click();
    assert.equal(await basis.inputValue(), 'bird');
    const url = '**/' + api + '?view=round-overview&resultId=' + id;
    const active = '正在处理 #' + order.slice(0, 2).join('、#');
    await page.route(url, async route => {
      const response = await route.fetch();
      const json = await response.json();
      const { batch } = json.batches[0].entries[0];
      batch.controlState = 'pause_requested';
      batch.activeQuestionIds = order.slice(0, 2);
      json.plans = ['running', 'paused'].map(state => ({
        roundId: id, planId: crypto.randomUUID(), createdAt: json.observedAt,
        items: [{ batchId: batch.batchId, executionId: batch.executionId, strategy: batch.conditions.strategy,
          state, jobId: crypto.randomUUID(), planned: 3, answers: 2, awaiting: 0 }],
      }));
      await route.fulfill({ response, json });
    }, { times: 1 });
    await button('刷新评测').click();
    await batch(0).getByText(active, { exact: true }).waitFor();
    const planner = round.getByRole('region', { name: '评测执行计划' });
    await planner.getByText(active, { exact: true }).waitFor();
    assert.equal(await planner.getByText(active, { exact: true }).count(), 1);
    await button('刷新评测').click();
    await round.getByText(active, { exact: true }).first().waitFor({ state: 'detached' });
    await page.route(url, route => route.fulfill({ status: 503 }), { times: 1 });
    await button('刷新评测').click();
    await view.getByText(/上次数据已过时/).waitFor();
    await round.getByText(/净变化 \+50/).waitFor();
    const held = Promise.withResolvers(), release = Promise.withResolvers();
    await page.route(url, async route => {
      const response = await route.fetch();
      held.resolve();
      await release.promise;
      await route.fulfill({ response }).catch(() => {});
    }, { times: 1 });
    try {
      await button('刷新评测').click();
      await Promise.race([held.promise, setTimeout(10_000, undefined, { ref: false }).then(() => assert.fail('Round request missing'))]);
      await select.selectOption(next);
      await round.getByText('尚未运行策略，暂无成绩。').waitFor();
    } finally { release.resolve(); }
    await page.unrouteAll({ behavior: 'wait' });
    await button('刷新评测').click();
    await round.getByText('2 / 8', { exact: true }).waitFor();
    assert.equal(await select.inputValue(), next);
    assert.doesNotMatch(await round.innerText(), /净变化|SELECT/);
    const emptyReads = requests.length;
    await groupBy.selectOption('target');
    await button('无可读摘要 · 不可比 8').click();
    await button('未分配 6').waitFor();
    await button('A 未创建执行、B 未创建执行 2').waitFor();
    assert.doesNotMatch(await round.innerText(), /净变化|0\.0%|0 \/ 0|SELECT/);
    await narrow();
    if (save) {
      await page.setViewportSize({ width: 390, height: 3200 });
      await round.screenshot({ path: join(save, 'empty-round-narrow.png'), animations: 'disabled' });
      await page.setViewportSize({ width: 390, height: 850 });
    }
    await button('返回分组').click();
    assert.deepEqual(requests.slice(emptyReads), []);
    await select.selectOption('all/' + fixed);
    await round.getByText(new RegExp('全量固定批次 ' + fixed.slice(6, 14))).waitFor();
    await round.getByText('尚未运行策略，暂无成绩。').waitFor();
    await round.getByText('已冻结题号 ' + order.map(id => '#' + id).join('、')).waitFor();
    await view.getByLabel('评测批次').selectOption(subset);
    const emptyBatch = view.getByRole('region', { name: '批次策略总览' });
    await emptyBatch.getByText('已冻结题号 ' + order.slice(0, 3).map(id => '#' + id).join('、')).waitFor();
    const batchReads = requests.length;
    await groupBy.selectOption('maintenance');
    const frozenIds = new Set(order.slice(0, 3));
    const members = maintenanceAssignment(home).databases.flatMap(db => db.maintenance).filter(id => frozenIds.has(id));
    const groupName = members.length ? '维护集' : '留出集';
    const selectedIds = members.length ? order.slice(0, 3).filter(id => members.includes(id)) : order.slice(0, 3);
    await button(groupName).click();
    await view.getByText('已冻结题号 ' + selectedIds.map(id => '#' + id).join('、'), { exact: true }).waitFor();
    assert.equal(await view.getByRole('table', { name: '组内成绩' }).count(), 0);
    await button('返回分组').click();
    await groupBy.selectOption('difficulty');
    await button('无可读摘要 · 不可比 3').click();
    await button('A 未创建执行、B 未创建执行 3').waitFor();
    assert.equal(await view.getByRole('region', { name: '差异明细' }).count(), 0);
    assert.doesNotMatch(await view.innerText(), /净变化|0\.0%|0 \/ 0|SELECT|不可比 · 0 题|此类别没有题目/);
    assert.deepEqual(requests.slice(batchReads), []);
    await rename(singleScore, singleScore + '.held');
    try {
      await view.getByLabel('评测批次').selectOption(batches[1].batchId);
      await emptyBatch.getByText('已冻结题号 ' + order.slice(3, 7).map(id => '#' + id).join('、')).waitFor();
      await emptyBatch.getByText('报告不可用', { exact: true }).waitFor();
      const damagedReads = requests.length;
      await groupBy.selectOption('left');
      await button('来源不可核实 · 不可比 4').click();
      await button('A 报告不可用、B 未创建执行 4').waitFor();
      assert.doesNotMatch(await view.innerText(), /净变化|0\.0%|0 \/ 0|SELECT|不可比 · 0 题|此类别没有题目/);
      assert.deepEqual(requests.slice(damagedReads), []);
    } finally { await rename(singleScore + '.held', singleScore); }
    await select.selectOption('');
    await round.getByText(/净变化 \+25/).waitFor();
    await groupBy.selectOption('difficulty');
    await button('题组 ' + order[1] + ' · 仅 B 对 1').click();
    await button('#' + order[1]).click();
    const readEvidence = round.getByRole('region', { name: 'B 详情' }).getByText('题目 #' + order[1], { exact: true });
    await readEvidence.waitFor();
    const cachedRound = new URL(api + '?view=round-overview&resultId=' + id, await host.ready);
    async function refreshObservation() {
      const request = page.waitForRequest(cachedRound.href);
      await button('刷新评测').click();
      const key = (await request).headers()['x-evaluation-observation'];
      assert.ok(key);
      return key;
    }
    for (const side of ['A', 'B']) {
      const evidenceSide = round.getByRole('region', { name: side + ' 详情' });
      const detailPath = '**/' + api + '?view=question&batchId=' + batches[0].batchId +
        '&questionId=' + order[1] + '&executionId=' + batches[0][side];
      await evidenceSide.getByText('题目 #' + order[1]).waitFor();
      await page.route(detailPath, route => route.fulfill({ status: 503 }), { times: 1 });
      const failed = await refreshObservation();
      const error = evidenceSide.getByRole('alert').filter({ hasText: '上次详情已过时' });
      await error.waitFor();
      await evidenceSide.getByText('题目 #' + order[1]).waitFor();
      await readEvidence.waitFor();
      assert.notEqual(await refreshObservation(), failed);
      await error.waitFor({ state: 'hidden' });
    }
    await page.route(url, route => route.fulfill({ status: 503 }), { times: 1 });
    await button('刷新评测').click();
    await view.getByText(/上次数据已过时/).waitFor();
    await readEvidence.waitFor();
    const score = join(runRoot, 'batches', batches[0].B, 'questions', String(order[1]), 'score', 'results.json');
    await button('运行模型').click();
    await rename(score, score + '.held');
    try {
      const beforeReturn = requests.length;
      await button('查看结果').click();
      await round.getByText(/尚无共同有效判分/).waitFor();
      assert.equal(requests.slice(beforeReturn).filter(([, kind]) => kind === 'question').length, 0);
      assert.equal(await readEvidence.count(), 0);
    } finally { await rename(score + '.held', score); }
    await button('刷新评测').click();
    await button('#' + order[1]).waitFor();
    assert.equal(await button('#' + order[1]).getAttribute('aria-expanded'), 'false');
    await button('#' + order[1]).click();
    await readEvidence.waitFor();
    await rename(score, score + '.held');
    try {
      await button('刷新评测').click();
      await round.getByText(/尚无共同有效判分/).waitFor();
      assert.equal(await round.getByRole('table', { name: '逐题比较' }).count(), 0);
      assert.doesNotMatch(await round.innerText(), /SELECT|sample value/);
    } finally { await rename(score + '.held', score); }
    await button('刷新评测').click();
    await button('#' + order[1]).waitFor();
    assert.equal(await button('#' + order[1]).getAttribute('aria-expanded'), 'false');
    await button('#' + order[1]).click();
    await readEvidence.waitFor();
    // Deliver the previous successful overview after a new 422. The browser
    // must quarantine just B even though the late payload still advertises it.
    const oldReport = await page.request.get(cachedRound.href);
    assert.equal(oldReport.status(), 200);
    const late = Promise.withResolvers(), issued = Promise.withResolvers();
    await page.route(url, async route => {
      issued.resolve(route.request());
      await late.promise;
      await route.fulfill({ response: oldReport }).catch(() => {});
    }, { times: 1 });
    await rename(score, score + '.held');
    try {
      const rejected = page.waitForResponse(res => res.status() === 422 && res.url().endsWith('executionId=' + batches[0].B));
      await button('刷新评测').click();
      const sent = await issued.promise;
      await rejected;
      await round.getByText(/尚无共同有效判分/).waitFor();
      const delivered = page.waitForResponse(res => res.request() === sent);
      late.resolve();
      await delivered;
      await button('返回分组').click();
      await groups.getByRole('button', { name: '题组 ' + order[1] + ' · 不可比 1' }).waitFor();
      await round.getByText(/可比 1 \/ 8 题/).waitFor();
      assert.equal(await readEvidence.count(), 0);
      const recovery = page.waitForRequest(cachedRound.href);
      await rename(score + '.held', score);
      await button('刷新评测').click();
      assert.ok(sent.headers()['x-evaluation-observation']);
      assert.notEqual((await recovery).headers()['x-evaluation-observation'], sent.headers()['x-evaluation-observation']);
      await button('题组 ' + order[1] + ' · 仅 B 对 1').click();
      await button('#' + order[1]).click();
      await readEvidence.waitFor();
    } finally {
      late.resolve();
      await rename(score + '.held', score).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }

    // A real list result invalidates both sides even when all other reads
    // temporarily fail. A recovered list alone cannot bring their evidence back.
    const firstParent = join(runRoot, 'batches', batches[0].batchId, 'batch.json');
    const listResponse = () => page.waitForResponse(res => res.ok() && new URL(res.url()).searchParams.get('view') === 'batches');
    const failOnce = route => route.fulfill({ status: 503 }).catch(() => {});
    await page.route(url, failOnce, { times: 2 });
    const questions = '**/' + api + '?view=question&batchId=' + batches[0].batchId + '&*';
    await page.route(questions, failOnce);
    await rename(firstParent, firstParent + '.held');
    try {
      const list = listResponse();
      await button('刷新评测').click();
      const listData = await (await list).json();
      assert.equal(listData.batches.find(b => b.batchId === batches[0].batchId).availability, 'unavailable');
      await round.getByText(/该组已无匹配题目/).waitFor();
      await view.getByText(/上次数据已过时/).first().waitFor();
      assert.doesNotMatch(await round.innerText(), /SELECT|sample value|\+100\.0 个百分点/);
      await button('返回分组').click();
      await round.getByText('已核验冻结 5 题', { exact: false }).waitFor();
      await round.getByText(/可比 1 \/ 8 题/).waitFor();
      assert.equal(await batch(0).getByRole('button').count(), 0);
      await batch(1).getByText('B · 未创建执行').waitFor();
      await batch(2).getByText('可比 1 / 1').waitFor();
      assert.doesNotMatch(await batch(0).innerText(), /已冻结题号|EX [0-9]|exec-/);
      if (save) {
        await page.setViewportSize({ width: 1440, height: 2800 });
        await round.screenshot({ path: join(save, 'withdrawn-parent.png'), animations: 'disabled' });
        await page.setViewportSize({ width: 390, height: 850 });
      }
    } finally {
      await rename(firstParent + '.held', firstParent);
      await page.unroute(questions, failOnce);
    }
    const restoredList = listResponse();
    const staleAgain = page.waitForResponse(res => res.url() === cachedRound.href && res.status() === 503);
    await button('刷新评测').click();
    await staleAgain;
    assert.equal((await (await restoredList).json()).batches.find(b => b.batchId === batches[0].batchId).availability, 'available');
    await round.getByText(/可比 1 \/ 8 题/).waitFor();
    assert.equal(await batch(0).getByRole('button').count(), 0);
    await button('刷新评测').click();
    await button('题组 ' + order[1] + ' · 仅 B 对 1').click();
    assert.equal(await button('#' + order[1]).getAttribute('aria-expanded'), 'false');
    await button('#' + order[1]).click();
    await readEvidence.waitFor();
    await page.route(url, route => route.fulfill({ status: 403 }), { times: 1 });
    await button('刷新评测').click();
    await view.getByRole('alert').filter({ hasText: '评测访问已失效' }).waitFor();
    assert.equal(await round.count(), 0);
    assert.equal(await select.locator('option[value]').filter({ hasText: '合成模型' }).count(), 0);
    assert.equal(await readEvidence.count(), 0);
    await button('刷新评测').click();
    await round.getByText(/净变化 \+100/).waitFor();
    await button('返回分组').click();
    await round.getByText(/净变化 \+25/).waitFor();
    // Leave a round read in flight. A failed side in a successful batch
    // overview alone must separate the read after returning to the round.
    const unblock = Promise.withResolvers();
    await page.route(url, async route => {
      await unblock.promise;
      await route.fulfill({ response: oldReport }).catch(() => {});
    }, { times: 1 });
    const abandoned = await refreshObservation();
    await rename(score, score + '.held');
    try {
      await batch(0).getByRole('button', { name: '进入批次总览' }).click();
      await view.getByRole('region', { name: '策略 B', exact: true }).getByText('报告不可用').waitFor();
      const backToRound = page.waitForRequest(cachedRound.href);
      await button('返回汇总结果').click();
      assert.notEqual((await backToRound).headers()['x-evaluation-observation'], abandoned);
      await round.getByText(/可比 1 \/ 8 题/).waitFor();
      await batch(0).getByText('B · 报告不可用').waitFor();
      await batch(2).getByText('可比 1 / 1').waitFor();
    } finally {
      unblock.resolve();
      await rename(score + '.held', score);
    }
    await button('刷新评测').click();
    await round.getByText(/净变化 \+25/).waitFor();
    // The settings shortcut must follow the selected batch rather than reopening a previous control target.
    await view.getByLabel('评测批次').selectOption(batches[0].batchId);
    await groupBy.selectOption('difficulty');
    await button('题组 ' + order[1] + ' · 仅 B 对 1').click();
    await button('#' + order[1]).click();
    await view.getByRole('region', { name: 'B 详情' }).getByText('题目 #' + order[1], { exact: true }).waitFor();
    await page.route('**/' + api + '-settings', route => route.fulfill({ json: { revision: 'test', models: [],
      modelId: '', available: { questions: 8, databases: 11 }, counts: { questions: 8, databases: 11 } } }), { times: 1 });
    await button('评测设置').click();
    await button('去运行模型').waitFor();
    const beforeModel = requests.length;
    await button('去运行模型').click();
    await view.getByRole('region', { name: '批次进度' }).waitFor();
    assert.equal(await view.getByLabel('评测批次').inputValue(), batches[0].batchId);
    assert.equal(requests.slice(beforeModel).some(([, name]) => name === 'question'), false);
    assert.equal(await button('#' + order[1]).getAttribute('aria-expanded'), 'false');
    assert.ok(requests.every(([method]) => method === 'GET'));
    t.diagnostic('3+4+1, B first, A 5/8 vs B 2/4, matched +25 pp, original +50 pp. No POST while browsing.');
  } catch (error) {
    throw new Error(String(error) + '\n' + await page.locator('body').innerText().catch(() => ''), { cause: error });
  } finally {
    await browser.close();
    await host.stop();
  }
});

function setExecutionState(directory, executionId, state) {
  const db = new DatabaseSync(join(directory, 'control.sqlite'));
  try { assert.equal(db.prepare('UPDATE batches SET state = ? WHERE id = ?').run(state, executionId).changes, 1); }
  finally { db.close(); }
}

test('locked DSH polls the evaluation batch list at the selected batch cadence', { timeout: 120_000 }, async (t) => {
  const { home, start } = await hostFixture(t, { dataset: 'bird-dev' });
  const fixture = await birdFixture(t, join(home, 'semantic-eval'));
  const config = join(home, 'semantic-evaluation.json');
  const { batchId: history } = await reportFixture(fixture, config, '已选批次');
  const { batchId: active, executionId } = await reportFixture(fixture, config, '活动批次');
  setExecutionState(fixture.directory, executionId, 'running');
  const model = await proposalModel(t, {});
  const host = start(0, { DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'browser-chat-key' });
  const browser = await launch();
  let page;
  try {
    page = await browser.newPage({ locale: 'en-US' });
    await page.clock.install();
    // Record timer-triggered reads at fetch entry, before browser network events arrive.
    await page.addInitScript((endpoint) => {
      const fetch = window.fetch;
      window.batchListReads = [];
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, document.baseURI);
        if (url.pathname.endsWith('/' + endpoint) && url.searchParams.get('view') === 'batches') {
          window.batchListReads.push(Date.now());
        }
        return fetch(input, init);
      };
    }, api);
    const listUrl = '**/' + api + '?view=batches';
    let responseNumber = 0;
    // Read each control state from DSH once. Advance the browser clock against
    // that snapshot, with a distinct rendered label for every list request.
    let snapshot;
    await page.route(listUrl, async (route) => {
      const number = ++responseNumber;
      const response = await (snapshot ??= route.fetch());
      const json = await response.json();
      for (const batch of json.batches) {
        if (batch.batchId === history) batch.label += ' ' + number;
      }
      await route.fulfill({ response, json });
    });
    const view = await openEvaluation(page, await host.ready);
    const selection = view.getByLabel('评测批次');
    await selection.getByRole('option', { name: /已选批次/u }).waitFor({ state: 'attached' });
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000));
    const readTimes = () => page.evaluate(() => window.batchListReads);

    async function checkInterval(batchId, interval) {
      if (batchId) {
        await selection.selectOption(batchId);
        await view.getByRole('region', { name: '批次策略总览' }).waitFor();
      }
      const nextList = page.waitForRequest(listUrl);
      await view.getByRole('button', { name: '刷新评测', exact: true }).press('Enter');
      const response = await (await nextList).response();
      const { batches } = await response.json();
      const parent = batches.find(batch => batch.batchId === active);
      assert.equal(parent.controlState, 'frozen');
      assert.equal(parent.hasActiveExecution, batchId !== active || interval === 2000);
      const label = batches.find(({ batchId }) => batchId === history).label;
      await selection.getByRole('option', { name: label }).waitFor({ state: 'attached' });
      const initial = await readTimes();
      const start = initial.at(-1);
      const scope = batchId || 'round';
      // Each response changes the list object and its rendered option label.
      const labelNumber = Number(label.split(' ').at(-1));
      for (let cycle = 1; cycle <= 2; cycle++) {
        await page.clock.runFor(interval - 1);
        const reads = (await readTimes()).slice(initial.length);
        assert.equal(reads.length, cycle - 1, scope + ' must wait for its polling interval');
        await page.clock.runFor(1);
        await selection.getByRole('option', { name: '已选批次 · Fixture ' + (labelNumber + cycle) })
          .waitFor({ state: 'attached' });
        assert.deepEqual((await readTimes()).slice(initial.length), Array.from({ length: cycle }, (_, index) =>
          start + (index + 1) * interval), scope + ' must schedule one list read per interval');
      }
    }

    await checkInterval('', 5000);
    await checkInterval(history, 5000);
    await checkInterval(active, 2000);
    setExecutionState(fixture.directory, executionId, 'paused');
    snapshot = undefined;
    await checkInterval(active, 5000);
    t.diagnostic('Frozen parent polling: round 5000 ms, other batch 5000 ms, running child 2000 ms, paused child 5000 ms');
  } finally {
    await page?.unrouteAll({ behavior: 'wait' });
    await browser.close();
    await host.stop();
  }
});

test('locked DSH previews verified summaries during navigation and refreshes only reviewed executions', { timeout: 150_000 }, async t => {
  const { home, start } = await hostFixture(t, { dataset: 'bird-dev' });
  const f = await birdFixture(t, join(home, 'semantic-eval'));
  const { batchId, executionId, run, original, sourceDigest } = await reportFixture(f, join(home, 'semantic-evaluation.json'));
  await runBatch(run, fixtureAnswer);
  const second = 'exec-' + crypto.randomUUID();
  const other = join(f.directory, 'batches', second);
  await createExecution({ ...f, original, batchId, sourceDigest, run: other, strategy: 'B' });
  const plan = readPlan(other);
  for (const question of plan.questions) await seedReportAnswer(other, plan, question, { sql: 'SELECT value FROM sample', ex: 1 });
  const store = new EvaluationControl(f.directory);
  try {
    store.db.prepare(`INSERT INTO batches(id,label,planned,model_id,model_label,model,state,revision,latest_job)
      SELECT ?, '策略 B',planned,model_id,model_label,model,'completed',1,? FROM batches WHERE id=?`)
      .run(second, crypto.randomUUID(), executionId);
    store.db.prepare("INSERT INTO execution_links VALUES (?, ?, ?, ?, ?, 'B')")
      .run(second, batchId, original, sourceDigest, planDigest(plan));
  } finally { store.close(); }
  const model = await proposalModel(t, {});
  const host = start(0, { DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'browser-chat-key' });
  const browser = await launch();
  const page = await browser.newPage({ locale: 'en-US' });
  try {
    const view = await openEvaluation(page, await host.ready);
    const select = view.getByLabel('评测批次');
    const round = view.getByRole('region', { name: '评测汇总', exact: true });
    await round.waitFor();
    const pending = view.getByText(/正在重新核验/);
    for (const [kind, value, panel] of [
      ['overview', batchId, view.getByRole('region', { name: '批次策略总览' })],
      ['round-overview', '', round],
    ]) {
      const gate = Promise.withResolvers();
      await page.route('**/' + api + '?view=' + kind + '&*', async route => {
        await gate.promise;
        await route.continue();
      }, { times: 1 });
      try {
        await select.selectOption(value);
        await pending.waitFor({ timeout: 5000 });
        await panel.waitFor({ timeout: 5000 });
      } finally { gate.resolve(); }
      await pending.waitFor({ state: 'detached' });
    }

    // The model screen remembers a batch. Returning while the selected summary is
    // still being verified must not replace that summary with the remembered batch.
    const screen = name => view.getByRole('button', { name, exact: true }).click();
    await select.selectOption(batchId);
    await screen('运行模型');
    assert.equal(await select.inputValue(), batchId);
    await screen('查看结果');
    await select.locator('option[value=""]').waitFor({ state: 'attached' });
    const catalog = '**/' + api + '?view=results';
    const release = Promise.withResolvers();
    await page.route(catalog, async route => {
      await release.promise;
      await route.continue();
    }, { times: 1 });
    try {
      await Promise.all([page.waitForRequest(catalog), select.selectOption('')]);
      await screen('运行模型');
    } finally { release.resolve(); }
    await screen('查看结果');
    await round.waitFor();
    await pending.waitFor({ state: 'detached' });
    assert.equal(await select.inputValue(), '');

    const requests = [];
    page.on('request', req => {
      const q = new URL(req.url()).searchParams;
      if (['round-overview', 'overview', 'report'].includes(q.get('view'))) requests.push(q.get('executionId'));
    });
    const item = readItem(run, readPlan(run).questions[0]);
    const jobId = crypto.randomUUID();
    const review = JSON.stringify({ verdict: 'correct', reason: '保持这条理由可见', trace: [] });
    await writeFile(join(item.directory, 'review-' + jobId + '.json'), review);
    const input = { profile: 'fixture', modelLabel: '局部更新', model: f.model, sources: { 37: reviewSource(item) } };
    const publish = (both = false) => {
      const db = new DatabaseSync(join(f.directory, 'control.sqlite'));
      try {
        db.exec('BEGIN');
        const insert = db.prepare("INSERT INTO jobs(id,batch_id,action,state,input,output) VALUES (?,?,'review','completed',?,?)");
        const output = JSON.stringify({ 37: { verdict: 'correct', digest: createHash('sha256').update(review).digest('hex') } });
        insert.run(both ? jobId : crypto.randomUUID(), executionId, JSON.stringify(input), output);
        if (both) insert.run(crypto.randomUUID(), second, JSON.stringify({ profile: 'other', modelLabel: '另一侧',
          sources: { 37: reviewSource(readItem(other, plan.questions[0])) } }), output);
        db.exec('COMMIT');
      } finally { db.close(); }
    };
    const profile = view.getByLabel('判定方法').locator('option').filter({ hasText: '局部更新' });
    await page.route('**/' + api + '?view=report&batchId=' + batchId + '&executionId=' + executionId,
      route => route.fulfill({ status: 503 }), { times: 1 });
    publish(true);
    await view.getByLabel('判定方法').locator('option').filter({ hasText: '另一侧' }).waitFor({ state: 'attached', timeout: 25_000 });
    await profile.waitFor({ state: 'attached', timeout: 25_000 });
    assert.deepEqual(requests.splice(0), [executionId, second, executionId]);
    await view.getByLabel('判定方法').selectOption('review:fixture');
    await view.getByRole('button', { name: '查看 A 逐题结果' }).click();
    await view.getByRole('button', { name: '#37', exact: true }).click();
    const reason = view.getByText(/保持这条理由可见/);
    await reason.waitFor();
    assert.equal(await view.getByLabel('复核历史', { exact: true }).count(), 0);
    assert.equal(await view.getByRole('button', { name: '打开复核会话' }).count(), 0);
    const reads = [];
    page.on('request', req => {
      const name = new URL(req.url()).searchParams.get('view');
      if (name === 'question' || name === 'review') reads.push(name);
    });
    const db = new DatabaseSync(join(f.directory, 'control.sqlite'));
    try {
      const next = readItem(run, readPlan(run).questions.find(q => q.question_id === 1));
      db.prepare("INSERT INTO jobs(id,batch_id,action,state,input,output) VALUES (?,?,'review','completed',?,?)")
        .run(crypto.randomUUID(), executionId, JSON.stringify({ ...input, profile: 'other-question',
          modelLabel: '另一题已发布', sources: { 1: reviewSource(next) } }), JSON.stringify({ 1: { verdict: 'correct' } }));
    } finally { db.close(); }
    await view.getByLabel('判定方法').locator('option').filter({ hasText: '另一题已发布' }).waitFor({ state: 'attached', timeout: 25_000 });
    await reason.waitFor();
    assert.deepEqual(reads, [], 'Another question must not reload the selected review');
    assert.deepEqual(requests.splice(0), [executionId]);
    await view.getByLabel('判定方法').selectOption('current');
    await view.getByRole('button', { name: '返回评测总览', exact: true }).click();
    const score = join(run, 'questions', '37', 'score', 'results.json');
    await rename(score, score + '.held');
    try {
      publish();
      await round.getByText('A · 报告不可用').waitFor({ timeout: 25_000 });
      assert.equal(await profile.count(), 0);
      assert.deepEqual(requests, [executionId]);
    } finally { await rename(score + '.held', score); }
    publish();
    await profile.waitFor({ state: 'attached', timeout: 25_000 });
  } finally {
    await browser.close();
    await host.stop();
  }
});

test('locked DSH refreshes evaluation reports independently of question clicks and settings', { timeout: 120_000 }, async (t) => {
  const { home, start } = await hostFixture(t, { dataset: 'bird-dev' });
  const fixture = await birdFixture(t, join(home, 'semantic-eval'));
  const config = join(home, 'semantic-evaluation.json');
  const { batchId, executionId } = await reportFixture(fixture, config);
  const model = await proposalModel(t, {});
  const host = start(0, { DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'browser-chat-key' });
  const browser = await launch();
  const release = Promise.withResolvers();
  const control = new EvaluationControl(fixture.directory);
  try {
    const page = await browser.newPage({ locale: 'en-US' });
    await page.clock.install();
    const view = await openEvaluation(page, await host.ready);
    const button = (name) => view.getByRole('button', { name, exact: true });
    const heading = (id) => view.getByRole('heading', { name: '题目 #' + id, exact: true });
    const requests = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (request.method() !== 'GET' || !url.pathname.endsWith('/' + api)) return;
      const kind = url.searchParams.get('view');
      requests.push(kind === 'question' ? kind + ':' + url.searchParams.get('questionId') : kind);
    });
    const takeRequests = () => requests.splice(0).sort();
    const reportResponse = (response) => response.ok() && new URL(response.url()).searchParams.get('view') === 'overview';
    const listUrl = '**/' + api + '?view=batches';
    const nextList = () => page.waitForResponse(listUrl);
    const openingList = nextList();
    await view.getByLabel('评测批次').selectOption(batchId);
    const idleList = await (await openingList).json();
    await button('查看 A 逐题结果').click();
    await view.getByRole('region', { name: '批次进度' }).waitFor();
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000));
    takeRequests();

    // Hold a real response until the browser has switched to the second question.
    const firstDetail = new RegExp('evaluation\\?view=question&batchId=' + batchId + '&questionId=37&executionId=' + executionId + '$', 'u');
    const held = Promise.withResolvers();
    await page.route(firstDetail, async (route) => {
      held.resolve(route.fetch({ timeout: 12_000 }));
      const response = await held.promise;
      await release.promise;
      await route.fulfill({ response }).catch(() => {}); // The browser may have aborted the request.
    }, { times: 1 });
    const firstRequest = page.waitForRequest((request) => firstDetail.test(request.url()));
    await button('#37').press('Enter');
    await Promise.all([firstRequest, held.promise]);
    const expandRequests = takeRequests();
    assert.deepEqual(expandRequests, ['question:37'], 'Expanding a question with the clock frozen');
    const cancelled = page.waitForEvent('requestfailed', (request) => firstDetail.test(request.url()));
    await button('#1').press('Enter');
    await heading(1).waitFor();
    await cancelled;
    release.resolve();
    assert.equal(await heading(37).count(), 0);
    const switchRequests = takeRequests();
    assert.deepEqual(switchRequests, ['question:1'], 'Switching questions with the clock frozen');
    await button('#1').press('Enter');
    await heading(1).waitFor({ state: 'detached' });
    assert.deepEqual(takeRequests(), [], 'Collapsing a question');

    await button('#1').press('Enter');
    await heading(1).waitFor();
    assert.deepEqual(takeRequests(), ['question:1']);
    const onlyList = async (advance, reason) => {
      const list = nextList();
      await advance();
      await (await list).finished();
      assert.deepEqual(takeRequests(), ['batches'], reason);
    };
    // These three events have identical list data. Resume live reads before
    // the external start so the host, not the test, supplies the job counts.
    await page.route(listUrl, route => route.fulfill({ json: idleList }), { times: 3 });
    await onlyList(() => page.clock.runFor(5001), 'No automatic report or detail read while idle');
    const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await onlyList(focus, 'Focus does not restart a stopped report');
    const hidden = value => page.evaluate(hidden => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    }, value);
    await hidden(true);
    await page.clock.runFor(20_000);
    assert.deepEqual(takeRequests(), [], 'No reads while hidden');
    await onlyList(() => hidden(false), 'Visibility resumes the list alone');

    // An external start is first visible in the list. A delayed report must
    // neither overlap itself nor prevent the list from making progress.
    const gate = Promise.withResolvers();
    const reportUrl = '**/' + api + '?view=overview&batchId=' + batchId;
    await page.route(reportUrl, async route => { await gate.promise; await route.continue(); }, { times: 1 });
    // Simulate an admitted job without invoking a worker or model.
    const job = control.insertJob(executionId, 'start', {}, undefined, 'running');
    control.updateBatch(executionId, 'running', null, job.id);
    const started = page.waitForRequest(reportUrl);
    let resumedDetail;
    try {
      await page.clock.runFor(5001);
      await started;
      assert.deepEqual(takeRequests(), ['batches', 'overview']);
      await onlyList(() => page.clock.runFor(5001), 'Slow overview has a single request in flight');
      resumedDetail = page.waitForResponse(response => response.url().includes('questionId=1'));
    } finally { gate.resolve(); }
    await (await resumedDetail).finished();
    assert.deepEqual(takeRequests(), ['question:1']);
    const activeReads = Promise.all([nextList(), page.waitForResponse(reportResponse),
      page.waitForResponse(response => response.url().includes('questionId=1'))]);
    await page.clock.runFor(2001);
    await Promise.all((await activeReads).map(response => response.finished()));
    assert.deepEqual(takeRequests(), ['batches', 'overview', 'question:1'], 'Active execution');
    control.updateJob(job.id, 'paused');
    control.updateBatch(executionId, 'paused');
    await button('返回批次总览').press('Enter');
    await page.route(reportUrl, route => route.fulfill({ status: 503 }), { times: 1 });
    await page.clock.runFor(2001);
    const stale = view.getByRole('alert').filter({ hasText: '上次数据已过时' });
    await stale.waitFor();
    await page.clock.runFor(5001);
    await view.getByText('已暂停', { exact: true }).first().waitFor();
    assert.equal(await stale.count(), 0);
    await button('查看 A 逐题结果').press('Enter');
    await heading(1).waitFor();
    takeRequests();
    await onlyList(() => page.clock.runFor(10_001), 'Paused execution stops after its final read');
    await button('评测设置').press('Enter');
    await view.getByRole('region', { name: '评测设置' }).waitFor();
    takeRequests(); // The settings panel owns its own reads.
    await page.clock.runFor(20_000);
    assert.deepEqual(takeRequests().filter((kind) => /^(batches|executions|overview|report|question)/u.test(kind)), [], 'Hidden evaluation poll');
    const resumed = page.waitForResponse(reportResponse);
    const expandedAgain = page.waitForResponse((response) => response.ok() &&
      new URL(response.url()).searchParams.get('questionId') === '1');
    await button('返回评测').press('Enter');
    await Promise.all([resumed, expandedAgain]);
    assert.deepEqual(takeRequests(), ['batches', 'overview', 'question:1'], 'Immediate return with the clock frozen');

    const manuallyRefreshed = Promise.all(['batches', 'overview', 'question'].map((kind) =>
      page.waitForResponse((response) => response.ok() && new URL(response.url()).searchParams.get('view') === kind)));
    await button('刷新评测').press('Enter');
    await manuallyRefreshed;
    assert.deepEqual(takeRequests(), ['batches', 'overview', 'question:1'], 'Manual refresh');

    await page.route(firstDetail, (route) => route.fulfill({ status: 503, json: { message: '验收模拟详情故障' } }), { times: 1 });
    await button('#37').press('Enter');
    await view.getByRole('alert').filter({ hasText: '验收模拟详情故障' }).waitFor();
    assert.equal(await heading(1).count(), 0);
    assert.deepEqual(takeRequests(), ['question:37']);
    await button('重试详情').press('Enter');
    await heading(37).waitFor();
    assert.deepEqual(takeRequests(), ['question:37'], 'Detail retry');

    for (const [path, status] of [[firstDetail, 403], ['**/' + api + '?view=overview&batchId=' + batchId, 401]]) {
      await page.route(path, route => route.fulfill({ status }), { times: 1 });
      await button('刷新评测').press('Enter');
      await view.getByRole('alert').filter({ hasText: '评测访问已失效' }).waitFor();
      assert.equal(await view.getByRole('table', { name: '逐题结果' }).count(), 0);
      assert.equal(await heading(37).count(), 0);
      await button('刷新评测').press('Enter');
      await heading(37).waitFor();
    }

    await page.route('**/' + api + '-settings', (route) => route.fulfill({ status: 403 }), { times: 1 });
    await button('评测设置').press('Enter');
    await view.getByRole('region', { name: '评测设置' }).getByRole('alert').filter({ hasText: '评测访问已失效' }).waitFor();
    await page.route('**/' + api + '?view=batches', (route) => route.fulfill({ status: 503 }), { times: 1 });
    const delayedRecovery = page.waitForResponse((response) => response.status() === 503 &&
      new URL(response.url()).searchParams.get('view') === 'batches');
    await button('返回评测').press('Enter');
    await delayedRecovery;
    await view.getByRole('alert').filter({ hasText: '评测访问已失效' }).waitFor();
    assert.equal(await view.getByRole('table', { name: '逐题结果' }).count(), 0);
    await button('刷新评测').press('Enter');
    await heading(37).waitFor();
    t.diagnostic('Idle, focus, hidden, paused: 0 report and detail GETs. Active: one of each at 2 s. Return and manual: one of each.');
  } finally {
    release.resolve();
    control.close();
    await browser.close();
    await host.stop();
  }
});

test('locked DSH opens a managed execution, refreshes published scores and protects owner details', { timeout: 210_000 }, async (t) => {
  const { home, start } = await hostFixture(t, { dataset: 'bird-dev' });
  const options = await birdFixture(t, join(home, 'semantic-eval'));
  const config = join(home, 'semantic-evaluation.json');
  const { run: path, batchId, executionId } = await reportFixture(options, config, '验收批次');
  await installFixture(home, options);
  setExecutionState(options.directory, executionId, 'running');
  const planPath = join(path, 'batch.json');
  const snapshot = batchSnapshotDirectory(path, readPlan(path));
  const snapshotPath = join(snapshot, 'db0', 'db0.sqlite');
  const before = await Promise.all([planPath, snapshotPath].map((file) => readFile(file)));
  const model = await proposalModel(t, {});
  const host = start(0, { DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'semantic-browser-test-key' });
  const url = await host.ready;
  const browser = await launch();
  try {
    const page = await browser.newPage({ locale: 'en-US', colorScheme: 'light', viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(15_000);
    const view = await openEvaluation(page, url);
    const nav = page.getByRole('navigation', { name: '语义工作台导航' });
    const endpoint = new URL(api, url);
    const selection = view.getByLabel('评测批次');
    let loadReport;
    const allowReport = new Promise((resolve) => { loadReport = resolve; });
    let delay = true;
    let outage = false;
    await page.route('**/' + api + '?*', async (route) => {
      if (new URL(route.request().url()).searchParams.get('view') === 'overview') {
        if (delay) await allowReport;
        if (outage) return route.fulfill({ status: 503, json: { message: '验收模拟暂时故障' } });
      }
      await route.continue();
    });
    await selection.selectOption(batchId);
    await view.getByText('正在读取批次报告…', { exact: true }).waitFor();
    delay = false;
    loadReport();
    const strategy = name => view.getByRole('region', { name, exact: true });
    await strategy('策略 A').getByText('— 无有效题（0 / 0）', { exact: true }).first().waitFor();
    assert.equal(await strategy('策略 A').getByText('— 无有效题（0 / 0）', { exact: true }).count(), 3);
    assert.doesNotMatch(await strategy('策略 B').innerText(), /0 \/ 0|0%/);
    await view.getByRole('button', { name: '查看 A 逐题结果' }).click();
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

    await runBatch(path, async () => ({ status: 'host_error', code: 'snapshot_version_timeout', evidence: {} }));
    await view.getByRole('button', { name: '刷新评测' }).click();
    await table.getByRole('row').filter({ has: page.getByRole('button', { name: '#1', exact: true }) })
      .getByText('基础设施失败 · 宿主故障 · Docker 版本检查（docker version）连续两次超时。', { exact: true }).waitFor();
    await runBatch(path, async () => ({ status: 'model_error', code: 'model_http_429', evidence: {} }));
    setExecutionState(options.directory, executionId, 'completed_with_failures');
    const failureQuestion = table.getByRole('button', { name: '#1', exact: true });
    await table.getByRole('row').filter({ has: page.getByRole('button', { name: '#1', exact: true }) }).getByText('模型故障 · model_http_429', { exact: false }).waitFor();
    await failureQuestion.press('Enter');
    await table.locator('.sw-eval-detail').getByText('基础设施失败 · 模型故障', { exact: false }).waitFor();
    const target = view.getByLabel('目标库', { exact: true });
    const difficulty = view.getByLabel('难度', { exact: true });
    const verdict = view.getByLabel('判定', { exact: true });
    const reason = view.getByLabel('失败原因', { exact: true });
    await target.selectOption('db0');
    await verdict.selectOption('ungraded');
    await difficulty.selectOption('simple');
    await view.getByText('没有符合筛选条件的题目。', { exact: true }).waitFor();
    await strategy('统计范围').getByText('当前范围 1 题 · EX1 已判定 1 题').waitFor();
    await strategy('端到端准确率').getByText('100.0%').waitFor();
    await difficulty.selectOption('moderate');
    await reason.selectOption('model_http_429');
    await strategy('统计范围').getByText('当前范围 1 题 · EX1 已判定 0 题').waitFor();
    await strategy('端到端准确率').getByText('—', { exact: true }).waitFor();
    await table.locator('.sw-eval-detail').getByText('基础设施失败 · 模型故障', { exact: false }).waitFor();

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

    const parent = join(options.directory, 'batches', batchId, 'batch.json');
    await rename(parent, parent + '.held');
    try {
      await view.getByRole('button', { name: '刷新评测' }).click();
      await view.getByRole('alert').filter({ hasText: '冻结题单' }).first().waitFor();
      await table.waitFor({ state: 'hidden' });
      assert.equal(await stale.count(), 0);
    } finally { await rename(parent + '.held', parent); }
    await view.getByRole('button', { name: '刷新评测' }).click();
    await failureQuestion.waitFor();
    assert.equal(await reason.inputValue(), 'model_http_429');
    assert.equal(await failureQuestion.getAttribute('aria-expanded'), 'true');

    await progress.getByText('1 / 2', { exact: true }).waitFor();
    await progress.getByText('EX1 已判定 1 题 · 未完成 0 · 基础设施失败 1', { exact: true }).waitFor();
    await difficulty.selectOption('');
    for (const name of ['选库准确率', '选对库后的 SQL 准确率', '端到端准确率']) {
      assert.equal(await strategy(name).locator('strong').textContent(), '100.0%');
      assert.match(await strategy(name).locator('small').textContent(), /^1 \/ 1 · /u);
    }
    const report = await (await page.request.get(endpoint.href + '?view=report&batchId=' + batchId + '&executionId=' + executionId)).json();
    assert.deepEqual(report.rows.map(({ questionId, ex, reason }) => [questionId, ex, reason.key]),
      [[37, 1, 'correct'], [1, null, 'model_http_429']]);
    assert.equal((await cli('show', '--run', path, '--question-id', '37')).ex, 1);
    t.diagnostic('At ' + report.observedAt + ': 2 planned, 1 published, 1 EX, 1 infrastructure failure, 0 incomplete');

    const guestContext = await browser.newContext();
    const scope = 'batchId=' + batchId + '&executionId=' + executionId;
    for (const query of ['view=batches', 'view=results', 'view=round-overview&resultId=' + batchId, 'view=executions&batchId=' + batchId,
      'view=reviews', 'view=review&jobId=' + crypto.randomUUID() + '&questionId=37', 'view=overview&batchId=' + batchId,
      'view=report&' + scope, 'view=question&' + scope + '&questionId=37']) {
      const address = endpoint.href + '?' + query;
      const anonymous = await guestContext.request.get(address, { maxRedirects: 0 });
      assert.ok([302, 401, 403].includes(anonymous.status()), 'anonymous ' + anonymous.status());
      const foreign = await page.request.get(address, { headers: { Origin: 'https://untrusted.invalid' } });
      assert.equal(foreign.status(), 403);
      assert.doesNotMatch(await foreign.text(), /SELECT value|验收批次/u);
    }
    const data = { action: 'review-session', jobId: crypto.randomUUID(), questionId: 37 };
    const denied = await guestContext.request.post(endpoint.href, { data, maxRedirects: 0 });
    assert.ok([302, 401, 403].includes(denied.status()));
    const foreignReplay = await page.request.post(endpoint.href, { data, headers: { Origin: 'https://untrusted.invalid' } });
    assert.equal(foreignReplay.status(), 403);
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
    await sqlite.getByLabel('BIRD Dev 维护范围').selectOption('db0');
    await sqlite.getByRole('button', { name: '保存数据源' }).click();
    await sqlite.getByLabel('只读 SQL').fill('SELECT value FROM sample');
    await sqlite.getByRole('button', { name: '运行查询' }).press('Enter');
    await sqlite.getByRole('cell', { name: '0', exact: true }).waitFor();
    await nav.getByRole('button', { name: '评测', exact: true }).click();
    assert.equal(await selection.inputValue(), batchId);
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
    assert.equal((await readdir(snapshot)).length, 11);
  } finally { await browser.close(); }
});

test('locked DSH round plan previews once, replays a lost receipt, pauses and continues B across pages', {
  skip: skipContainer, timeout: 250_000,
}, async t => {
  await localAnswerImage();
  const f = await birdFixture(t);
  const dataset = JSON.parse(await readFile(f.dataset, 'utf8'));
  dataset[1].db_id = 'db1';
  const dir = join(f.dbRoot, 'db0', 'database_description');
  await mkdir(dir);
  await writeFile(join(dir, 'sample.csv'), 'original_column_name,column_name,column_description,data_format,value_description\nvalue,,synthetic,,');
  const { start, model, runRoot } = await managedEvaluationHost(t, f, dataset, { simpleNative: true, nativeOnly: true });
  const host = start(0);
  const browser = await launch();
  const url = await host.ready;
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  let page = await context.newPage();
  let view;
  const button = name => view.getByRole('button', { name, exact: true });
  const plan = () => view.getByRole('region', { name: '评测执行计划' });
  const first = model.hold();
  const posts = [], details = [];
  const capture = req => {
    const address = new URL(req.url());
    if (!address.pathname.endsWith('/' + api)) return;
    if (req.method() === 'POST') posts.push(req.postDataJSON());
    if (address.searchParams.get('view') === 'question') details.push(req.url());
  };
  const evidence = process.env.SEMANTIC_PLAN_EVIDENCE_DIR;
  try {
    view = await openEvaluation(page, url);
    await button('运行模型').click();
    await view.getByLabel('数据集', { exact: true }).selectOption('dev');
    await view.getByLabel('模型', { exact: true }).selectOption('synthetic');
    await view.getByLabel('每批题数').fill('1');
    await button('保存每批题数').click();
    for (let i = 0; i < 2; i++) {
      const last = await view.getByLabel('评测批次').inputValue();
      await button('预检下一批').click();
      await button('确认生成批次').click();
      await page.waitForFunction(last => document.querySelector('[aria-label="评测批次"]').value !== last, last);
      await view.getByText(/尚无策略执行/).waitFor({ timeout: 30_000 });
    }
    await view.getByRole('region', { name: '分配进度', exact: true }).getByText(/已分配 2 \/ 2/).waitFor();
    page.on('request', capture);
    assert.equal(await button('预检下一批').isEnabled(), false);
    assert.equal(await view.getByLabel('轮次记录').count(), 0);
    await button('安排评测').click();
    await plan().getByText('A · 基础工具').waitFor();
    assert.deepEqual(await plan().locator('label:has(input[type=checkbox])').allTextContents(),
      ['A · 基础工具', 'B · 额外文本资料', 'C · 本地 Semantic 知识']);
    await button('收起计划').click();
    await button('补齐 B · 缺 2 题').click();
    assert.equal(await plan().getByRole('checkbox', { name: /B ·/ }).isChecked(), true);
    await button('预检执行计划').click();
    await plan().getByText(/预计新增答题 2 题/).waitFor({ timeout: 30_000 });
    await plan().getByText(/说明覆盖 · 库 1 \/ 11/).waitFor();
    assert.deepEqual(posts.map(p => p.action), ['preview-plan']);
    assert.equal(model.counts.size, 0);
    if (evidence) await mkdir(evidence, { recursive: true });
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 850 });
      await page.waitForFunction(() => {
        const pane = document.querySelector('.sw-evaluation').closest('.sw-pane');
        return pane.scrollWidth <= pane.clientWidth && document.documentElement.scrollWidth <= innerWidth;
      });
      if (evidence) {
        await page.setViewportSize({ width, height: 1450 });
        await plan().screenshot({ path: join(evidence, 'plan-' + width + '.png'), animations: 'disabled' });
      }
    }
    const commandUrl = new URL(api, url).href;
    await page.route(commandUrl, async route => {
      const response = await route.fetch();
      assert.equal(response.status(), 202);
      await route.fulfill({ status: 503, json: { message: '合成回执丢失' } });
    }, { times: 1 });
    await button('确认启动计划').click();
    await button('重试原计划请求').click({ timeout: 40_000 });
    await button('暂停此计划').waitFor({ timeout: 45_000 });
    const firstId = await Promise.race([first.arrived, setTimeout(45_000, null, { ref: false })]);
    assert.ok(firstId !== null);
    assert.deepEqual(posts[1], posts[2]);
    await button('暂停此计划').click();
    await plan().getByText(/暂停或中断 1/).waitFor({ timeout: 25_000 });
    first.release();
    await plan().getByText(/完成 1 \/ 2 项.*暂停或中断 1/).waitFor({ timeout: 70_000 });
    // The queued start can pause while its execution is still preparing.
    await view.getByText('B · 已暂停', { exact: true }).waitFor({ timeout: 30_000 });
    assert.deepEqual([...model.counts], [[firstId, 3]]);
    await button('安排评测').click();
    await plan().getByRole('checkbox', { name: /B ·/ }).check();
    await button('预检执行计划').click();
    await plan().getByText('请勾选要继续的执行。').waitFor({ timeout: 30_000 });
    assert.equal(await button('确认启动计划').count(), 0);
    const dbBefore = new DatabaseSync(join(runRoot, 'control.sqlite'), { readOnly: true });
    const firstRun = dbBefore.prepare('SELECT execution_id FROM sample_grades WHERE question_id = ?').get(firstId).execution_id;
    dbBefore.close();
    const scoreFile = join(runRoot, 'batches', firstRun, 'questions', String(firstId), 'score', 'results.json');
    await rename(scoreFile, scoreFile + '.hold');
    try {
      await button('刷新评测').click();
      await plan().getByText('执行或来源已变化，请刷新后重新预检。').waitFor();
      assert.equal(await plan().getByRole('checkbox', { name: /继续 B/ }).count(), 0);
    } finally { await rename(scoreFile + '.hold', scoreFile); }
    await button('刷新评测').click();
    await view.getByRole('region', { name: '策略 B', exact: true }).getByText('1 / 2', { exact: true }).waitFor();
    await button('预检执行计划').click();
    await plan().getByRole('checkbox', { name: /继续 B/ }).check({ timeout: 30_000 });
    await plan().getByText(/预计新增答题 1 题/).waitFor();
    const resumed = page.waitForResponse(r => r.url() === commandUrl && r.request().postDataJSON().action === 'confirm-plan');
    await button('确认启动计划').click();
    assert.equal((await resumed).status(), 202);
    await page.close();
    const db = new DatabaseSync(join(runRoot, 'control.sqlite'), { readOnly: true });
    try {
      for (let i = 0; i < 150 && db.prepare('SELECT COUNT(*) AS n FROM sample_grades').get().n < 2; i++) await setTimeout(250);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sample_grades').get().n, 2);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM execution_links').get().n, 2);
    } finally { db.close(); }
    page = await context.newPage();
    page.on('request', capture);
    view = await openEvaluation(page, url, false);
    await plan().getByText(/完成 1 \/ 1 项/).waitFor({ timeout: 40_000 });
    await plan().getByText('历史执行计划 · 1 份').click();
    await plan().getByText(/完成 1 \/ 2 项.*暂停或中断 1/).waitFor();
    await plan().getByText(/计划答题 2 题 · 仅补评分 0 题/).waitFor({ state: 'attached' });
    await button('安排评测').click();
    await plan().getByRole('checkbox', { name: /B ·/ }).check();
    await button('预检执行计划').click();
    await plan().getByText('没有可启动的工作。').waitFor({ timeout: 30_000 });
    assert.equal(await button('确认启动计划').count(), 0);
    assert.deepEqual([...model.counts.values()], [3, 3]);
    assert.deepEqual(model.errors, []);
    assert.equal(details.length, 0);
    assert.deepEqual(posts.map(c => c.action), ['preview-plan', 'confirm-plan', 'confirm-plan', 'pause-plan',
      'preview-plan', 'preview-plan', 'confirm-plan', 'preview-plan']);
  } catch (error) {
    t.diagnostic(await view?.innerText({ timeout: 1000 }).catch(() => 'Page closed') ?? 'Not opened');
    throw error;
  } finally {
    first.release();
    await browser.close();
    await host.stop();
  }
});
