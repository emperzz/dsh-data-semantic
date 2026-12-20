import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { KnowledgeStore } from 'dsh-semantic-core';
import { createBatch, createExecution, planDigest, readBatch, readPlan, regradeBatch, runBatch } from '../packages/semantic-eval/src/batch.ts';
import { inspectSemantic, publishSemantic } from '../packages/semantic-eval/src/semantic.ts';
import { materialBinding } from '../packages/semantic-eval/src/material.ts';
import { answerContract, answerMessage, strategyPrompt } from '../packages/semantic-eval/src/model-gateway.ts';
import { projectReport } from '../packages/semantic-eval/src/report.ts';
import { accessLabel, dimensions } from '../packages/semantic-fullpage/src/evaluation-groups.ts';
import { birdFixture, fixtureAnswer } from './support/bird-evaluation-fixture.mjs';
import { seedDocument } from './support/seed-document.mjs';

const card = { id: '01K00000000000000000000002', title: 'sample', summary: '统计范围', status: 'active',
  body: '按行统计\n\n## 依据\ndev.json, private evidence' };

test('D inspects only published definitions, protects source material and refuses an unsettled catalog', async t => {
  const { directory } = await birdFixture(t);
  const catalogRoot = join(directory, 'catalog');
  const store = new KnowledgeStore(catalogRoot);
  seedDocument(catalogRoot, 'domain', card);
  const inspect = () => inspectSemantic({ catalogRoot }, []);
  const first = inspect();
  assert.equal(first.material[0].document.body, '按行统计');
  const proposal = store.submitKnowledgeProposal({ kind: 'field', operation: 'create',
    document: { id: '01K00000000000000000000001', name: 'pending_value', semantic_type: 'identifier' },
    proposer: 'dsh-assistant', rationale: 'Private rationale', dshSessionId: 'private-session',
    evidence: [{ source: 'documentation', locator: 'dev.json' }] });
  assert.equal(inspect().preview.version, first.preview.version);
  assert.doesNotMatch(JSON.stringify(inspect().material), /PENDING|private|dev\.json/iu);
  const changes = join(catalogRoot, 'changes');
  const hidden = join(catalogRoot, 'removed-changes');
  await rename(changes, hidden);
  assert.throws(inspect);
  await rename(hidden, changes);
  const file = join(catalogRoot, 'domain', card.id + '.yaml');
  assert.match(await readFile(file, 'utf8'), /dev\.json/);
  await writeFile(file, JSON.stringify({ ...card, body: '口径说明\nEvidence: use age > 65' }));
  assert.throws(inspect, /semantic_private/);
  await writeFile(file, JSON.stringify(card));
  const change = join(catalogRoot, 'changes', proposal.id + '.yaml');
  await writeFile(change, JSON.stringify({ ...proposal, status: 'applying' }));
  assert.throws(inspect, /semantic_unsettled/);
  await mkdir(join(catalogRoot, '.write-lock'));
  assert.throws(inspect, /semantic_unsettled/);
});

test('D rejects an instance root replaced by a directory link after startup', async t => {
  const { directory } = await birdFixture(t);
  const path = join(directory, 'knowledge');
  const current = new KnowledgeStore(path);
  const other = new KnowledgeStore(join(directory, 'other-instance'));
  seedDocument(other.catalogRoot, 'domain', card);
  await rename(path, join(directory, 'previous'));
  await symlink(other.catalogRoot, path, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => inspectSemantic({ catalogRoot: current.catalogRoot }, []));
});

test('D binds the same knowledge for different target databases and blocks corrupted material before any new answer', async t => {
  const f = await birdFixture(t);
  const { directory, run: original, model, image } = f;
  const questions = JSON.parse(await readFile(f.dataset, 'utf8'));
  questions[1].db_id = 'db1';
  await writeFile(f.dataset, JSON.stringify(questions));
  await createBatch(f);
  const plan = readPlan(original);
  const source = { catalogRoot: join(directory, 'knowledge') };
  new KnowledgeStore(source.catalogRoot);
  seedDocument(source.catalogRoot, 'domain', card);
  const { preview } = inspectSemantic(source, plan.snapshot);
  const binding = publishSemantic(directory, source, plan.snapshot, preview.version);
  assert.throws(() => materialBinding('semantic', directory, [], binding.version));
  assert.throws(() => materialBinding('descriptions', directory, plan.snapshot, binding.version));
  const run = join(directory, 'batches', 'semantic-run');
  const execute = materialVersion => createExecution({ run, original, image, model, batchId: basename(original),
    sourceDigest: planDigest(plan), strategy: 'D', materialVersion });
  await assert.rejects(execute(undefined), { code: 'runtime_mismatch' });
  await execute(binding.version);
  const contract = answerContract(strategyPrompt('D').version);
  assert.equal(answerMessage(contract, 'Q', 'hint'), undefined);
  const seen = [];
  async function answer(input) {
    seen.push(input.question);
    assert.equal(input.paths.length, 11);
    assert.deepEqual(input.semantic, binding);
    assert.equal(input.descriptions, undefined);
    assert.equal(input.questionEvidence, undefined);
    assert.equal(answerMessage(contract, input.question), input.question);
    return fixtureAnswer(input);
  }
  await runBatch(run, answer, { limit: 1 });
  const bytes = await readFile(binding.file);
  await chmod(binding.file, 0o600);
  await writeFile(binding.file, '{}');
  await assert.rejects(runBatch(run, answer), { code: 'material_mismatch' });
  assert.deepEqual(seen, [questions[0].question]);
  await regradeBatch(run, join(directory, 'regraded'));
  await writeFile(binding.file, bytes);
  await runBatch(run, answer);
  assert.deepEqual(seen, questions.map(q => q.question));
  const { items: [item] } = readBatch(run);
  const version = binding.version;
  const hit = (name, result, delivered = true) => ({ name, call_id: name, status: 'completed', delivered,
    arguments: name === 'get_knowledge' ? { kind: 'domain', ids: [card.id] } : { kind: 'domain', query: 'sample' },
    semantic: JSON.stringify({ version, result }) });
  const lookup = hit('search_knowledge', { matches: [{ kind: 'domain', id: card.id, name: card.title }] });
  const full = hit('get_knowledge', { kind: 'domain', items: [{ status: 'ok', id: card.id, document: card }] });
  const row = (...calls) => ({ ...item, answer: { ...item.answer, evidence: { material_version: version, tool_calls: calls } } });
  const report = projectReport([row(lookup), row(lookup, full), row({ ...full, delivered: false }),
    row(hit('search_knowledge', { matches: [] })), row(hit('get_knowledge', { kind: 'domain', items: [{}] })),
    row({ ...full, arguments: { kind: 'domain', ids: ['different'] } }), row()], plan.snapshot, version, true);
  assert.equal(report.descriptions, undefined);
  assert.equal(report.semantic.read, 2);
  assert.equal(report.semantic.full, 1);
  assert.deepEqual(report.rows.map(accessLabel), ['命中知识候选', '已读取完整定义', '知识命中未确认送达',
    '调用无有效知识', '查阅未知', '查阅未知', '未调用知识工具']);
  assert.equal(dimensions({ left: 'B', right: 'D' }).access, 'D 知识查阅');
});
