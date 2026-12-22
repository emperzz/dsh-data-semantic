import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, link, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createBatch, createExecution, planDigest, readPlan, runBatch, regradeBatch } from '../packages/semantic-eval/src/batch.ts';
import { inspectDescriptions, publishDescriptions, descriptionBinding } from '../packages/semantic-eval/src/descriptions.ts';
import { birdFixture, fixtureAnswer } from './support/bird-evaluation-fixture.mjs';
import { readDescription } from '../packages/semantic-eval/headless/descriptions.ts';

const header = 'original_column_name,column_name,column_description,data_format,value_description';
async function csv(root, db, table, data) {
  const dir = join(root, db, 'database_description');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, table + '.csv'), data);
}

test('preflight counts physical columns, preserves CSV fields and excludes ambiguous bindings', async t => {
  const fixture = await birdFixture(t);
  const { dbRoot, run } = fixture;
  const db = new DatabaseSync(join(dbRoot, 'db0', 'db0.sqlite'));
  db.exec('CREATE TABLE "Sample logs" (id, "group", " group ", annotation, category, missing)');
  db.close();
  await createBatch(fixture);
  const { snapshot } = readPlan(run);
  await csv(dbRoot, 'db0', 'SAMPLE', '\uFEFF' + header + ',\r\nvalue,"code, ""A""","line 1\r\nline 2",text,0 means green,\r\n');
  await csv(dbRoot, 'db0', 'Sample logs', header + '\nid,,first,,\nID,,second,,\n group,,ambiguous,,\nannotation,,,,\ncategory,,valid,,\nother,,unknown,,');
  await csv(dbRoot, 'db1', 'sample', Buffer.from(header + '\nvalue,,1 \x96 red,,', 'latin1'));
  await csv(dbRoot, 'db2', 'sample', header + '\nvalue,,bad,,,extra');
  await csv(dbRoot, 'db3', 'other', header + '\nvalue,,unknown,,');
  const { preview, material } = await inspectDescriptions(dbRoot, snapshot);
  assert.deepEqual(preview.coverage, { databases: [2, 11], tables: [3, 12], columns: [3, 17] });
  assert.match(preview.version, /^[a-f0-9]{64}$/);
  for (const code of ['encoding', 'missing_file', 'missing_column', 'unknown_table', 'unknown_column',
    'duplicate_column', 'ambiguous_column', 'invalid_csv', 'empty']) {
    assert.ok(preview.diagnostics.some(d => d.code === code), code);
  }
  const table = (db, name) => material.databases.find(x => x.id.endsWith(':' + db + '/' + db + '.sqlite'))
    .tables.find(t => t.name === name);
  assert.deepEqual(table('db0', 'sample').records, [{
    column: 'value', source: 'db0/database_description/SAMPLE.csv', record: 2,
    original_column_name: 'value', column_name: 'code, "A"', column_description: 'line 1\r\nline 2',
    data_format: 'text', value_description: '0 means green',
  }]);
  assert.deepEqual(table('db0', 'Sample logs').records.map(row => [row.column, row.record]), [['annotation', 5], ['category', 6]]);
  assert.equal(table('db1', 'sample').records[0].column_description, '1 – red');
  assert.doesNotMatch(JSON.stringify(material), /private evidence|unknown|ambiguous|second/);
  await assert.rejects(inspectDescriptions(dbRoot, [{ ...snapshot[0], path: '../db0.sqlite' }, ...snapshot.slice(1)]));
  await link(fixture.dataset, join(dbRoot, 'db0', 'database_description', 'attack.csv'));
  await assert.rejects(inspectDescriptions(dbRoot, snapshot), /路径/);
});

test('only a verified nonempty version is published and reused across concurrent preparation and restart', async t => {
  const fixture = await birdFixture(t);
  const { dbRoot, run, directory } = fixture;
  await createBatch(fixture);
  const { snapshot } = readPlan(run);
  const prepare = version => publishDescriptions(directory, dbRoot, snapshot, version);
  const preview = async () => (await inspectDescriptions(dbRoot, snapshot)).preview.version;
  await csv(dbRoot, 'db0', 'sample', header + '\nvalue,,,,');
  await assert.rejects(prepare(await preview()), /无有效/);
  await csv(dbRoot, 'db0', 'sample', header + '\nvalue,,old,,');
  const old = await preview();
  const [first, second] = await Promise.all([prepare(old), prepare(old)]);
  assert.deepEqual(first, second);
  await csv(dbRoot, 'db0', 'sample', header + '\nvalue,,new,,');
  await assert.rejects(prepare(old), /重新预检/);
  const current = await prepare(await preview());
  assert.notEqual(current.version, old);
  assert.deepEqual(descriptionBinding(directory, snapshot, old), first);
  assert.match(await readFile(first.file, 'utf8'), /old/);
  assert.match(await readFile(current.file, 'utf8'), /new/);
  await chmod(first.file, 0o600);
  await writeFile(first.file, '{}');
  assert.throws(() => descriptionBinding(directory, snapshot, old));
  await rename(current.file, current.file + '.missing');
  assert.throws(() => descriptionBinding(directory, snapshot, current.version));
  assert.throws(() => descriptionBinding(directory, snapshot, '../source'));
});

test('description publication survives process exits and detects source drift while staging', async t => {
  const f = await birdFixture(t);
  await createBatch(f);
  const { snapshot } = readPlan(f.run);
  const { directory, dbRoot } = f;
  const file = join(dbRoot, 'db0', 'database_description', 'sample.csv');
  const data = header + '\nvalue,,first,,';
  await csv(dbRoot, 'db0', 'sample', data);
  const { preview: { version } } = await inspectDescriptions(dbRoot, snapshot);
  const child = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { basename } from 'node:path';
    const [url, stop, file, args] = process.argv.slice(1);
    const rename = fs.renameSync, write = fs.writeFileSync;
    fs.writeFileSync = (path, ...rest) => {
      write(path, ...rest);
      if (stop === 'drift' && typeof path === 'string' && basename(path) === 'material.json') fs.appendFileSync(file, '\\n');
    };
    fs.renameSync = (from, to) => {
      if (!basename(from).startsWith('.prepare-')) return rename(from, to);
      if (stop === 'before') process.exit(81);
      rename(from, to);
      if (stop === 'after') process.exit(82);
    };
    syncBuiltinESMExports();
    const { publishDescriptions } = await import(url);
    await publishDescriptions(...JSON.parse(args));
  `;
  const run = stop => promisify(execFile)(process.execPath, ['--input-type=module', '-e', child,
    new URL('../packages/semantic-eval/src/descriptions.ts', import.meta.url).href, stop, file,
    JSON.stringify([directory, dbRoot, snapshot, version])]);
  await assert.rejects(run('before'), { code: 81 });
  assert.throws(() => descriptionBinding(directory, snapshot, version));
  await assert.rejects(run('drift'), /重新预检/);
  assert.throws(() => descriptionBinding(directory, snapshot, version));
  await writeFile(file, data);
  await assert.rejects(run('after'), { code: 82 });
  const binding = descriptionBinding(directory, snapshot, version);
  assert.deepEqual(await publishDescriptions(directory, dbRoot, snapshot, version), binding);
});

test('B can page by table or column and distinguishes unavailable, empty, unknown, invalid and failed reads', async t => {
  const fixture = await birdFixture(t);
  const { dbRoot, directory, run } = fixture;
  const db = new DatabaseSync(join(dbRoot, 'db0', 'db0.sqlite'));
  const names = Array.from({ length: 12 }, (_, i) => 'code' + i);
  db.exec('CREATE TABLE samples (' + names.join(',') + ')');
  db.close();
  await createBatch(fixture);
  const { snapshot } = readPlan(run);
  const large = '🦊'.repeat(5000);
  await csv(dbRoot, 'db0', 'samples', [header, ...names.map((n, i) => n + ',,' + (i === 0 ? large : i === 1 ? '' : 'blue') + ',,')].join('\n'));
  const { material, preview } = await inspectDescriptions(dbRoot, snapshot);
  const binding = await publishDescriptions(directory, dbRoot, snapshot, preview.version);
  const ask = scope => readDescription(binding, { database_id: material.databases[0].id, table: 'samples', ...scope });
  assert.equal(ask({ database_id: '../../dev.json' }).status, 'invalid');
  assert.equal(ask({ path: '/operator' }).status, 'invalid');
  assert.equal(ask({ cursor: -1 }).status, 'invalid');
  assert.equal(ask({ table: 'sample' }).status, 'unavailable');
  assert.equal(ask({ column: 'code1' }).status, 'empty');
  assert.equal(ask({ column: 'other' }).status, 'not_found');
  for (const column of [undefined, 'code0']) {
    const records = [];
    let cursor = 0;
    do {
      const page = ask({ column, cursor });
      assert.equal(page.version, preview.version);
      assert.ok(Buffer.byteLength(JSON.stringify(page)) < 16384);
      records.push(...page.records);
      assert.equal(page.truncated, page.next_cursor !== null);
      cursor = page.next_cursor;
    } while (cursor !== null);
    assert.equal(records.filter(r => r.column === 'code0').map(r => r.column_description).join(''), large);
    assert.equal(new Set(records.map(r => r.column)).size, column ? 1 : 12);
  }
  await chmod(binding.file, 0o600);
  await writeFile(binding.file, '{}');
  assert.equal(ask({}).status, 'read_error');
});

test('missing hints freeze as empty strings without accepting invalid text', async t => {
  const f = await birdFixture(t);
  const rows = JSON.parse(await readFile(f.dataset, 'utf8'));
  delete rows[0].evidence;
  rows[1].evidence = 42;
  await writeFile(f.dataset, JSON.stringify(rows));
  await assert.rejects(createBatch(f), /评分字段/);
  rows[1].evidence = null;
  await writeFile(f.dataset, JSON.stringify(rows));
  await createBatch(f);
  assert.deepEqual(readPlan(f.run).questions.map(row => row.evidence), ['', '']);
});

test('only B can send the frozen current hint, even after a restart and live dataset edits', async t => {
  const f = await birdFixture(t);
  const { directory, dbRoot, run: original, model, image } = f;
  const rows = JSON.parse(await readFile(f.dataset, 'utf8'));
  rows[0].evidence = "value = 'green'\n条件二";
  rows[1].evidence = ' \t ';
  await writeFile(f.dataset, JSON.stringify(rows));
  await createBatch(f);
  const parent = readPlan(original);
  await csv(dbRoot, 'db0', 'sample', header + '\nvalue,,color,,');
  const { preview } = await inspectDescriptions(dbRoot, parent.snapshot);
  await publishDescriptions(directory, dbRoot, parent.snapshot, preview.version);
  await writeFile(f.dataset, '[]');
  for (const strategy of ['A', 'B']) {
    const run = join(directory, 'batches', strategy);
    await createExecution({ run, original, model, image, sourceDigest: planDigest(parent), batchId: basename(original),
      strategy, materialVersion: strategy === 'A' ? undefined : preview.version });
    const plan = readPlan(run);
    const inputs = [];
    const answer = async input => { inputs.push(input); return fixtureAnswer(input); };
    await runBatch(run, answer, { limit: 1 });
    await runBatch(run, answer);
    assert.deepEqual(inputs.map(i => i.question), rows.map(r => r.question));
    assert.deepEqual(inputs.map(i => i.questionEvidence), strategy === 'B' ? [rows[0].evidence, ' \t '] : [undefined, undefined]);
    for (const input of inputs) {
      assert.equal(input.descriptions?.version, strategy === 'A' ? undefined : preview.version);
      assert.doesNotMatch(JSON.stringify(input), /SELECT value FROM sample|simple|moderate/);
    }
    if (strategy === 'B') {
      assert.equal(plan.prompt.version, 'bird-sqlite-v5-native-evidence-v1');
      assert.doesNotMatch(JSON.stringify(inputs[1]), /green/);
      await writeFile(join(run, 'batch.json'), JSON.stringify({ ...plan, prompt: { ...plan.prompt, version: 'bird-sqlite-v5-native-v1' } }));
      await assert.rejects(runBatch(run, answer), { code: 'runtime_mismatch' });
    }
  }
  assert.deepEqual(readPlan(original), parent);
});

test('B resumes on its own frozen material, refuses corruption before answering and can regrade offline', async t => {
  const fixture = await birdFixture(t);
  const { directory, dbRoot, run: original, model, image } = fixture;
  const root = directory;
  await createBatch(fixture);
  const plan = readPlan(original);
  async function create(id, text) {
    await csv(dbRoot, 'db0', 'sample', header + '\nvalue,,' + text + ',,');
    const { preview } = await inspectDescriptions(dbRoot, plan.snapshot);
    const binding = await publishDescriptions(root, dbRoot, plan.snapshot, preview.version);
    const run = join(root, 'batches', id);
    const parent = join(root, 'batches', 'batch-' + id);
    await createBatch({ ...fixture, run: parent });
    await createExecution({ run, original: parent, model, image, sourceDigest: planDigest(readPlan(parent)), batchId: basename(parent),
      strategy: 'B', materialVersion: preview.version });
    const child = readPlan(run);
    assert.equal(child.execution.strategy, 'B');
    assert.equal(child.execution.material_version, binding.version);
    assert.deepEqual(child.snapshot, plan.snapshot);
    return { run, binding };
  }
  const old = await create('first', 'old');
  const seen = [];
  const answer = async input => {
    const page = readDescription(input.descriptions, { database_id: input.paths[0].id, table: 'sample' });
    seen.push(page.records[0].column_description);
    return fixtureAnswer(input);
  };
  await runBatch(old.run, answer, { limit: 1 });
  const current = await create('second', 'new');
  await runBatch(old.run, answer);
  await runBatch(current.run, answer, { limit: 1 });
  assert.deepEqual(seen, ['old', 'old', 'new']);
  await chmod(current.binding.file, 0o600);
  await writeFile(current.binding.file, '{}');
  await assert.rejects(runBatch(current.run, answer), { code: 'material_mismatch' });
  assert.equal(seen.length, 3);
  await regradeBatch(current.run, join(directory, 'regraded'));
  assert.deepEqual(readPlan(original), plan);
});
