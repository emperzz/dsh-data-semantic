import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildClient } from '../packages/semantic-fullpage/build.mjs';
import { loadModelManifest } from '../packages/semantic-core/src/model-manifest.ts';
import {
  createModelPathResolver, formatJsonPointer, parseJsonPointer,
} from '../packages/semantic-core/src/model-path.ts';

const source = fileURLToPath(new URL('../packages/semantic-core/schema/model.json', import.meta.url));

test('the client build rejects unavailable or invalid asset metadata', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'semantic-asset-model-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'model.json');
  const invalidModel = (pattern) => (error) => {
    assert.ok(error.message.includes(path), error.message);
    assert.match(error.message, pattern);
    return true;
  };

  await assert.rejects(buildClient(path), invalidModel(/Cannot read/));
  await writeFile(path, '{"groups":');
  await assert.rejects(buildClient(path), invalidModel(/Invalid JSON/));
  await writeFile(path, JSON.stringify({ ...loadModelManifest(source), groups: [] }));
  await assert.rejects(buildClient(path), invalidModel(/groups must be a non-empty array/));

  const duplicate = loadModelManifest(source);
  duplicate.groups[1].fields.push(duplicate.groups[0].fields[0]);
  await writeFile(path, JSON.stringify(duplicate));
  await assert.rejects(buildClient(path), invalidModel(/Duplicate field path "schema_version"/));

  const incomplete = loadModelManifest(source);
  incomplete.groups[0].fields.shift();
  await writeFile(path, JSON.stringify(incomplete));
  await assert.rejects(buildClient(path), invalidModel(/missing fields: schema_version/i));
});

test('model paths find exact fields and fall back to their nearest documented ancestor', () => {
  const resolve = createModelPathResolver(loadModelManifest(source));
  for (const [path, expectedGroup, expectedField] of [
    ['/columns/2/field_id', 'structure', 'columns[].field_id'],
    ['columns[].field_id', 'structure', 'columns[].field_id'],
    ['/partitioning/keys/0', 'structure', 'partitioning.keys'],
    ['/grain_columns/1/0', 'structure', 'grain_columns'],
    ['/upstream/0/asset_id', 'lineage', 'upstream[].asset_id'],
    ['/known_issues/0/reference/extra~1segment~0', 'quality', 'known_issues[].reference'],
    ['/columns/2', 'structure', 'columns'],
    ['/columns/2/extra', 'structure', 'columns'],
    ['/display_name', 'identity', 'display_name'],
  ]) {
    const result = resolve(path);
    assert.equal(result?.group.id, expectedGroup, path);
    assert.equal(result?.field.path, expectedField, path);
  }
  for (const path of ['/unknown/0', '/', '', '/columns/0/bad~2escape', '/columns~1field_id']) {
    assert.equal(resolve(path), undefined, path);
  }
  assert.equal(resolve('/columns/01/field_id')?.field.path, 'columns');
  assert.equal(resolve('/columns//field_id')?.field.path, 'columns');
});

test('escaped Pointer properties keep their original segment boundaries', () => {
  const segments = ['parent', 'a/b~c', '', '~1', '0'];
  const pointer = '/parent/a~1b~0c//~01/0';
  assert.deepEqual(parseJsonPointer(pointer), segments);
  assert.equal(formatJsonPointer(segments), pointer);

  const field = { path: 'parent.a/b~c', label: 'Escaped field', description: 'An escaped JSON key.' };
  const group = { id: 'sample', label: 'Sample', label_en: 'Sample', description: 'Sample fields.', fields: [field] };
  const resolve = createModelPathResolver({ schema_version: '4.1', groups: [group] });
  assert.deepEqual(resolve('/parent/a~1b~0c'), { group, field });
  assert.equal(resolve('/parent/a/b~0c'), undefined);
});
