import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { access, mkdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { KnowledgeStore, SQLiteSources } from 'dsh-semantic-core';
import { createBatch, createExecution, planDigest, readBatch, readPlan, runBatch } from '../packages/semantic-eval/src/batch.ts';
import { inspectSemantic } from '../packages/semantic-eval/src/semantic.ts';
import { instanceSummary } from '../packages/semantic-plugin/src/instance-summary.ts';
import { loadSemantic } from '../packages/semantic-eval/headless/semantic-material.ts';
import { answerContract, answerMessage, strategyPrompt } from '../packages/semantic-eval/src/model-gateway.ts';
import { birdFixture, fixtureAnswer } from './support/evaluation-fixture.mjs';
import { seedDocument } from './support/seed-document.mjs';

const card = { id: '01K00000000000000000000002', title: 'sample', summary: '统计范围', status: 'active',
  body: '按行统计\n\n## 依据\ndev.json, private evidence' };

test('C uses the workbench domain catalog and points to available tools when incomplete', async t => {
  const { directory } = await birdFixture(t);
  const store = new KnowledgeStore(join(directory, 'knowledge'));
  const { catalogRoot } = store;
  const read = () => inspectSemantic({ catalogRoot }).material.domains;
  const { domainSummary } = instanceSummary(store, new SQLiteSources(join(directory, 'source.json')));
  seedDocument(catalogRoot, 'domain', { ...card, id: '01K00000000000000000000001', status: 'deprecated', title: '旧卡' });
  assert.equal(read(), '');
  seedDocument(catalogRoot, 'domain', card);
  assert.equal(read(), domainSummary('main'));
  assert.doesNotMatch(read(), /旧卡|按行统计|private evidence/u);
  for (let i = 3; i <= 52; i++) {
    seedDocument(catalogRoot, 'domain', { ...card, id: '01K' + String(i).padStart(23, '0'), title: '卡' + i });
  }
  const catalog = read();
  assert.equal(catalog, domainSummary('main'));
  assert.match(catalog, /未列全.*list_knowledge/u);
  assert.doesNotMatch(catalog, /卡51/u);
});

test('C inspects only published definitions, protects source material and refuses an unsettled catalog', async t => {
  const { directory } = await birdFixture(t);
  const catalogRoot = join(directory, 'catalog');
  const store = new KnowledgeStore(catalogRoot);
  seedDocument(catalogRoot, 'domain', card);
  const inspect = () => inspectSemantic({ catalogRoot });
  const first = inspect();
  assert.equal(first.material.documents[0].document.body, '按行统计');
  const proposal = store.submitKnowledgeProposal({ kind: 'field', operation: 'create',
    document: { id: '01K00000000000000000000001', name: 'pending_value', semantic_type: 'identifier' },
    proposer: 'dsh-assistant', rationale: 'Private rationale', dshSessionId: 'private-session',
    evidence: [{ source: 'documentation', locator: 'dev.json' }] });
  assert.deepEqual(inspect().material, first.material);
  assert.doesNotMatch(JSON.stringify(inspect().material), /PENDING|private|dev\.json/iu);
  const changes = join(catalogRoot, 'changes');
  const hidden = join(catalogRoot, 'removed-changes');
  await rename(changes, hidden);
  assert.throws(inspect);
  await rename(hidden, changes);
  const file = join(catalogRoot, 'domain', card.id + '.yaml');
  assert.match(await readFile(file, 'utf8'), /dev\.json/);
  const description = 'A missing value is not evidence of inactivity.';
  await writeFile(file, JSON.stringify({ ...card, body: description }));
  assert.equal(inspect().material.documents[0].document.body, description);
  for (const marker of ['Evidence:', 'evidence ：']) {
    await writeFile(file, JSON.stringify({ ...card, body: '口径说明\n' + marker + ' use age > 65' }));
    assert.throws(inspect, /semantic_private/);
  }
  await writeFile(file, JSON.stringify(card));
  const change = join(catalogRoot, 'changes', proposal.id + '.yaml');
  await writeFile(change, JSON.stringify({ ...proposal, status: 'applying' }));
  assert.throws(inspect, /semantic_unsettled/);
  await mkdir(join(catalogRoot, '.write-lock'));
  assert.throws(inspect, /semantic_unsettled/);
});

test('C rejects an instance root replaced by a directory link after startup', async t => {
  const { directory } = await birdFixture(t);
  const path = join(directory, 'knowledge');
  const current = new KnowledgeStore(path);
  const other = new KnowledgeStore(join(directory, 'other-instance'));
  seedDocument(other.catalogRoot, 'domain', card);
  await rename(path, join(directory, 'previous'));
  await symlink(other.catalogRoot, path, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => inspectSemantic({ catalogRoot: current.catalogRoot }));
});

test('manual continuation can grade a later saved answer when earlier C work cannot prepare knowledge', async t => {
  const f = await birdFixture(t);
  await createBatch(f);
  const run = join(f.directory, 'batches', 'mixed-c');
  await createExecution({ run, original: f.run, batchId: basename(f.run), sourceDigest: planDigest(readPlan(f.run)),
    model: f.model, image: f.image, strategy: 'C' });
  const catalogRoot = join(f.directory, 'knowledge');
  new KnowledgeStore(catalogRoot);
  seedDocument(catalogRoot, 'domain', card);
  const prepareMaterial = async () => inspectSemantic({ catalogRoot }).material;
  await runBatch(run, async input => input.question.endsWith('37')
    ? { status: 'model_error', code: 'TIMEOUT', evidence: {} } : fixtureAnswer(input),
    { prepareMaterial, score() { throw new Error('failed scoring'); } });
  await mkdir(join(catalogRoot, '.write-lock'));
  await assert.rejects(runBatch(run, () => assert.fail('must not answer'), { prepareMaterial }), /semantic_unsettled/);
  const [first, second] = readBatch(run).items;
  assert.equal(first.attempts.length, 1);
  assert.equal(second.result.ex, 1);
  assert.deepEqual(second.attempts.map(a => a.start.kind), ['answer', 'score']);
});

test('C isolates a question from live edits and uses the new published content on the next question', async t => {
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
  const run = join(directory, 'batches', 'semantic-run');
  await createExecution({ run, original, image, model, batchId: basename(original), sourceDigest: planDigest(plan), strategy: 'C' });
  await assert.rejects(runBatch(run, fixtureAnswer), { code: 'material_mismatch' });
  const contract = answerContract(strategyPrompt('C').version);
  assert.equal(answerMessage(contract, 'Q', 'hint'), undefined);
  const seen = [];
  let last;
  const prepareMaterial = async () => (last = inspectSemantic(source, last)).material;
  const second = Promise.withResolvers();
  async function answer(input) {
    const binding = input.semantic;
    assert.equal(input.paths.length, 11);
    assert.equal(input.descriptions, undefined);
    assert.equal(input.questionEvidence, undefined);
    assert.equal(answerMessage(contract, input.question), input.question);
    const original = loadSemantic(binding);
    assert.equal(original.domains, binding.domains);
    seen.push({ binding, body: original.documents[0].document.body });
    if (seen.length === 1) {
      writeFileSync(join(source.catalogRoot, 'domain', card.id + '.yaml'), JSON.stringify({ ...card, summary: '分户范围', body: '按户统计' }));
      await second.promise;
      assert.deepEqual(loadSemantic(binding), original);
    } else second.resolve();
    return fixtureAnswer(input);
  }
  await runBatch(run, answer, { prepareMaterial, concurrency: 2 });
  assert.deepEqual(seen.map(s => s.body), ['按行统计', '按户统计']);
  assert.match(seen[0].binding.domains, /统计范围/u);
  assert.match(seen[1].binding.domains, /分户范围/u);
  assert.doesNotMatch(seen[1].binding.domains, /统计范围/u);
  assert.notEqual(seen[0].binding.sha256, seen[1].binding.sha256);
  assert.deepEqual(readBatch(run).items.map(i => i.answer.evidence.material_sha256), seen.map(s => s.binding.sha256));
  for (const s of seen) await assert.rejects(access(s.binding.file), { code: 'ENOENT' });
});
