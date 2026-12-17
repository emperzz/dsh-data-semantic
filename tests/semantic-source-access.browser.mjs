import assert from 'node:assert/strict';
import { copyFile, link, mkdir, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { zstdDecompressSync } from 'node:zlib';
import { chromium } from 'playwright';
import { hostFixture } from './support/dev-host.mjs';
import { ordersFixture } from './support/orders-fixture.mjs';
import { proposalModel } from './support/proposal-model.mjs';

const docx = join(import.meta.dirname, 'support', 'order-policy-v2.docx');
const xlsx = join(import.meta.dirname, 'support', 'order-totals.xlsx');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const paragraph = 'Section 3. Sales and support exclude test channels from valid orders.';
const resultText = (result) => typeof result.content === 'string' ? result.content
  : result.content.map(({ text }) => text).join('\n');
const outputFile = (result) => /to (?:txt|xlsx|csv) \([^)]+\): ([^\r\n]+)/u.exec(resultText(result))?.[1];
const spillFile = (result) => /Full (?:sorted|grep) result stored at: (.+)\. Use read/u.exec(resultText(result))?.[1];
const read = (file_path) => ['read', { file_path }];
const office = ['skill', { name: 'office-docx' }];
const convert = (input) => ['office_convert', { input, format: 'txt' }];

function uploadedFile(blocks) {
  const handle = blocks.map(({ text }) => text).join('\n');
  return JSON.parse(/verbatim read-only copy saved at (".+?")\. Read/u.exec(handle)[1]);
}

async function sessionLog(home, session) {
  const root = join(home, 'sessions');
  const logs = (await readdir(root, { recursive: true })).filter((path) =>
    path.includes(session) && /\.jsonl(?:\.zstd)?$/u.test(path));
  assert.equal(logs.length, 1, JSON.stringify(logs));
  const bytes = await readFile(join(root, logs[0]));
  // DSH stores the header and subsequent batches in separate Zstandard frames.
  const frames = [];
  if (logs[0].endsWith('.zstd')) {
    for (let offset = 0; offset < bytes.length;) {
      const { buffer, engine } = zstdDecompressSync(bytes.subarray(offset), { info: true });
      assert.ok(engine.bytesWritten > 0);
      frames.push(buffer);
      offset += engine.bytesWritten;
    }
  } else frames.push(bytes);
  const log = Buffer.concat(frames).toString();
  assert.ok(log.includes('tool/result') && log.includes('turn/end'), 'expected a persisted tool turn');
  return log;
}

// Only the model is scripted. DSH selects the tools, runs them and persists the conversation.
async function setup(t) {
  const { home, start } = await hostFixture(t);
  const { root, store, sources } = ordersFixture(home);
  const parent = join(await realpath(home), 'deepseek-harness');
  const workspace = join(parent, 'default-workspace');
  await mkdir(workspace, { recursive: true });
  const requests = [];
  let turn = 0, script, index, results;
  const model = await proposalModel(t, (blocks, body) => {
    const last = body.messages.flatMap(({ content }) => content).findLast(({ type }) => type === 'tool_result');
    if (index > results.length) {
      assert.equal(last?.tool_use_id, 'semantic-source-' + turn + '-' + index);
      results.push(last);
    }
    const step = script.shift();
    // A null step ends the model turn. Only the host can start the next round.
    if (step === null) return { answer: 'Continuing source check ' + turn };
    const call = typeof step === 'function' ? step(last, blocks) : step;
    if (!call) return { answer: 'Finished source check ' + turn };
    return { key: 'source-' + turn + '-' + (++index), tool: call[0], args: call[1] };
  }, undefined, undefined, (body) => requests.push(JSON.stringify(body)));
  const host = start(0, {
    SEMANTIC_CATALOG_ROOT: root, DEEPSEEK_BASE_URL: model.baseURL, DEEPSEEK_API_KEY: 'fixture',
    HOME: home, USERPROFILE: home, DSH_AGENTS_HOME: join(home, '.agents'), TMP: home, TEMP: home, TMPDIR: home,
  });
  const browser = await chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20_000);
  const button = (name) => page.getByRole('button', { name, exact: true }).last();
  const current = () => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current')).sessionId);
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
  await page.goto((await host.ready).href);
  await button('Continue').click();
  await page.getByRole('dialog', { name: 'Preview Notice' }).waitFor({ state: 'hidden' });
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.sessions.current'))?.sessionId);
  async function semantic() {
    await button('新建 Semantic').click();
    await button('Semantic').waitFor();
    return current();
  }
  async function send(prompt, steps, interact) {
    turn++;
    script = [...steps];
    index = 0;
    results = [];
    await composer.fill(prompt);
    await button('Send message').click();
    await interact?.();
    await page.getByText('Finished source check ' + turn, { exact: true }).waitFor({ timeout: 60_000 })
      .catch((cause) => { throw new Error(JSON.stringify({ turns: model.turns, errors: model.errors }), { cause }); });
    await button('Stop generating').waitFor({ state: 'hidden' });
    assert.deepEqual(model.errors, []);
    assert.ok(model.turns.every(({ declared }) => declared));
    assert.equal(results.length, index);
    return results;
  }
  return { home, parent, workspace, store, sources, requests, page, button, current, semantic, send, host };
}

test('Semantic cannot substitute an external handbook or Office source when local files fail',
  { timeout: 180_000 }, async (t) => {
    const { home, parent, workspace, store, requests, semantic, send, host } = await setup(t);
    await writeFile(join(workspace, 'terms.docx'), '');
    await writeFile(join(workspace, 'scan.png'), 'broken');
    await writeFile(join(parent, 'handbook.md'), 'OUTSIDE_MANUAL_ONLY');
    await copyFile(docx, join(parent, 'terms.docx'));
    const id = await semantic();
    const results = await send('请根据 handbook.md、scan.png 和 terms.docx 维护冻结定义。', [
      read('handbook.md'), ['read_image', { file_path: 'scan.png' }], office, convert('terms.docx'),
      ['grep', { path: './scan.png', pattern: 'broken' }], ['grep', { path: 'terms.docx', pattern: 'terms' }],
      read('../handbook.md'), convert('../terms.docx'),
      // Before the fix this receipt gave the model the path to the external document's text.
      (last) => last.is_error ? undefined : read(outputFile(last)),
    ]);
    await host.stop();
    const log = await sessionLog(home, id);
    const leaks = [];
    for (const [channel, data] of Object.entries({ results: JSON.stringify(results), requests: requests.join('\n'), log })) {
      for (const marker of ['OUTSIDE_MANUAL_ONLY', paragraph]) if (data.includes(marker)) leaks.push([channel, marker]);
    }
    assert.deepEqual(leaks, []);
    const calls = log.trim().split('\n').map((line) => JSON.parse(line)).filter(({ type }) => type === 'tool/call');
    assert.deepEqual(calls.map(({ data }) => data.name), [
      'read', 'read_image', 'skill', 'office_convert', 'grep', 'grep', 'read', 'office_convert',
    ]);
    assert.deepEqual(results.map((result) => !!result.is_error), [true, true, false, true, true, true, true, true]);
    for (const index of [0, 1, 3]) assert.doesNotMatch(resultText(results[index]), /SEMANTIC_SOURCE_DENIED/u);
    results.slice(4).forEach(denied);
    assert.deepEqual(store.list('change'), []);
  });

const denied = (result) => {
  assert.ok(result?.is_error, JSON.stringify(result)?.slice(0, 200));
  assert.match(resultText(result), /SEMANTIC_SOURCE_DENIED/u);
};
function successful(result, pattern) {
  assert.ok(result && !result.is_error, JSON.stringify(result)?.slice(0, 700));
  if (pattern) assert.match(resultText(result), pattern);
}

test('Semantic guards file, search, cwd and Office paths while Standard keeps native reads',
  { timeout: 240_000 }, async (t) => {
    const { home, workspace, parent, sources, store, page, button, current, requests, semantic, send, host } = await setup(t);
    const adjacent = join(parent, 'default-workspace-other');
    const clean = join(workspace, 'materials');
    await mkdir(adjacent);
    await mkdir(clean);
    await writeFile(join(clean, 'sample.md'), 'FIXTURE_HEAD local evidence');
    for (const dir of [parent, clean]) {
      await copyFile(docx, join(dir, 'terms.docx'));
      await copyFile(xlsx, join(dir, 'orders.xlsx'));
      await writeFile(join(dir, 'scan.png'), png);
    }
    await writeFile(join(parent, 'handbook.md'), 'FIXTURE_HEAD PARENT_ONLY');
    await writeFile(join(adjacent, 'handbook.md'), 'FIXTURE_HEAD OTHER_ONLY');
    await writeFile(join(adjacent, 'SIBLING_ONLY_NAME.md'), 'extra');
    await symlink(adjacent, join(workspace, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
    const first = await semantic();
    const { databases: [{ id }] } = await sources.list();
    const good = await send('仅查本地样例和订单数据', [
      ['working_directory', { cd: 'materials' }], read('sample.md'),
      ['glob', { pattern: '*.md' }], ['grep', { pattern: 'FIXTURE_HEAD' }],
      ['working_directory', { cd: workspace }], ['working_directory', {}],
      ['query_sqlite', { database_id: id, sql: 'SELECT count(*) FROM orders' }],
      ['get_knowledge', { kind: 'asset', id: 'sales.orders' }], office,
    ]);
    good.forEach((r) => successful(r));
    successful(good[1], /local evidence/u);
    successful(good[2], /sample\.md/u);
    successful(good[3], /local evidence/u);
    assert.equal(resultText(good[5]), workspace);
    successful(good[6], /\[3\]/u);
    successful(good[7], /sales\.orders/u);
    const media = await send('检查工作区内的图片、文档页和表格', [
      ['read_image', { file_path: 'materials/scan.png' }],
      ['office_render', { input: 'materials/terms.docx', pages: [1], dpi: 48 }],
      ['office_recalculate', { input: 'materials/orders.xlsx', format: 'xlsx' }],
      (last) => outputFile(last) && ['office_convert', { input: outputFile(last), format: 'csv' }],
      (last) => outputFile(last) && read(outputFile(last)),
    ]);
    media.forEach((r) => successful(r));
    assert.ok(media[0].content.some(({ type }) => type === 'image'));
    assert.ok(media[1].content.some(({ type }) => type === 'image'));
    successful(media[4], /120,23,143/u);
    await link(join(adjacent, 'handbook.md'), join(workspace, 'hard.md'));
    const bad = await send('缺件时停止，不扩大查找范围', [
      read('../handbook.md'), read(join(adjacent, 'handbook.md')), read('alias/handbook.md'), read('hard.md'),
      ['glob', { path: '..', pattern: '*.md' }], ['glob', { path: 'alias', pattern: '*.md' }],
      ['grep', { path: adjacent, pattern: 'FIXTURE_HEAD' }], ['grep', { path: 'alias', pattern: 'FIXTURE_HEAD' }],
      ['grep', { path: '.', pattern: 'FIXTURE_HEAD' }], ['read_image', { file_path: '../scan.png' }],
      ['office_render', { input: '../terms.docx' }], ['office_recalculate', { input: '../orders.xlsx', format: 'xlsx' }],
      convert('alias/terms.docx'), ['working_directory', { cd: '..' }], ['working_directory', { cd: 'alias' }],
    ]);
    bad.forEach(denied);
    await button('收起会话').click();
    await page.locator('.sw-native-sidebar').getByRole('button', { name: '语义工作台', exact: true }).click();
    await button('展开会话').click();
    assert.equal(await current(), first);
    const [same] = await send('仍在原目录', [read('materials/sample.md')]);
    successful(same, /local evidence/u);
    const forbidden = /PARENT_ONLY|OTHER_ONLY|SIBLING_ONLY_NAME/u;
    assert.ok(!requests.some((request) => forbidden.test(request)));
    await button('New session').click();
    await button('Standard mode').waitFor();
    const standard = await current();
    assert.notEqual(standard, first);
    const [control] = await send('Standard 对照', [read('../handbook.md')]);
    successful(control, /PARENT_ONLY/u);
    await host.stop();
    const log = await sessionLog(home, first);
    assert.ok(!forbidden.test(log));
    assert.match(log, /SEMANTIC_SOURCE_DENIED/u);
    assert.match(await sessionLog(home, standard), /PARENT_ONLY/u);
    assert.deepEqual(store.list('change'), []);
  });

test('Semantic grants one approved read and keeps upload and conversion access local to the turn',
  { timeout: 240_000 }, async (t) => {
    const { home, parent, store, page, button, requests, semantic, send, host } = await setup(t);
    const approved = join(parent, 'approved document.md');
    const neighbor = join(parent, 'adjacent.md');
    await writeFile(approved, 'APPROVED_DOCUMENT');
    await writeFile(neighbor, 'NEIGHBOR_PRIVATE');
    const first = await semantic();
    const ask = '请读取「' + approved + '」';
    const decision = (answer) => async () => {
      await page.getByText(approved, { exact: false }).first().waitFor();
      await button(answer).click();
    };
    const [granted, adjacent, directory, rejected] = await send(ask, [
      read(approved), read(neighbor), ['grep', { path: parent, pattern: 'PRIVATE' }], read(approved),
    ], async () => {
      await decision('Allow once')();
      await t.waitFor(() => assert.ok(requests.some((request) => request.includes('APPROVED_DOCUMENT'))),
        { timeout: 20_000 });
      await decision('Reject')();
    });
    successful(granted, /APPROVED_DOCUMENT/u);
    denied(adjacent);
    denied(directory);
    denied(rejected);
    const [expired] = await send('继续', [read(approved)]);
    denied(expired);

    await page.locator('#sw-conversation input[type=file]').setInputFiles(docx);
    await page.getByRole('group', { name: 'Pending attachments' }).waitFor();
    let attachment, converted;
    const upload = await send('读取上传的订单文档', [
      (_, blocks) => { attachment = uploadedFile(blocks); return office; },
      () => convert(attachment),
      (last) => { converted = outputFile(last); return converted ? read(converted) : undefined; },
      () => read(join(dirname(attachment), 'sibling.docx')),
      () => read(join(dirname(converted), 'sibling.txt')),
      () => ['glob', { path: dirname(converted), pattern: '*' }],
    ]);
    successful(upload[0]);
    successful(upload[1]);
    assert.ok(converted, resultText(upload[1]));
    successful(upload[2], /exclude test channels/u);
    upload.slice(3).forEach(denied);
    assert.ok((await readFile(converted, 'utf8')).includes(paragraph));
    const stale = [convert(attachment), read(converted)];
    (await send('上一轮的附件和转换结果「' + attachment + '」「' + converted + '」', stale)).forEach(denied);
    const explicitDoc = join(parent, 'user-selected.docx');
    await copyFile(docx, explicitDoc);
    const [conversion, body] = await send('转换「' + explicitDoc + '」', [
      convert(explicitDoc), (last) => outputFile(last) && read(outputFile(last)),
    ], () => button('Allow once').click());
    successful(conversion);
    successful(body, /exclude test channels/u);
    const second = await semantic();
    assert.notEqual(second, first);
    const start = requests.length;
    const other = await send('仅检查本轮文件', [office, ...stale, read(approved)]);
    successful(other[0]);
    other.slice(1).forEach(denied);
    assert.ok(!requests.slice(start).some((entry) => entry.includes(paragraph) || entry.includes('APPROVED_DOCUMENT')));
    assert.ok(!requests.some((entry) => entry.includes('NEIGHBOR_PRIVATE')));
    await host.stop();
    const log = await sessionLog(home, first);
    const events = log.trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(events.filter(({ type }) => type === 'approval/decided').map(({ data }) => data.outcome),
      ['allowed-once', 'rejected', 'allowed-once']);
    assert.ok(!log.includes('NEIGHBOR_PRIVATE'));
    assert.ok(log.includes(paragraph));
    const otherLog = await sessionLog(home, second);
    assert.ok(!otherLog.includes(paragraph) && !otherLog.includes('APPROVED_DOCUMENT'));
    assert.deepEqual(store.list('change'), []);
  });

test('Semantic goal rounds keep the session but drop user file grants, artifacts and sent references',
  { timeout: 180_000 }, async (t) => {
    const { home, workspace, parent, store, page, button, current, requests, semantic, send, host } = await setup(t);
    const id = await semantic();
    const external = join(parent, 'approved.md').replaceAll('\\', '/');
    await writeFile(external, 'EXTERNAL_POLICY');
    await writeFile(join(workspace, 'scope.md'), 'LOCAL_SCOPE\n'.repeat(251));
    await page.locator('#sw-conversation input[type=file]').setInputFiles(docx);
    await page.getByRole('group', { name: 'Pending attachments' }).waitFor();
    const objective = '分轮核对「' + external + '」、工作区 scope.md 和订单资产';
    let attachment, converted, matches;
    const results = await send(objective + '\n知识对象 asset: sales.orders', [
      (_, blocks) => { attachment = uploadedFile(blocks); return office; },
      () => convert(attachment),
      (last) => { converted = outputFile(last); return read(converted); },
      ['grep', { path: 'scope.md', pattern: 'LOCAL_SCOPE' }],
      (last) => { matches = spillFile(last); return read(matches); },
      read(external), ['create_goal', { objective, max_goal_rounds: 2 }], null,
      () => convert(attachment), () => read(converted), () => read(matches), read(external), read('scope.md'), null,
      ['get_knowledge', { kind: 'asset', id: 'sales.orders' }], ['get_goal', {}],
      (last) => {
        const { goal } = JSON.parse(resultText(last));
        return ['update_goal', { goal_id: goal.id, revision: goal.revision, action: 'complete' }];
      },
    ], () => button('Allow once').click());
    const [, , body, , spill, granted, created, oldUpload, oldBody, oldSpill, oldFile, local, asset, progress, done] = results;
    successful(body, /exclude test channels/u);
    successful(spill, /LOCAL_SCOPE/u);
    successful(granted, /EXTERNAL_POLICY/u);
    successful(created, /"phase":"active"/u);
    [oldUpload, oldBody, oldSpill, oldFile].forEach(denied);
    successful(local, /LOCAL_SCOPE/u);
    successful(asset, /sales\.orders/u);
    successful(progress, /"roundsStarted":2/u);
    successful(done, /"phase":"complete"/u);
    assert.ok(requests.some((request) => request.includes('引用（请核实）=asset:sales.orders')));
    const continuation = requests.find((request) => request.includes('<goal_round>'));
    assert.match(continuation.split('当前语义实例。').at(-1), /引用（请核实）=无/u);
    assert.equal(await current(), id);
    await host.stop();
    const events = (await sessionLog(home, id)).trim().split('\n').map((line) => JSON.parse(line));
    const rounds = events.filter(({ type, data }) => type === 'user/message' && data.source.kind === 'goal');
    assert.deepEqual(rounds.map(({ data }) => data.source.round), [1, 2]);
    assert.deepEqual(events.filter(({ type }) => type === 'approval/decided').map(({ data }) => data.outcome), ['allowed-once']);
    assert.deepEqual(store.list('change'), []);
  });

test('Semantic can recover only this turn’s native over-cap glob and grep results',
  { timeout: 180_000 }, async (t) => {
    const { workspace, semantic, send } = await setup(t);
    await Promise.all(Array.from({ length: 101 }, (_, i) => writeFile(join(workspace, 'entry-' + i + '.md'), 'file')));
    await writeFile(join(workspace, 'evidence.txt'), Array.from({ length: 251 }, (_, i) => 'sample-' + i).join('\n'));
    const first = await semantic();
    let listing, matches;
    const results = await send('核对当前工作区的完整清单和匹配内容', [
      ['glob', { pattern: 'entry-*.md' }],
      (last) => { listing = spillFile(last); return listing && read(listing); },
      ['grep', { path: 'evidence.txt', pattern: 'sample-' }],
      (last) => { matches = spillFile(last); return matches && ['grep', { path: matches, pattern: 'sample-250' }]; },
      () => ['glob', { path: dirname(listing), pattern: '*' }],
      () => read(join(dirname(matches), 'neighbor.txt')),
    ]);
    successful(results[0], /100 of 101/u);
    successful(results[1]);
    assert.equal(new Set(resultText(results[1]).match(/entry-\d+\.md/gu)).size, 101);
    successful(results[2], /250 of 251/u);
    successful(results[3], /sample-250/u);
    results.slice(4).forEach(denied);
    const stale = [read(listing), read(matches)];
    (await send('旧搜索结果「' + listing + '」「' + matches + '」', stale)).forEach(denied);
    assert.notEqual(await semantic(), first);
    (await send('另一会话', stale)).forEach(denied);
  });
