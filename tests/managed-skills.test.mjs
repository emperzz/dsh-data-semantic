import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultSkillIds, ManagedSkills, managedSkillsRequest, registerManagedSkills } from '../packages/semantic-plugin/src/managed-skills.ts';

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
      if (['semantic-builder', 'semantic-reviewer'].includes(ref)) continue;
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
  assert.match(metricGuide, /只出现一次.*没有结果列.*不能.*跳过/u);
  assert.match(metricGuide, /订单数.*去重.*平均.*耗时.*固定条件.*临时/u);
  assert.match(metricGuide, /点赞.*写入授权.*审批/u);
  assert.match(metricGuide, /必要依赖.*无需.*独立用途/u);
  assert.match(metricGuide, /复用.*已发布定义.*新增.*存疑/u);
  assert.match(metricGuide, /实质影响.*未决.*不预检或提交/u);
  const source = await provider.get(catalog.find(({ locator }) => locator === 'source-library'));
  assert.match(source.content, /SQL.*正式.*适用范围.*探索.*明确的业务定义.*独立采信/u);
  assert.match(source.content, /反例.*不能.*规则失效.*确认.*实际差异/u);
  const profiling = await provider.get(catalog.find(({ locator }) => locator === 'source-profiling'));
  assert.match(profiling.content, /改变决定.*证据.*数据能回答.*跳过 query_sqlite/u);
  assert.match(profiling.content, /一个反例.*不查.*总量/u);
  const field = await provider.get(catalog.find(({ locator }) => locator === 'field-modeling'));
  assert.match(field.content, /新建和补充.*跳过行数、空值和取值统计/u);
  assert.match(field.content, /业务对象.*单位、口径.*表粒度、物理类型.*留给资产/u);
  assert.match(field.content, /未获证实的规则及其反面都不写.*semantic_type/u);
  assert.match(field.content, /业务用语.*aliases.*缩写.*限定/u);
  assert.match(field.content, /映射.*完整合法值域.*不证明封闭.*text.*不声称开放/u);
  assert.match(field.content, /name.*描述.*枚举.*残留冲突.*端点取等/u);
  const proposal = await provider.get(catalog.find(({ locator }) => locator === 'proposal-tools'));
  assert.match(proposal.content, /正式名称.*id:正式ID.*name:正式名称.*bindings.*before/u);
  assert.match(proposal.content, /不能单独证明.*核心缺证.*自动审批[\s\S]*粒度、条件和可见结果/u);
  assert.match(proposal.content, /普通更新默认直接提交[\s\S]*创建先预检[\s\S]*已预检用引用/u);
  assert.match(proposal.content, /可混合直接更新.*read_ref.*candidate_ref.*预检每项必填 key.*默认省略 key.*匹配原项/u);
  assert.match(proposal.content, /删除失效知识.*条件式授权.*保留原定义.*referenced_by.*迁移资产列、指标.*核实已发布/u);
  assert.match(proposal.content, /删除 asset.*仅用 submit_proposal_batch.*operation=delete.*read_ref.*非空 evidence/u);
  assert.match(proposal.content, /明确未受理.*路径[\s\S]*回执不明.*先查/u);
  assert.match(proposal.content, /预检或直接提交前.*联合.*semantic-metric-modeling.*必要依赖/u);
  assert.match(proposal.content, /默认省略 include_candidate.*规范化全文/u);
  assert.match(proposal.content, /match.*revised.*later.*unverified.*id 单查/u);
  const build = catalog.find(({ locator }) => locator === 'build');
  const buildGuide = (await provider.get(build)).content;
  assert.match(buildGuide, /整体维护.*资产、字段、指标和领域卡.*证据/u);
  assert.match(buildGuide, /规划和委派前.*关注.*不列为建设目标[\s\S]*send_message/u);
  assert.match(buildGuide, /从.*材料.*口径.*复用.*待审.*受阻.*不新增指标/u);
  assert.match(build.description, /主会话.*交付验收/u);
  assert.match(buildGuide, /执行方按任务自选技能.*不传技能正文/u);
  assert.match(buildGuide, /逻辑含义归字段.*表内差异归资产.*计算归指标/u);
  assert.match(buildGuide, /semantic-metric-modeling.*必要依赖.*改变判断.*反例.*汇总粒度.*快照计数.*证据或答复/u);
  assert.match(buildGuide, /create.*field.*metric.*domain.*专项/u);
  assert.match(buildGuide, /view=ids.*共享对象.*updates.*授权.*完整定义/u);
  assert.match(buildGuide, /完成 Goal 前[^。]*semantic-reviewer/u);
  assert.match(buildGuide, /sources.*库名.*snapshot_id.*不要传父会话短 ID/u);
  const review = catalog.find(({ locator }) => locator === 'review');
  assert.match(review.description, /语义知识复核.*纠错/u);
  const reviewGuide = (await provider.get(review)).content;
  assert.match(reviewGuide, /view=review.*basis=proposal.*approval_edits/u);
  assert.match(reviewGuide, /缺证就只报告.*不另补结构属性或备注/u);
  assert.match(reviewGuide, /只读复核不提交删除.*按变更 ID 核实批准、前像及现状/u);
  assert.match(reviewGuide, /等价修正[^。]*不重复预检或提交/u);
  assert.match(reviewGuide, /指标.*必要依赖.*冗余.*缺证/u);
  assert.match(reviewGuide, /从.*材料.*反查.*没有.*变更/u);
  assert.match(reviewGuide, /反例.*名称.*筛选.*分母/u);
  assert.match(reviewGuide, /先核必要性、依据和归属[\s\S]*未检验、缺业务依据和已有反例/u);
  assert.match(reviewGuide, /摘要.*正文.*用法/u);
  assert.match(reviewGuide, /分组.*同组.*拆分/u);
  assert.match(reviewGuide, /全部现值.*不能排除.*描述.*enum_values/u);
  assert.match(reviewGuide, /端点.*取等.*重叠.*快照极值/u);
  for (const skill of [build, review, metric]) {
    const { content } = await provider.get(skill);
    for (const name of ['list_knowledge', 'expand=references', 'expand=referenced_by', 'recursive=true', 'view=full', 'next_cursor', 'unresolved']) assert.ok(content.includes(name));
    assert.match(content, /摘要/u);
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
