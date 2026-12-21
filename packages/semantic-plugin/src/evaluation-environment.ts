import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { EvaluationEntry } from './evaluation-api.ts';

export const marker = '.semantic-environment.json';
export const workspace = join('deepseek-harness', 'default-workspace');

// The project launcher and the bundled plugin run in the same Node process.
// A manually composed DSH profile has no authority to launch a checkout.
export const runtime = globalThis as typeof globalThis & {
  semanticLauncher?: {
    status(): Promise<{ state: 'stopped' | 'starting' | 'running' | 'stopping'; revision?: string }>;
    enter(): Promise<EvaluationEntry>;
    stop(revision: string): Promise<void>;
  };
  semanticBird?: { id: string; port?: number };
};

function contains(dir: string, path: string) {
  const local = relative(dir, path);
  return !isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep);
}

export function overlapsWorkspace(home: string, path: string) {
  const root = join(home, workspace);
  return contains(root, path) || contains(path, root);
}

export function assertFormalPath(path: string) {
  // Check the existing physical ancestor too, including when creating a new catalog.
  while (!lstatSync(path, { throwIfNoEntry: false }) && dirname(path) !== path) path = dirname(path);
  for (let dir = realpathSync.native(path); dir !== dirname(dir); dir = dirname(dir)) {
    if (lstatSync(join(dir, marker), { throwIfNoEntry: false })) throw new Error('正式工作台不能使用评测实例目录。');
  }
}

export function checkLocalPath(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && (info.isSymbolicLink() || (info.isFile() && info.nlink !== 1) || relative(path, realpathSync.native(path)))) {
    throw new Error('评测环境路径不得使用链接或别名。');
  }
}

export function checkBirdHome(home: string) {
  checkLocalPath(home);
  checkLocalPath(join(home, marker));
  if (!lstatSync(join(home, marker), { throwIfNoEntry: false })?.isFile()) {
    throw new Error('缺少 BIRD Dev 环境标记，不能复用未登记的目录。');
  }
  const identity = JSON.parse(readFileSync(join(home, marker), 'utf8'));
  if (identity.dataset !== 'bird-dev' || identity.home !== home) throw new Error('BIRD Dev 实例目录与登记身份不符。');
  const profile = 'profiles/semantic-workbench-fullpage';
  for (const name of [
    'profiles', profile, profile + '/package.json', profile + '/cordis.patch.yml', profile + '/node_modules',
    '.credentials.yaml', '.env', 'tmp', 'sessions', 'attachments', 'storages', 'semantic-skills', 'semantic-sqlite-source.json',
    'knowledge', 'knowledge/.auto-review.json', 'knowledge/.proposal-batches', 'knowledge/changes', 'knowledge/assets',
    'knowledge/fields', 'knowledge/domain', 'knowledge/metrics', 'deepseek-harness', workspace,
    'semantic-evaluation.json', 'semantic-eval', 'semantic-eval-replay', '.host.sqlite', '.running',
    'semantic-eval/control.sqlite', 'semantic-eval/.consumer.sqlite', 'semantic-eval/batches', 'semantic-eval/snapshots',
    'semantic-eval/semantic', 'semantic-eval/descriptions', 'semantic-eval/regrades',
  ]) checkLocalPath(join(home, name));
}
