import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { zstdDecompressSync } from 'node:zlib';
import { Context } from '@deepseek-ai/cordis';
import * as jsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import { KnowledgeStore, SQLiteSources, validateCatalog } from 'dsh-semantic-core';
import { datasetDigest, inspectRoundSource, planDigest, readBatch, verifyBatchSnapshot, verifySourceInventory } from '../packages/semantic-eval/src/batch.ts';
import { candidateDatabases, publishSharedSnapshot } from '../packages/semantic-eval/src/snapshot.ts';
import { evaluationSourceScope } from '../packages/semantic-plugin/src/evaluation-access.ts';
import { managedDataset } from '../packages/semantic-plugin/src/evaluation-datasets.ts';
import { checkLocalPath, marker, workspace } from '../packages/semantic-plugin/src/evaluation-environment.ts';
import { evaluationSchema, hasCurrentEvaluationSchema } from '../packages/semantic-plugin/src/evaluation-schema.ts';
import { configureDocuments, documentsAuthorized } from '../packages/semantic-plugin/src/maintenance-documents.ts';

// This importer accepts only the reviewed snapshot in this commit.
const sha256 = '6cd685fca032133ce6cbc6b65a989877ff49d1071fbac9082a175a47be7dda4b';
const dataset = process.argv[2] ?? 'kaggledbqa';
assert(process.argv.length <= 3 && ['kaggledbqa', 'bird-dev'].includes(dataset), '用法 node handoff/restore.mjs [kaggledbqa|bird-dev]');
const root = join(realpathSync.native(dirname(import.meta.dirname)), '.semantic-evaluations');
const home = join(root, dataset);
const run = join(home, 'semantic-eval');

function save(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value) + '\n', { flag: 'wx' });
}

async function restoreSessions({ workspace: storage, sessions }) {
  const active = storage.tables.workspaces[storage.global.defaultWorkspaceId];
  active.path = join(home, workspace);
  const archived = new Set(storage.global.archivedSessionIds);
  const ctx = new Context();
  try {
    await ctx.plugin(jsonl, { root: join(home, 'sessions') }).await();
    for (const [{ type, ...header }, ...events] of sessions) {
      assert.equal(type, 'session');
      if (header.origin === 'subagent') {
        assert(active.sessionIds.includes(header.parentSession) && !archived.has(header.id));
      } else {
        assert(archived.has(header.id) || active.sessionIds.includes(header.id));
      }
      const cwd = archived.has(header.id) ? join(home, 'semantic-eval-replay') : active.path;
      const handle = await ctx.sessionPersistence.create({ ...header, cwd });
      try { await handle.append(events); } finally { await handle.close(); }
    }
  } finally { await ctx.fiber.dispose(); }
  save(join(home, 'storages/workspace.json'), storage);
}

function restoreKnowledge(knowledge) {
  const catalog = join(home, 'knowledge');
  for (const [path, text] of knowledge) {
    assert(/^(?:(?:assets|fields|metrics|domain|changes)\/[\w.-]+\.yaml|\.proposal-batches\/[a-f0-9]{64}\.json)$/u.test(path));
    const file = join(catalog, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text, { flag: 'wx' });
  }
  const report = validateCatalog(catalog);
  assert(report.ok, JSON.stringify(report.diagnostics));
  const store = new KnowledgeStore(catalog);
  assert.equal(store.getAutoReviewPolicy().enabled, false);
  const batches = store.listProposalBatches();
  assert.equal(report.total + batches.length, knowledge.length);
  console.log('已发布知识', report.total - report.counts.change, '变更', report.counts.change, '提案批次', batches.length);
}

function restoreControl(control) {
  const db = new DatabaseSync(join(run, 'control.sqlite'));
  try {
    db.exec('PRAGMA foreign_keys=ON; BEGIN;' + evaluationSchema);
    // Use local DDL and retain insertion order (round and allocation queries use rowid).
    for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY rowid").all()) {
      if (name === 'previews' || name === 'containers') continue;
      const columns = db.prepare('SELECT * FROM ' + name).columns().map(c => c.name);
      const insert = db.prepare('INSERT INTO ' + name + ' VALUES (' + columns.map(() => '?').join(',') + ')');
      for (const row of control[name]) insert.run(...columns.map(key => row[key]));
    }
    assert(hasCurrentEvaluationSchema(db));
    db.exec('COMMIT');
  } finally { db.close(); }
}

function restoreBatches({ files, control }, source, snapshot) {
  const plan = id => files['batches/' + id + '/batch.json'];
  const originals = control.batches.filter(row => row.frozen_digest);
  const ids = new Map();
  for (const row of control.batches) {
    const p = plan(row.id);
    assert.equal(p.source.digest, source.digest);
    assert.equal(p.snapshot_id, snapshot.id);
    for (const db of p.snapshot) {
      const local = snapshot.manifest.find(item => item.path === db.path);
      assert.equal(local.sha256, db.sha256);
      ids.set(db.database_id, local.database_id);
    }
    p.source.dataset = source.dataset;
    p.source.databases = source.dbRoot;
    p.snapshot = snapshot.manifest;
  }
  for (const row of originals) row.frozen_digest = planDigest(plan(row.id));
  for (const link of control.execution_links) {
    const p = plan(link.execution_id);
    link.original = p.execution.original_run = join(run, 'batches', link.batch_id);
    link.source_digest = p.execution.source_digest = planDigest(plan(link.batch_id));
    link.plan_digest = planDigest(p);
  }

  // Only host scoring IDs move. Container submissions, SQL and historical job inputs stay intact.
  const keys = new Set(['database_id', 'scoring_database_id', 'selected_database_id', 'target_database_id']);
  for (const [path, value] of Object.entries(files)) {
    if (!path.includes('/questions/')) continue;
    const answer = path.endsWith('/answer.json');
    const receipt = answer && files[path.replace(/questions\/(\d+)\/answer.json$/, 'predictions/$1.json')];
    if (answer) assert.equal(receipt.digest, datasetDigest(JSON.stringify(value)));
    files[path] = JSON.parse(JSON.stringify(value, (key, item) => {
      if (keys.has(key) && ids.has(item)) return ids.get(item);
      if (key === 'db_root') return snapshot.grading.db_root;
      return item;
    }));
    if (answer) receipt.digest = datasetDigest(JSON.stringify(files[path]));
  }
  for (const [path, value] of Object.entries(files)) save(join(run, path), value);
  for (const link of control.execution_links) {
    const { items } = readBatch(join(run, 'batches', link.execution_id));
    const graded = control.sample_grades.filter(g => g.execution_id === link.execution_id);
    assert.deepEqual(new Set(items.filter(i => i.state === 'graded').map(i => i.question.question_id)),
      new Set(graded.map(g => g.question_id)));
  }
  restoreControl(control);
}

async function restoreKaggle(data, source) {
  const { maintenance, registry, control } = data;
  const options = { dataset: source.dataset, dbRoot: source.dbRoot };
  const databases = await candidateDatabases(source.dbRoot, [], dataset);
  mkdirSync(run);
  const first = data.files['batches/' + control.sample_batches[0].batch_id + '/batch.json'];
  const snapshot = await publishSharedSnapshot(run, databases, first.snapshot, () => verifySourceInventory(options, source));
  restoreBatches(data, source, snapshot);
  await restoreSessions(data);
  restoreKnowledge(data.knowledge);
  save(join(home, 'semantic-evaluation.json'), registry);
  save(join(home, 'semantic-maintenance.json'), maintenance);
  const sources = new SQLiteSources(join(home, 'semantic-sqlite-source.json'), undefined, evaluationSourceScope(home));
  await configureDocuments(home, sources, maintenance.grant.candidate, maintenance.percent);
  const current = JSON.parse(readFileSync(join(home, 'semantic-maintenance.json')));
  assert.deepEqual(current.exposed, maintenance.exposed);
  assert.deepEqual(current.grant.files, maintenance.grant.files);
  assert(documentsAuthorized(home));
  await verifyBatchSnapshot(join(run, 'batches', control.execution_links[0].execution_id));
  await verifySourceInventory(options, source);
  console.log('维护集', current.exposed.length, '留出集', control.sample_questions.length - current.exposed.length,
    '评分', control.sample_grades.length, '归档会话', data.workspace.global.archivedSessionIds.length);
}

async function main() {
  checkLocalPath(root);
  if (lstatSync(home, { throwIfNoEntry: false })) throw new Error('已有实例，拒绝覆盖。请使用新的检出目录。');
  const bytes = readFileSync(join(import.meta.dirname, 'evaluation.json.zst'));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, '交接包校验失败，请重新拉取同一提交。');
  const data = JSON.parse(zstdDecompressSync(bytes));
  let source;
  if (dataset === 'kaggledbqa') {
    const local = managedDataset(home);
    assert(local, '请先在正式工作台下载 KaggleDBQA，显示已就绪后再恢复。');
    ({ source } = await inspectRoundSource({ dataset: local.datasetFile, dbRoot: local.dbRoot }));
    const first = data.files['batches/' + data.control.sample_batches[0].batch_id + '/batch.json'];
    assert.equal(source.digest, first.source.digest, '受管题集与交接包不一致。');
    assert.equal(source.snapshotId, first.snapshot_id, '受管数据库与交接包不一致。');
  }

  // Paths are part of the IDs. Reserve the final path exclusively and publish its marker last.
  mkdirSync(root, { recursive: true, mode: 0o700 });
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(join(home, workspace), { recursive: true });
  mkdirSync(join(home, 'tmp'), { mode: 0o700 });
  if (source) await restoreKaggle(data, source);
  else save(join(home, 'semantic-maintenance.json'), data.bird);
  save(join(home, marker), { dataset, home });
  console.log('已恢复', home);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
