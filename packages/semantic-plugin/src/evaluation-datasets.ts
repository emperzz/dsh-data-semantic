import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { completeCandidates, kaggleExamples, kaggleTotal, kaggleTest } from '../../semantic-eval/src/dataset.ts';
import { datasetLabels, isDatasetId, type DatasetId, type DatasetStatus } from './evaluation-api.ts';
import { checkLocalPath } from './evaluation-environment.ts';

export const kaggleCommit = 'ab6325c9b5749f2f3509a1f64299bfa30396e6b0';
export const kaggle = 'Chia-Hsuan-Lee/KaggleDBQA';

export const datasets: Record<DatasetId, Omit<DatasetStatus, 'state'>> = {
  'bird-dev': {
    id: 'bird-dev', label: datasetLabels['bird-dev'], version: '2024-06-27', source: 'https://bird-bench.github.io/',
    license: 'CC BY-SA 4.0', summary: '1,534 题 · 11 库 · 原生说明', bytes: 346207293, space: 2_400_000_000,
  },
  kaggledbqa: {
    id: 'kaggledbqa', label: datasetLabels.kaggledbqa, version: kaggleCommit.slice(0, 8), source: 'https://github.com/' + kaggle,
    license: 'CC BY-SA 4.0 · 原始数据见 DATASETS.md', summary: '272 题 · test 185 / fewshot 87 · 8 库',
    bytes: 92_108_444, space: 600_000_000,
  },
};

export function checkDatasetRoot(root: string) {
  checkLocalPath(dirname(root));
  checkLocalPath(root);
}

type FileStamp = { path: string; size: number; modified: number };
export type Inventory = { id: DatasetId; version: string; questions: number; files: FileStamp[] };

// Inventory only regular, single-link files. Never resolve a path taken from a manifest.
export function inventory(directory: string, prefix = '', files: FileStamp[] = []) {
  if (prefix.split('/').length > 5) throw new Error('Invalid dataset depth');
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!prefix && entry.name === '.ready.json') continue;
    const path = join(directory, entry.name);
    const name = prefix + entry.name;
    if (entry.isDirectory()) inventory(path, name + '/', files);
    else {
      const info = lstatSync(path);
      // SQLite can create these even on read-only opens of WAL-mode databases.
      if (info.isFile() && info.nlink === 1 && /\.(sqlite|db)-(shm|wal)$/u.test(name) &&
          (name.endsWith('-shm') || info.size === 0)) continue;
      if (!info.isFile() || info.nlink !== 1 || !info.size || files.length >= 256) throw new Error('Invalid dataset file');
      files.push({ path: name, size: info.size, modified: info.mtimeMs });
    }
  }
  return files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export function datasetInventory(root: string, id: DatasetId): Inventory | undefined {
  checkDatasetRoot(root);
  const directory = join(root, id);
  checkLocalPath(directory);
  const file = join(directory, '.ready.json');
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size > 65536) return;
  let record: Inventory;
  try { record = JSON.parse(readFileSync(file, 'utf8')); } catch { return; }
  if (record?.id !== id || record.version !== datasets[id].version || !Number.isSafeInteger(record.questions) ||
      record.questions < 1 || !record.files?.length) return;
  try {
    if (JSON.stringify(inventory(directory)) !== JSON.stringify(record.files)) return;
  } catch { return; }
  return record;
}

export function managedDataset(home: string) {
  const id = basename(home);
  if (!isDatasetId(id)) return;
  const directory = join(dirname(home), 'datasets', id);
  try {
    const record = datasetInventory(dirname(directory), id);
    if (!record) return;
    const files = new Set(record.files.map(file => file.path));
    if (id === 'kaggledbqa') {
      if (record.questions !== kaggleTest || !files.has('KaggleDBQA_tables.json') ||
          !kaggleExamples.every(path => files.has(path))) return;
    } else if (!files.has('dev.json')) return;
    const databases = record.files.flatMap(({ path }) => {
      const match = /^databases\/([\w-]+)\/\1\.sqlite$/u.exec(path);
      return match ? [match[1]] : [];
    });
    if (!completeCandidates(databases, id)) return;
    return { id, label: datasets[id].label, datasetFile: join(directory, id === 'bird-dev' ? 'dev.json' : 'examples'),
      dbRoot: join(directory, 'databases'), databases, questions: id === 'bird-dev' ? record.questions : kaggleTotal };
  } catch { return; }
}
