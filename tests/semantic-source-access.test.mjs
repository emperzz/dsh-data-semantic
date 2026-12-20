import assert from 'node:assert/strict';
import { link, mkdir, realpath, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local';
import { LocalSpillStore } from '@deepseek-ai/dsh-spill-local';
import { apply } from 'dsh-semantic-fullpage/semantic-source-access';
import { hostFixture } from './support/dev-host.mjs';

const allow = async () => ({ kind: 'allow' });
const user = (...content) => ({ source: { kind: 'user' }, content });
const text = (text) => ({ type: 'text', text });

// Drive the preset hooks independently to cover abort, stale dispatch and
// missing services. Use the locked DSH filesystem for actual resolution.
async function fixture(t, config) {
  const { home } = await hostFixture(t);
  const root = await realpath(home);
  const workspace = join(root, 'workspace');
  const outside = join(root, 'external');
  const uploads = join(root, 'uploads');
  const outputs = join(root, 'outputs');
  for (const dir of [workspace, outside, uploads, outputs]) await mkdir(dir);
  const cordis = new Context();
  t.after(() => cordis.fiber.dispose());
  await cordis.plugin(LocalFileSystem, { cwd: workspace }).await();
  await cordis.plugin(LocalSpillStore, { root: join(root, 'spills'), cleanupPeriodDays: 0 }).await();
  const events = new Map();
  let guard;
  const services = {
    spillStore: cordis.get('spillStore'),
    attachments: { root: uploads, fileHostPath: () => join(uploads, 'file.md'), imageHostPath: () => join(uploads, 'image') },
    officeKit: { outputDirectory: outputs },
  };
  const agent = { session: { header: { cwd: workspace, id: 'semantic-test' }, cwd: workspace } };
  const local = new Map();
  apply({
    tools: { guard(callback) { guard = callback; } },
    on(name, callback) { events.set(name, callback); },
    root: { get: (name) => services[name] },
    provide(name, service) { local.set(name, service); },
    get(name) { return local.get(name) ?? services[name]; },
    fs: cordis.get('fs'),
    agents: { turnBoundaryOf: (session) => session.boundary },
    workingDirectory: { get: (session) => session.cwd },
  }, config);
  const controller = new AbortController();
  const { signal } = controller;
  async function enter(turn, ...messages) {
    agent.session.boundary = { openTurnStartSeq: turn, lastTurn: turn };
    await events.get('agent/pre-step')({ agent, turn, signal, messages }, async () => ({ kind: 'enter', messages }));
  }
  const exec = (name, args) => ({ agent, signal, name, arguments: args, callId: 'same-call-id' });
  const pre = (call, next = allow) => events.get('tools/pre-execute')(call, next);
  const complete = (call, result) => events.get('tools/result')(call, result);
  const spill = (call, sessionId = agent.session.header.id) => events.get('tools/post-execute')(
    call, { isError: false }, () => local.get('spillStore').saveText({
      owner: { sessionId }, source: { kind: 'tool', callId: call.callId, toolName: call.name, label: 'result' },
      suggestedName: 'matches.txt', content: 'synthetic result',
    }));
  async function permitted(call) {
    return (await pre(call)).kind === 'allow' && !guard(call);
  }
  const read = (file_path) => exec('read', { file_path });
  return { workspace, outside, uploads, outputs, agent, services, guard, controller, enter, exec, pre, complete, spill, permitted, read };
}

test('Semantic requires a live checked invocation and preserves DSH denials', async (t) => {
  const { agent, enter, exec, guard, pre, read, permitted, workspace, controller } = await fixture(t);
  const call = read('known.md');
  assert.equal(await permitted(call), false);
  assert.equal(await permitted(exec('query_sqlite', {})), true);
  await enter(1);
  await writeFile(join(workspace, 'known.md'), 'local');
  assert.equal(await permitted(call), true);
  assert.ok(guard(read('known.md')), 'a matching call ID is not a checked invocation');
  const other = read('known.md');
  const refusal = { kind: 'deny', reason: 'another DSH policy' };
  assert.equal(await pre(other, () => refusal), refusal);
  assert.ok(guard(other));
  agent.session.boundary.openTurnStartSeq = null;
  assert.ok(guard(call));
  await enter(2);
  assert.ok(guard(call));
  const fresh = read('known.md');
  assert.equal(await permitted(fresh), true);
  agent.session.cwd = join(workspace, 'subdir');
  assert.ok(guard(fresh));
  agent.session.cwd = workspace;
  controller.abort();
  assert.ok(guard(fresh));
  assert.equal(await permitted(read('known.md')), false);
});

test('only the user-named external file can prompt, and only a host grant permits one call', async (t) => {
  const { workspace, outside, services, enter, exec, permitted, read } = await fixture(t);
  const file = join(outside, 'report');
  const neighbor = file + '.md';
  await writeFile(file, 'private');
  await writeFile(neighbor, 'nominated');
  await enter(1, user(text('核对「' + neighbor + '」')));
  assert.equal(await permitted(read(neighbor)), false);
  services.approval = { request: async () => 'allowed-once' };
  assert.equal(await permitted(read(file)), false, 'a filename prefix is not the nominated file');
  assert.equal(await permitted(exec('grep', { path: neighbor, pattern: 'any' })), false);
  assert.equal(await permitted(exec('working_directory', { cd: outside })), false);
  assert.equal(await permitted(read(neighbor)), true);
  const slashPath = neighbor.replaceAll('\\', '/');
  await enter(1, user(text('核对 `' + slashPath + '`')));
  assert.equal(await permitted(read(slashPath)), true, 'literal absolute paths in Markdown');
  for (const answer of ['rejected', 'cancelled', 'unavailable', 'allow']) {
    services.approval.request = async () => answer;
    assert.equal(await permitted(read(neighbor)), false);
  }
  services.approval.request = async () => 'allowed-once';
  await enter(2, { source: { kind: 'runtime-context' }, content: [text(neighbor)] });
  assert.equal(await permitted(exec('read', { file_path: neighbor, approved: true })), false);
  await enter(3, user(text('核对 ' + neighbor)));
  await link(neighbor, join(workspace, 'alias.md'));
  assert.equal(await permitted(read(neighbor)), false, 'hard link');
  assert.equal(await permitted(read('alias.md')), false);
  await symlink(outside, join(workspace, 'ref'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(await permitted(read('ref/report')), false);
  for (const value of ['~', '~/file', '\\\\host\\share\\file', '\0', undefined, 10]) {
    assert.equal(await permitted(read(value)), false);
  }
});

test('a review handoff cannot nominate external files for approval even as a user message', async (t) => {
  const { outside, services, enter, permitted, read } = await fixture(t, { workspaceOnly: true });
  const file = join(outside, 'policy.md');
  await writeFile(file, 'private');
  const request = t.mock.fn(async () => 'allowed-once');
  services.approval = { request };
  await enter(1, user(text('核对「' + file + '」')));
  assert.equal(await permitted(read(file)), false);
  assert.equal(request.mock.callCount(), 0);
});

test('attachment and output grants expire on replacement, retry and loss of the original agent', async (t) => {
  const { uploads, outputs, workspace, services, enter, exec, complete, permitted, read } = await fixture(t);
  const file = join(uploads, 'file.md');
  const image = join(uploads, 'image');
  const result = join(outputs, 'receipt.txt');
  await writeFile(file, 'original');
  await writeFile(image, 'png');
  await writeFile(result, 'converted');
  await writeFile(join(workspace, 'table.xlsx'), 'sheet');
  const block = { type: 'file', attachment: { bytes: 8 } };
  const picture = { type: 'image', attachment: { bytes: 3 } };
  services.approval = { request: async () => 'allowed-once' };
  await enter(1, user(text(file + '\n' + result)));
  assert.equal(await permitted(read(file)), false);
  assert.equal(await permitted(read(result)), false);
  await enter(2, user(block));
  assert.equal(await permitted(read(file)), true);
  await rename(file, join(uploads, 'old'));
  await writeFile(file, 'replaced');
  assert.equal(await permitted(read(file)), false);
  const tool = exec('office_recalculate', { input: 'table.xlsx' });
  assert.equal(await permitted(tool), true);
  const value = { operation: 'recalculate', file: result, bytes: 9 };
  complete(tool, { isError: true, value });
  assert.equal(await permitted(read(result)), false);
  complete(exec('office_recalculate', tool.arguments), { isError: false, value });
  assert.equal(await permitted(read(result)), false);
  complete(tool, { isError: false, value });
  assert.equal(await permitted(read(result)), true);
  await unlink(result);
  assert.equal(await permitted(read(result)), false);
  await enter(3, user(block, picture));
  assert.equal(await permitted(read(file)), true);
  assert.equal(await permitted(exec('read_image', { file_path: image })), true);
  await enter(4, { source: { kind: 'retry' }, content: [block, picture] });
  assert.equal(await permitted(read(file)), false);
  assert.equal(await permitted(read(image)), false);
  await enter(5, user(block));
  const other = read(file);
  other.agent = { ...other.agent };
  assert.equal(await permitted(other), false);
});

test('a missing provider or unreadable store does not break unrelated Semantic work', async (t) => {
  const { services, enter, outside, permitted, read, exec } = await fixture(t);
  const invalid = join(outside, 'not-a-directory');
  await writeFile(invalid, 'fixture');
  services.officeKit.outputDirectory = join(invalid, 'outputs');
  delete services.attachments;
  await enter(1, user(text('仅查已发布知识')));
  assert.equal(await permitted(exec('get_knowledge', {})), true);
  assert.equal(await permitted(read(join(invalid, 'outputs', 'sample'))), false);
});

test('a failed binary does not become a direct grep target in the same turn', async (t) => {
  const { workspace, enter, exec, permitted, complete } = await fixture(t);
  for (const name of ['scan.png', 'empty.docx', 'other.md']) await writeFile(join(workspace, name), 'test');
  await enter(1);
  const grep = (path) => exec('grep', { path, pattern: 'test' });
  for (const file of ['scan.png', 'empty.docx', 'other.md']) {
    const call = file.endsWith('.docx') ? exec('office_convert', { input: file, format: 'txt' })
      : exec('read_image', { file_path: file });
    assert.equal(await permitted(call), true);
    complete(call, { isError: true });
  }
  assert.equal(await permitted(grep('./scan.png')), false);
  assert.equal(await permitted(grep(join(workspace, 'empty.docx'))), false);
  assert.equal(await permitted(grep('other.md')), true);
  assert.equal(await permitted(exec('read_image', { file_path: 'scan.png' })), true);
  await enter(2);
  assert.equal(await permitted(grep('scan.png')), true);
});

test('an old external cwd permits only an absolute return to the verified original workspace', async (t) => {
  const { workspace, outside, agent, enter, exec, permitted, read } = await fixture(t);
  await mkdir(join(workspace, 'inner'));
  await writeFile(join(workspace, 'ok.md'), 'local');
  await enter(1);
  agent.session.cwd = outside;
  const cd = (path) => exec('working_directory', { cd: path });
  assert.equal(await permitted(read(join(workspace, 'ok.md'))), false);
  assert.equal(await permitted(exec('glob', { pattern: '*' })), false);
  assert.equal(await permitted(cd('../workspace')), false);
  assert.equal(await permitted(cd(join(workspace, 'inner'))), false);
  assert.equal(await permitted(cd(workspace)), true);
  await rename(workspace, workspace + '-moved');
  await symlink(outside, workspace, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(await permitted(cd(workspace)), false);
});

test('directory grep stops before dispatch on a spent metadata budget or caller cancellation', async (t) => {
  const { workspace, enter, exec, pre, guard, permitted, read } = await fixture(t);
  await writeFile(join(workspace, 'ok.md'), 'local');
  await enter(1);
  const grep = () => exec('grep', { path: '.', pattern: 'local' });
  const timed = grep();
  const timer = t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort(new DOMException('timeout', 'TimeoutError')));
  const decision = await pre(timed);
  timer.mock.restore();
  assert.equal(decision.kind, 'deny');
  assert.match(decision.reason, /更小目录/u);
  assert.ok(guard(timed));
  const cancelled = { ...grep(), signal: AbortSignal.abort() };
  assert.equal((await pre(cancelled)).kind, 'cancel');
  assert.ok(guard(cancelled));
  assert.equal(await permitted(read('ok.md')), true);
  assert.equal(await permitted(grep()), true);
});

test('search receipts follow the successful execution, not duplicate IDs or result text', async (t) => {
  const { enter, exec, permitted, complete, spill, read, services } = await fixture(t);
  await enter(1);
  const search = () => exec('glob', { pattern: '*' });
  const a = search(), b = search(), c = search();
  for (const call of [a, b, c]) assert.equal(await permitted(call), true);
  const [ok, refused, foreign] = await Promise.all([spill(a), spill(b), spill(c, 'another-session')]);
  complete(a, { isError: false, content: [{ type: 'text', text: 'Full sorted result stored at: ' + foreign.locator }] });
  complete(b, { isError: true });
  complete(c, { isError: false });
  assert.equal(await permitted(read(ok.locator)), true);
  assert.equal(await permitted(exec('grep', { path: ok.locator, pattern: 'test' })), true);
  assert.equal(await permitted(exec('read_image', { file_path: ok.locator })), false);
  assert.equal(await permitted(read(refused.locator)), false);
  assert.equal(await permitted(read(foreign.locator)), false);
  await writeFile(ok.locator, 'changed');
  assert.equal(await permitted(read(ok.locator)), false);
  await enter(2, user(text(refused.locator)));
  services.approval = { request: async () => 'allowed-once' };
  assert.equal(await permitted(read(refused.locator)), false);
});
