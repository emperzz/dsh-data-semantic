import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultSkillIds, ManagedSkills, managedSkillsRequest, registerManagedSkills } from '../packages/semantic-plugin/src/managed-skills.ts';
import { apply as registerBuildReview } from 'dsh-semantic-fullpage/build-review';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'managed-skills-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, 'skills');
  const defaults = new Map([['sample', '---\nname: 默认技能\ndescription: 测试默认\n---\nDefault body\n']]);
  return { home, dir, defaults, store: new ManagedSkills(dir, defaults) };
}

const draft = { name: '订单知识', description: '核对已发布知识', body: '# 示例\n\n完成。\n', enabled: true };

test('bundled skills use stable native names and respect disabled instance overrides', async (t) => {
  const { dir } = fixture(t);
  const defaults = new Map(defaultSkillIds.map((id) =>
    [id, readFileSync(new URL('../packages/semantic-plugin/skills/' + id + '.md', import.meta.url), 'utf8')]));
  const store = new ManagedSkills(dir, defaults);
  let provider;
  registerManagedSkills({ registerProvider(create) {
    provider = create({ signal: new AbortController().signal, invalidate() {} });
    return () => undefined;
  } }, store);
  const catalog = await provider.list({});
  const ids = [
    'asset-maintenance', 'domain-knowledge', 'source-library', 'proposal-tools',
    'source-profiling', 'field-modeling', 'maintenance', 'metric-modeling', 'build', 'review',
  ];
  assert.deepEqual(catalog.map(({ locator }) => locator).sort(), ids.sort());
  const names = new Set(catalog.map(({ name }) => name));
  for (const entry of catalog) {
    assert.equal(entry.name, 'semantic-' + entry.locator);
    const { content } = await provider.get(entry);
    for (const ref of content.match(/[a-z]+(?:-[a-z]+)+/gu) ?? []) {
      if (ref.startsWith('semantic-') || ids.includes(ref)) assert.ok(names.has(ref), entry.name + ' references ' + ref);
    }
  }
  const metric = catalog.find(({ locator }) => locator === 'metric-modeling');
  const metricGuide = (await provider.get(metric)).content;
  assert.match(metricGuide, /editing_id/u);
  assert.match(metricGuide, /正式名称.*parent_metric_ids.*partition_by.*editing_id/u);
  assert.match(metricGuide, /row.*嵌套.*十进制字符串/u);
  assert.match(metricGuide, /"function_id":"divide".*"kind":"number","value":"\+1000"/u);
  assert.match(metricGuide, /aggregate.*window.*field_id/u);
  assert.match(metricGuide, /两个不同.*\{"kind":"number","value":"\+100"\}/u);
  assert.match(metricGuide, /百分比展示.*原比率/u);
  assert.match(metricGuide, /普通问答.*只读.*明示假设.*澄清/u);
  assert.match(metricGuide, /点赞.*写入授权.*审批/u);
  assert.match(metricGuide, /必要依赖.*无需.*独立用途/u);
  assert.match(metricGuide, /复用.*已发布定义.*新增.*存疑/u);
  assert.match(metricGuide, /实质影响.*未决.*不预检或提交/u);
  const source = await provider.get(catalog.find(({ locator }) => locator === 'source-library'));
  assert.match(source.content, /SQL.*正式.*适用范围.*探索/u);
  const field = await provider.get(catalog.find(({ locator }) => locator === 'field-modeling'));
  assert.match(field.content, /新建和补充.*跳过行数、空值和取值统计/u);
  assert.match(field.content, /业务对象.*单位、口径.*表粒度、物理类型.*留给资产/u);
  assert.match(field.content, /未获证实的规则及其反面都不写.*semantic_type/u);
  assert.match(field.content, /业务用语.*aliases.*缩写.*限定/u);
  const proposal = await provider.get(catalog.find(({ locator }) => locator === 'proposal-tools'));
  assert.match(proposal.content, /正式名称.*id:正式ID.*name:正式名称.*bindings.*before/u);
  assert.match(proposal.content, /不能单独证明.*核心缺证.*自动审批[\s\S]*粒度、条件和可见结果/u);
  assert.match(proposal.content, /普通更新默认直接提交[\s\S]*创建先预检[\s\S]*已预检用引用/u);
  assert.match(proposal.content, /可混合直接更新.*read_ref.*candidate_ref.*可省略 key/u);
  assert.match(proposal.content, /明确未受理.*路径[\s\S]*回执不明.*先查/u);
  assert.match(proposal.content, /预检或直接提交前.*联合.*semantic-metric-modeling.*必要依赖/u);
  const build = catalog.find(({ locator }) => locator === 'build');
  const buildGuide = (await provider.get(build)).content;
  assert.match(buildGuide, /整体维护.*资产、字段、指标和领域卡.*证据/u);
  assert.match(buildGuide, /规划和委派前.*关注.*不列为建设目标.*零指标[\s\S]*maintain_semantic_batch/u);
  assert.match(buildGuide, /执行方核实本批[\s\S]*semantic-metric-modeling.*必要依赖/u);
  const execution = buildGuide.split('## 执行方核实本批')[1].split('\n## ')[0];
  assert.match(execution, /快照计数.*证据或答复/u);
  assert.match(execution, /逻辑含义归字段.*表内使用限制归资产.*计算归指标/u);
  assert.match(execution, /每个统计项.*再合并.*跳过查数/u);
  assert.match(execution, /反例.*粒度.*汇总/u);
  assert.match(buildGuide, /create.*field.*metric.*domain.*专项/u);
  assert.match(buildGuide, /完成 Goal 前[^。]*review_semantic_build/u);
  const review = catalog.find(({ locator }) => locator === 'review');
  assert.match(review.description, /语义知识复核.*纠错/u);
  const reviewGuide = (await provider.get(review)).content;
  assert.match(reviewGuide, /缺证就只报告.*不另补结构属性或备注/u);
  assert.match(reviewGuide, /等价修正[^。]*不重复预检或提交/u);
  assert.match(reviewGuide, /指标.*必要依赖.*冗余.*缺证/u);
  assert.match(reviewGuide, /先核必要性、依据和归属[\s\S]*未检验、缺业务依据和已有反例/u);
  assert.match(reviewGuide, /摘要.*正文.*用法/u);
  assert.match(reviewGuide, /分组.*同组.*拆分/u);
  for (const skill of [build, review, metric]) {
    const { content } = await provider.get(skill);
    for (const name of ['list_knowledge', 'expand=dependencies', 'next_cursor', 'unresolved']) assert.ok(content.includes(name));
    if (skill !== metric) assert.match(content, /expand=bindings/u);
  }
  for (const skill of [metric, build, review]) {
    const override = store.update(skill.locator, store.get(skill.locator).version, draft);
    assert.equal((await provider.get(skill, {})).content, draft.body);
    const disabled = store.update(skill.locator, override.version, { ...draft, enabled: false });
    assert.equal(await provider.get(skill, {}), undefined);
    assert.ok(!(await provider.list({})).some(({ locator }) => locator === skill.locator));
    assert.deepEqual(new ManagedSkills(dir, defaults).get(skill.locator), disabled);
  }
});

test('build review rejects general delegation, unavailable skills, partial output and cancellation', async () => {
  let tool, skill, start;
  const controller = new AbortController();
  const run = (args = { scope: '订单库' }) => tool.execute(args, {
    agent: { session: { header: { cwd: '/workspace' } } }, signal: controller.signal,
  });
  registerBuildReview({
    tools: { register(definition) { tool = definition; } },
    skills: { get: async () => skill },
    subagents: { resolveMaxDepth: () => 1, startActivation: request => start(request) },
  });
  await assert.rejects(run({ scope: '订单库', agentPreset: 'standard' }), /只能附加/u);
  await assert.rejects(run(), /未启用或不可用/u);
  skill = { name: 'semantic-review', provider: 'semantic-workbench-managed-skills', content: '自定义复核要求', invocation: { modelInvocable: true } };
  start = ({ prompt }) => {
    assert.match(prompt[0].text, /订单库[\s\S]*<skill_content name="semantic-review">[\s\S]*自定义复核要求[\s\S]*<\/skill_content>/u);
    return { result: Promise.resolve({ stopReason: 'max-tokens', output: [{ type: 'text', text: '部分发现' }] }) };
  };
  await assert.rejects(run(), /未完成.*max-tokens/u);
  start = () => ({ result: Promise.resolve({ stopReason: 'completed', output: [] }) });
  await assert.rejects(run(), /未返回报告/u);
  const pending = Promise.withResolvers();
  const published = Promise.withResolvers();
  start = () => {
    published.resolve();
    return { result: pending.promise, async dispose() { pending.resolve({ stopReason: 'aborted' }); } };
  };
  const running = run();
  await published.promise;
  controller.abort();
  await assert.rejects(running, { name: 'AbortError' });
});

test('instance files override bundled skills without startup writes', (t) => {
  const { dir, store, defaults } = fixture(t);
  const originals = ['source-profiling', 'maintenance', 'metric-modeling', 'build', 'review']
    .map((id) => store.create(id, { ...draft, enabled: false }));
  const before = readdirSync(dir).map((file) => readFileSync(join(dir, file), 'utf8'));
  const upgraded = new Map(defaults);
  for (const id of defaultSkillIds) upgraded.set(id, readFileSync(new URL('../packages/semantic-plugin/skills/' + id + '.md', import.meta.url), 'utf8'));
  const next = new ManagedSkills(dir, upgraded);
  for (const original of originals) assert.deepEqual(next.get(original.id), original);
  assert.equal(new Set(next.list().map((skill) => skill.invocationName)).size, next.list().length);
  assert.deepEqual(readdirSync(dir).map((file) => readFileSync(join(dir, file), 'utf8')), before);
  for (const original of originals) next.remove(original.id, original.version);
  const restarted = new ManagedSkills(dir, upgraded);
  for (const original of originals) assert.equal(restarted.get(original.id), undefined);
});

test('managed Markdown survives reload and guards duplicate or stale writes', (t) => {
  const { dir, store, defaults } = fixture(t);
  assert.equal(store.list()[0].id, 'sample');
  assert.throws(() => readdirSync(dir), { code: 'ENOENT' });
  const saved = store.create('custom.skill', draft);
  assert.equal(saved.body, draft.body);
  assert.match(readFileSync(join(dir, 'custom.skill.md'), 'utf8'), /^---\n/u);
  assert.throws(() => store.create('custom.skill', draft), { code: 'SKILL_EXISTS' });
  assert.throws(() => store.create('../outside', draft), { code: 'SKILL_INVALID' });
  assert.throws(() => store.create('con.foo', draft), { code: 'SKILL_INVALID' });
  assert.throws(() => store.update(saved.id, saved.version, { ...draft, description: 'first\nsecond' }), { code: 'SKILL_INVALID' });
  const edited = store.update(saved.id, saved.version, { ...draft, enabled: false, body: 'changed' });
  assert.throws(() => store.remove(saved.id, saved.version), { code: 'SKILL_STALE' });
  const restarted = new ManagedSkills(dir, defaults);
  assert.deepEqual(restarted.get(saved.id), edited);
  assert.equal(Object.hasOwn(restarted.list().find(({ id }) => id === saved.id), 'body'), false);
  restarted.remove(edited.id, edited.version);
  assert.equal(store.get(saved.id), undefined);
});

test('a deleted default stays deleted across restart, and malformed files remain removable', (t) => {
  const { dir, defaults, store } = fixture(t);
  const original = store.get('sample');
  store.update(original.id, original.version, { ...draft, body: 'override' });
  assert.equal(new ManagedSkills(dir, defaults).get('sample').body, 'override');
  store.remove('sample', store.get('sample').version);
  assert.deepEqual(new ManagedSkills(dir, defaults).list(), []);
  assert.equal(store.create('sample', draft).body, draft.body);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'bad.md'), 'not frontmatter');
  const invalid = store.list().find(({ id }) => id === 'bad');
  writeFileSync(join(dir, 'Bad Name.md'), 'noncanonical id');
  const invalidId = store.list().find(({ id }) => id === 'Bad Name');
  assert.equal(invalidId.status, 'invalid');
  store.remove(invalidId.id, invalidId.version);
  assert.equal(store.get(invalidId.id), undefined);
  assert.equal(invalid.status, 'invalid');
  assert.ok(invalid.error);
  assert.throws(() => store.update(invalid.id, invalid.version, draft), { code: 'SKILL_INVALID' });
  store.remove(invalid.id, invalid.version);
  assert.equal(store.get('bad'), undefined);
});

test('native provider advertises summaries and rereads current enabled content', async (t) => {
  const { dir, store } = fixture(t);
  let implementation;
  let revisions = 0;
  const invalidated = registerManagedSkills({ registerProvider(create) {
    implementation = create({ signal: new AbortController().signal, invalidate: () => revisions++ });
    return () => undefined;
  } }, store);
  const records = ['a.b', 'a_b', 'a-b', 'id-612e62'].map((id) => store.create(id, draft));
  const prefixedPath = join(dir, 'semantic-orders.md');
  const markdown = readFileSync(join(dir, 'a-b.md'), 'utf8');
  writeFileSync(prefixedPath, markdown);
  invalidated();
  assert.equal(revisions, 1);
  const candidates = await implementation.list({});
  assert.match(store.get('semantic-orders').error, /semantic-/u);
  assert.ok(!candidates.some(({ locator }) => locator === 'semantic-orders'));
  assert.equal(readFileSync(prefixedPath, 'utf8'), markdown);
  assert.equal(new Set(candidates.map(({ name }) => name)).size, 5);
  assert.ok(candidates.every(({ name }) => name.startsWith('semantic-')));
  assert.equal(store.create('compact', draft).invocationName, 'semantic-compact');
  const item = candidates.find(({ locator }) => locator === records[0].id);
  assert.match(item.description, /订单知识.*核对/u);
  assert.equal(Object.hasOwn(item, 'content'), false);
  assert.equal((await implementation.get(item, {})).content, draft.body);
  const updated = store.update(records[0].id, records[0].version, { ...draft, body: 'updated' });
  assert.equal((await implementation.get(item, {})).content, 'updated');
  store.update(updated.id, updated.version, { ...draft, enabled: false });
  assert.equal(await implementation.get(item, {}), undefined);
  assert.equal((await implementation.list({})).some(({ name }) => name === item.name), false);
});

test('the management endpoint separates summaries from bodies and invalidates only after a successful mutation', async (t) => {
  const { store } = fixture(t);
  let changes = 0;
  const base = 'http://localhost/api/semantic-workbench.skills';
  const request = (url = base, init) => managedSkillsRequest(new Request(url, init), store, () => changes++);
  const post = (payload) => request(base, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  });
  const create = { operation: 'create', id: 'my-skill', draft };
  assert.equal((await request(base, { method: 'POST', body: JSON.stringify(create) })).status, 415);
  assert.equal((await post({ ...create, id: '../next' })).status, 422);
  assert.equal((await post({ ...create, id: 'semantic-orders' })).status, 422);
  const response = await post(create);
  assert.equal(response.status, 201);
  const record = await response.json();
  assert.equal((await post(create)).status, 409);
  assert.equal((await post({ operation: 'update', id: record.id, version: 'wrong', draft })).status, 409);
  assert.equal(changes, 1);

  const list = await (await request()).json();
  assert.equal(Object.hasOwn(list.find(({ id }) => id === record.id), 'body'), false);
  const detail = await request(base + '?id=my-skill');
  assert.equal(detail.headers.get('cache-control'), 'no-store');
  assert.equal((await detail.json()).body, draft.body);
  assert.equal((await post({ operation: 'delete', id: record.id, version: record.version })).status, 200);
  assert.equal((await request(base + '?id=my-skill')).status, 404);
  assert.equal(changes, 2);
});

test('batch reports distinguish accepted writes, unresolved lookups, loss of verification and missing notes', async () => {
  const { BatchReceipt } = await import('../packages/semantic-fullpage/semantic-batch.mjs');
  const run = operation => {
    const receipt = new BatchReceipt();
    const result = operation((name, value, args = {}) =>
      receipt.observe({ name, arguments: args }, value ? { isError: false, value } : { isError: true }));
    return receipt.finish('child', result);
  };
  const structured = { coverage: '已查订单', reused: '', dependencies: '', unresolved: '' };
  const done = { stopReason: 'completed', structured };
  const id = '01K00000000000000000000001';
  const document = { type: 'field', id: '01K00000000000000000000002' };
  const check = { id, verified: true, read: 'ok', status: 'applied', document };
  const lookup = 'get_knowledge_change';
  const firstFailure = run(emit => {
    emit(lookup, null, { id });
    return done;
  });
  assert.deepEqual(firstFailure.changes, []);
  assert.deepEqual(firstFailure.checks, [{ id, read: 'error', verified: false }]);
  assert.equal(firstFailure.failed_calls, 1);
  const incomplete = run(emit => {
    emit(lookup, { items: [check] }, { ids: [id], view: 'verify' });
    emit(lookup, { items: [{ ...check, id: document.id }] }, { ids: [id, document.id], view: 'verify' });
    return done;
  });
  assert.equal(incomplete.unknown, 1);
  assert.equal(incomplete.needs_recheck, true);
  assert.deepEqual(incomplete.checks.map(item => [item.id, item.verified]), [[id, false], [document.id, true]]);
  const dependency = run(emit => {
    emit(lookup, { items: [{ ...check, status: 'pending', verified: false }] });
    return done;
  });
  assert.equal(dependency.needs_recheck, true);
  assert.deepEqual(dependency.changes, []);
  assert.equal(dependency.checks[0].status, 'pending');
  for (const failure of [{ items: [{ id, read: 'too_large', verified: false }] }, null]) {
    const lost = run(emit => {
      emit(lookup, { items: [check] });
      emit(lookup, failure, { ids: [id], view: 'verify' });
      return done;
    });
    assert.equal(lost.checks[0].verified, false);
    assert.equal(lost.checks[0].read, failure ? 'too_large' : 'error');
    assert.equal(lost.needs_recheck, true);
  }
  for (const replacement of [null, { items: [{ ...check, document: { type: 'field', id: 'wrong' } }] }]) {
    const changed = run(emit => {
      emit('submit_field_proposal', { id, document_id: document.id, status: 'pending' }, { operation: 'create' });
      emit(lookup, replacement, { ids: [id], view: 'verify' });
      return done;
    });
    assert.equal(changed.needs_recheck, true);
    assert.deepEqual(changed.changes[0], { id, document, operation: 'create', verified: false,
      read: replacement ? 'receipt_mismatch' : 'error' });
  }
  const interrupted = run(emit => {
    emit('submit_proposal_batch', { items: [{ changeId: id, document, status: 'automatic-applied', verification: check },
      { status: 'failed', diagnostics: [{ message: 'RAW_TEXT' }] }] });
    return { stopReason: 'max-tokens', structured, output: [{ type: 'text', text: 'RAW_TEXT' }] };
  });
  assert.equal(interrupted.failed, 1);
  assert.equal(interrupted.changes[0].verified, true);
  assert.deepEqual(interrupted.changes[0].document, document);
  assert.equal(interrupted.needs_recheck, true);
  assert.ok(!interrupted.notes && !JSON.stringify(interrupted).includes('RAW_TEXT'));
  const missing = run(() => ({ stopReason: 'completed' }));
  assert.equal(missing.needs_recheck, true);
  const reuse = run(() => ({ ...done, structured: { ...structured, reused: '订单号' } }));
  assert.equal(reuse.needs_recheck, false);
  assert.equal(reuse.coverage, 'not_assessed');
  assert.deepEqual(reuse.changes, []);
  const lostId = run(emit => {
    emit('submit_proposal_batch', { items: [{ status: 'automatic-applied', document }] });
    return done;
  });
  assert.equal(lostId.needs_recheck, true);
  assert.equal(lostId.unknown, 1);
  const missingRows = run(emit => {
    emit('submit_proposal_batch', { items: [] }, { entries: [{ key: 'payment' }] });
    return done;
  });
  assert.equal(missingRows.unknown, 1);
  assert.equal(missingRows.needs_recheck, true);
  const unchecked = run(emit => {
    emit('submit_field_proposal', { id, status: 'applied', document_id: document.id }, { operation: 'update' });
    return done;
  });
  assert.equal(unchecked.needs_recheck, true);
  assert.equal(unchecked.changes[0].verified, false);
  const partial = run(emit => {
    emit('submit_asset_proposal', { status: 'automatic-applied', id, asset_id: 'sales.orders',
      verification: { ...check, approved: [{ type: 'asset', id: 'sales.orders' }, document] } });
    return done;
  });
  assert.equal(partial.needs_recheck, false);
  assert.deepEqual(partial.changes[0].members, [document]);
  const large = run(emit => {
    emit(lookup, { items: Array.from({ length: 51 }, (_, i) => ({ ...check, id: String(i).padStart(26, '0'),
      document: { type: 'asset', id: 'a'.repeat(8000) } })) });
    return done;
  });
  assert.equal(large.truncated, true);
  assert.equal(large.needs_recheck, true);
  assert.ok(large.checks.length && Buffer.byteLength(JSON.stringify(large)) <= 8192);
  const ids = Array.from({ length: 50 }, (_, i) => String(i).padStart(26, '0'));
  const many = run(emit => {
    emit('submit_proposal_batch', { items: ids.map(changeId => ({ changeId, status: 'pending',
      document: { type: 'asset', id: 'sales.' + 'a'.repeat(150) + changeId } })) });
    return done;
  });
  assert.deepEqual(many.changes.map(item => item.id), ids);
  assert.ok(many.details_omitted && !many.truncated && many.needs_recheck);
  assert.ok(Buffer.byteLength(JSON.stringify(many)) <= 8192);
  const verified = run(emit => {
    emit('submit_proposal_batch', { items: ids.map(changeId => ({
      changeId, operation: 'update', document: { type: 'field', id: changeId },
      status: 'automatic-applied', verification: { ...check, id: changeId },
    })) });
    return done;
  });
  assert.deepEqual(verified.changes.map(item => item.id), ids);
  assert.ok(verified.changes.every(item => item.verified && item.status === 'applied'));
  assert.ok(verified.details_omitted && !verified.truncated && !verified.needs_recheck);
  assert.ok(Buffer.byteLength(JSON.stringify(verified)) <= 8192);
});
