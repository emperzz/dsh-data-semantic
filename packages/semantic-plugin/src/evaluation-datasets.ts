import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DatasetId, DatasetStatus } from './evaluation-api.ts';
import { checkLocalPath } from './evaluation-environment.ts';

export const kaggleCommit = 'ab6325c9b5749f2f3509a1f64299bfa30396e6b0';
export const kaggle = 'Chia-Hsuan-Lee/KaggleDBQA';
export const entCommit = '3953e3e7e2e9c109221aeaa78b96245d567ec2ec';
export const ent = 'https://huggingface.co/datasets/XuWave/Rethinking_Enterprise_Text_to_SQL';
export const entDatabases: Record<string, string[]> = {
  Union: ['工会'], HR: ['绩效与盘点', '基础人事', '福利', '晋升', '入离职'], Management: ['经管'],
  Finance: ['利润表', 'Ebita', '收入抵消'],
  Treasury: ['营运资金与交易', '结算与账户关联', '账户与资金总量', '余额与账户融资', '流动性管理'],
};
export const kaggleDatabases = ['TheHistoryofBaseball', 'WorldSoccerDataBase', 'StudentMathScore', 'WhatCDHipHop',
  'Pesticide', 'USWildFires', 'GreaterManchesterCrime', 'GeoNuclearData'];

export const datasets: Record<DatasetId, Omit<DatasetStatus, 'state'>> = {
  'bird-dev': {
    id: 'bird-dev', label: 'BIRD Dev', version: '2024-06-27', source: 'https://bird-bench.github.io/',
    license: 'CC BY-SA 4.0', summary: '1,534 题 · 11 库 · 原生说明', bytes: 346207293, space: 2_400_000_000,
  },
  kaggledbqa: {
    id: 'kaggledbqa', label: 'KaggleDBQA', version: kaggleCommit.slice(0, 8), source: 'https://github.com/' + kaggle,
    license: 'CC BY-SA 4.0 · 原始数据见 DATASETS.md', summary: '185 道测试题 · 含完整题集与少样本划分 · 8 库',
    bytes: 92_108_444, space: 600_000_000,
  },
  entsql: {
    id: 'entsql', label: 'EntSQL', version: '2026-12-13', source: ent, license: 'CC BY 4.0',
    summary: '1,066 对中英题与长文档 · 5 个领域 · 15 库', bytes: 8719192556, space: 61_000_000_000,
  },
};

export function checkDatasetRoot(root: string) {
  checkLocalPath(dirname(root));
  checkLocalPath(root);
}

export function birdDirectory(home: string) {
  return join(dirname(home), 'datasets', 'bird-dev');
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

export function managedBird(home: string) {
  const directory = birdDirectory(home);
  try {
    const record = datasetInventory(dirname(directory), 'bird-dev');
    if (!record || !record.files.some(file => file.path === 'dev.json')) return;
    const databases = record.files.flatMap(({ path }) => {
      const match = /^databases\/([\w-]+)\/\1\.sqlite$/u.exec(path);
      return match ? [match[1]] : [];
    });
    if (databases.length !== 11) return;
    return { datasetFile: join(directory, 'dev.json'), dbRoot: join(directory, 'databases'),
      databases, questions: record.questions };
  } catch { return; }
}
