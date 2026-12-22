import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { availableParallelism } from 'node:os';

const unit = (...names) => names.map(name => name + '.test.mjs');
const quick = unit(
  'knowledge-contract', 'knowledge-catalog', 'metric-discovery', 'review-diff', 'asset-schema-metadata',
  'assistant-object-context', 'managed-skills', 'semantic-grounding', 'semantic-table-maintenance',
  'semantic-knowledge-modeling', 'semantic-source-access', 'style-injection',
);
const groups = {
  core: [...quick, ...unit('sqlite-sources', 'sqlite-worker')],
  storage: unit(
    'knowledge-storage', 'knowledge-object-workflows', 'asset-creation-review', 'asset-update-review',
    'asset-dependency-import', 'audited-lineage-attachment', 'batch-proposals-and-auto-review',
    'metric-proposal-review', 'reference-safe-maintenance', 'proposal-duplicates',
  ),
  host: unit('dev', 'host'),
  bird: globSync('{bird-*,semantic-eval*}.test.mjs', { cwd: 'tests' }),
  browser: globSync('*.browser.mjs', { cwd: 'tests' }),
};
assert.deepEqual(Object.values(groups).flat().sort(), globSync('*.{test,browser}.mjs', { cwd: 'tests' }).sort(),
  'Assign each test file to exactly one group in scripts/run-tests.mjs');

const [target, ...options] = process.argv.slice(2);
const suites = { ...groups, fast: [...quick, 'bird-evaluation-groups.test.mjs'] };
const parallel = availableParallelism() >= 8;
const concurrency = { browser: parallel ? 3 : 2, fast: parallel ? 6 : 4, core: parallel ? 6 : 4 };
for (const name of target === 'all' ? Object.keys(groups) : [target]) {
  const files = suites[name];
  assert.ok(files?.length, `Unknown or empty test group: ${name}`);
  console.log(`\n[test:${name}] ${files.length} files`);
  const result = spawnSync(process.execPath, [
    '--test', '--test-concurrency=' + (concurrency[name] ?? 4), ...options, ...files.map(file => 'tests/' + file),
  ], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
