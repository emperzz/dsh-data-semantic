import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { isDatasetId, type DatasetId, type EvaluationEntry, type ResetScope, type ResetSummary } from './evaluation-api.ts';

export const marker = '.semantic-environment.json';
export const workspace = join('deepseek-harness', 'default-workspace');
const profile = 'profiles/semantic-workbench-fullpage';
const instancePaths = [
  'profiles', profile, profile + '/package.json', profile + '/cordis.patch.yml', profile + '/node_modules',
  'cordis.patch.yml', 'settings.yaml', '.credentials.yaml', '.env', 'tmp', 'sessions', 'attachments', 'storages',
  'semantic-skills', 'semantic-sqlite-source.json', 'deepseek-harness', workspace,
];
const catalogPaths = ['.auto-review.json', '.proposal-batches', 'changes', 'assets', 'fields', 'domain', 'metrics'];

// The project launcher and the bundled plugin run in the same Node process.
// A manually composed DSH profile has no authority to launch a checkout.
export const runtime = globalThis as typeof globalThis & {
  semanticLauncher?: {
    datasets: string;
    status(dataset: DatasetId): Promise<{ state: 'stopped' | 'starting' | 'running' | 'stopping'; revision?: string }>;
    enter(dataset: DatasetId): Promise<EvaluationEntry>;
    stop(dataset: DatasetId, revision: string): Promise<void>;
    reset(dataset: DatasetId, scope?: ResetScope, operation?: string): Promise<ResetSummary | null>;
  };
  semanticEvaluation?: { id: string; port?: number };
};

function contains(dir: string, path: string) {
  const local = relative(dir, path);
  return !isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep);
}

export function assertFormalPath(path: string, children: string[] = [], datasets = runtime.semanticLauncher?.datasets) {
  // The formal host can use links, but a nested junction must not redirect
  // its profile, sessions or knowledge into a marked evaluation home.
  for (const child of children) {
    const target = join(path, child);
    if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) assertFormalPath(target, [], datasets);
  }
  // Check the existing physical ancestor too, including when creating a new catalog.
  let ancestor = path;
  while (!lstatSync(ancestor, { throwIfNoEntry: false }) && dirname(ancestor) !== ancestor) ancestor = dirname(ancestor);
  const physical = realpathSync.native(ancestor);
  const resolved = join(physical, relative(ancestor, path));
  if (datasets && (contains(datasets, resolved) || contains(resolved, datasets))) {
    throw new Error('正式工作台不能与受管评测数据目录重叠。');
  }
  for (let dir = physical; dir !== dirname(dir); dir = dirname(dir)) {
    if (lstatSync(join(dir, marker), { throwIfNoEntry: false })) throw new Error('正式工作台不能使用评测实例目录。');
  }
}

export function checkFormalPaths(home: string, catalog: string, datasets = runtime.semanticLauncher?.datasets) {
  assertFormalPath(home, instancePaths, datasets);
  assertFormalPath(catalog, catalogPaths, datasets);
}

export function checkLocalPath(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && (info.isSymbolicLink() || (info.isFile() && info.nlink !== 1) || relative(path, realpathSync.native(path)))) {
    throw new Error('评测环境路径不得使用链接或别名。');
  }
}

export function checkEvaluationHome(home: string) {
  checkLocalPath(home);
  checkLocalPath(join(home, marker));
  if (!lstatSync(join(home, marker), { throwIfNoEntry: false })?.isFile()) {
    throw new Error('缺少评测环境标记，不能复用未登记的目录。');
  }
  const identity = JSON.parse(readFileSync(join(home, marker), 'utf8'));
  if (!isDatasetId(identity.dataset) || identity.dataset !== basename(home) || identity.home !== home) {
    throw new Error('评测实例目录与登记身份不符。');
  }
  for (const name of [
    ...instancePaths, 'knowledge', ...catalogPaths.map(name => join('knowledge', name)),
    'semantic-evaluation.json', 'semantic-maintenance.json', 'semantic-eval', 'semantic-eval-replay', '.host.sqlite', '.running',
    'semantic-eval/control.sqlite', 'semantic-eval/.consumer.sqlite', 'semantic-eval/batches', 'semantic-eval/snapshots',
    'semantic-eval/semantic', 'semantic-eval/descriptions', 'semantic-eval/regrades',
  ]) checkLocalPath(join(home, name));
  return identity.dataset as DatasetId;
}
