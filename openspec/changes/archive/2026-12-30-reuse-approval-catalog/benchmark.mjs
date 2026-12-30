// Run from the repository root. Only synthetic catalogs under a new temporary directory are written.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { KnowledgeStore, validateCatalog } from 'dsh-semantic-core';
import { parse } from 'yaml';

const plugin = file => import(pathToFileURL(resolve('packages/semantic-plugin/src', file)));
const { assetProposalTool } = await plugin('asset-proposal-tool.ts');
const { knowledgeProposalTool } = await plugin('knowledge-proposal-tool.ts');
const { proposalBatchTool } = await plugin('proposal-batch-tool.ts');
const exec = { agent: { session: { id: 'synthetic' } }, signal: new AbortController().signal };
const reason = { rationale: '核对表结构和口径', evidence: [{ source: 'documentation', locator: 'synthetic.md' }] };
const id = n => '01K' + String(n).padStart(23, '0');
const list = (count, fn) => Array.from({ length: count }, (_, i) => fn(i));
function field(n) {
  return { id: id(n), name: 'key_' + n, semantic_type: 'identifier', description: '业务编号 ' + n };
}
function pack(n) {
  const fields = list(12, i => field(n * 12 + i));
  const metric = { id: id(1000 + n), name: '编号计数 ' + n, type: 'atomic',
    calculation: { type: 'aggregate', expression: { function_id: 'count', operands: [{ field_id: fields[0].id }] } } };
  const asset = { id: 'sales.t' + n, database: 'sales', table_name: 't' + n, kind: 'table', source_system: 'sqlite',
    columns: [...fields.map(f => ({ name: f.name, data_type: 'INTEGER', field_id: f.id })),
      { name: 'total', data_type: 'INTEGER', metric_id: metric.id },
      ...(n ? [{ name: 'shared', data_type: 'INTEGER', field_id: id(0) }] : [])] };
  return { asset, fields, metrics: [metric], ...reason };
}

const temp = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'approval-bench-')));
const seed = new KnowledgeStore(join(temp, 'seed'));
const policy = seed.saveAutoReviewPolicy({ enabled: true }, null, { by: 'owner', owner: true });
const { readFileSync, readdirSync, renameSync } = fs;
async function run(round) {
  const root = join(temp, 'run-' + round);
  fs.cpSync(seed.catalogRoot, root, { recursive: true });
  const store = new KnowledgeStore(root);
  const single = assetProposalTool(store), card = knowledgeProposalTool(store, 'domain'), batch = proposalBatchTool(store);
  const receipts = [], totals = {};
  let stats, lastWrite;
  fs.readdirSync = (dir, ...args) => {
    if (dirname(dir) === root) stats.scans[basename(dir)]++;
    return readdirSync(dir, ...args);
  };
  fs.readFileSync = (file, ...args) => {
    if (typeof file === 'string' && file.startsWith(root) && file.endsWith('.yaml')) stats.reads++;
    return readFileSync(file, ...args);
  };
  fs.renameSync = (from, to) => {
    renameSync(from, to);
    if (to.startsWith(root)) lastWrite = performance.now();
  };
  syncBuiltinESMExports();
  async function submit(group, tool, input) {
    stats = totals[group] ??= { ms: 0, tailMs: 0, reads: 0, scans: { changes: 0, assets: 0, fields: 0, metrics: 0, domain: 0 } };
    const start = performance.now();
    const result = await tool.execute(input, exec);
    const end = performance.now();
    stats.ms += end - start;
    stats.tailMs += end - lastWrite;
    const items = result.items ?? [result];
    assert.equal(items.length, input.entries?.length ?? 1);
    for (const [i, item] of items.entries()) {
      assert.equal(item.status, 'automatic-applied', JSON.stringify(item));
      assert.equal(item.verification.verified, true);
      receipts.push([item, input.entries?.[i] ?? input]);
    }
  }
  for (let n = 20; n < 40; n++) await submit('imports', single, pack(n));
  for (let i = 0; i < 3; i++) await submit('domains', card, { ...reason, operation: 'create', domain: {
    id: id(2000 + i), title: '销售 ' + i, summary: '销售口径 ' + i, status: 'active', body: '销售说明 ' + i } });
  await submit('fields', batch, { batch_key: 'fields', entries: list(3, i => ({
    key: 'f' + i, kind: 'field', operation: 'create', field: field(800 + i), ...reason })) });
  await submit('updates', batch, { batch_key: 'updates', entries: list(15, i => ({
    key: 'a' + i, kind: 'asset', operation: 'update', asset_id: pack(i).asset.id, before: { description: null },
    proposal: { description: '已核实的销售记录明细表 ' + i }, ...reason })) });
  Object.assign(fs, { readFileSync, readdirSync, renameSync });
  syncBuiltinESMExports();

  const report = validateCatalog(root);
  assert.ok(report.ok, JSON.stringify(report.diagnostics.slice(0, 2)));
  const documents = Object.fromEntries(['asset', 'field', 'domain', 'metric'].map(kind =>
    [kind, new Map(store.list(kind).map(doc => [doc.id, doc]))]));
  const digest = createHash('sha256');
  for (const [item, input] of receipts) {
    const changeId = item.changeId ?? item.id;
    const record = parse(readFileSync(join(root, 'changes', changeId + '.yaml'), 'utf8'));
    assert.equal(record.id, item.verification.id);
    assert.equal(record.status, 'applied');
    assert.equal(record.review.policy.version, policy.version);
    assert.equal(record.review.automatic, true);
    assert.equal(record.review.at, record.apply.at);
    assert.equal(record.dsh_session_id, exec.agent.session.id);
    assert.deepEqual(record.evidence, reason.evidence);
    const { after, fields_after = [], metrics_after = [], before } = record.apply;
    if (input.asset_id) assert.deepEqual(before, pack(Number(input.key.slice(1))).asset);
    assert.deepEqual(after, input.asset_id ? { ...before, ...input.proposal } : input.asset ?? input.field ?? input.domain);
    assert.deepEqual(fields_after, input.fields ?? []);
    assert.deepEqual(metrics_after, input.metrics ?? []);
    const members = [[record.document.type, after], ...fields_after.map(f => ['field', f]), ...metrics_after.map(m => ['metric', m])];
    assert.deepEqual(item.verification.approved, members.map(([type, doc]) => ({ type, id: doc.id, comparison: 'match' })));
    for (const [kind, doc] of members) assert.deepEqual(documents[kind].get(doc.id), doc);
    digest.update(JSON.stringify([item.key, item.status, item.operation, item.verification.approved, before, members]));
  }
  console.log(JSON.stringify({ round, totals, counts: report.counts, checked: receipts.length, digest: digest.digest('hex') }));
}

try {
  for (let i = 0; i < 20; i++) {
    const result = seed.submitAssistantAssetImport({ ...pack(i), dshSessionId: 'seed' });
    assert.equal(result.record.status, 'applied', JSON.stringify(result.diagnostics));
  }
  console.log('seed', validateCatalog(seed.catalogRoot).counts);
  for (let i = 1; i <= Number(process.argv[2] ?? 2); i++) await run(i);
} finally {
  Object.assign(fs, { readFileSync, readdirSync, renameSync });
  syncBuiltinESMExports();
  fs.rmSync(temp, { recursive: true, force: true });
}
