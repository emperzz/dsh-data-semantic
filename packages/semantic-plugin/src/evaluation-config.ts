import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, normalize, parse, relative } from 'node:path';
import { isRecord, parseJson } from '../../semantic-eval/src/bird.ts';
import { EvaluationError } from './evaluation-control.ts';
import { overlapsWorkspace } from './evaluation-environment.ts';
import { dshModel, type DshModelDescriptor } from '../../semantic-eval/src/model-gateway.ts';

export type Dataset = { id: string; label: string; datasetFile: string; dbRoot: string };
export type EvaluationModel = { id: string; label: string; descriptor: DshModelDescriptor };
const optionId = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/u;
export function evaluationLocalPath(value: unknown): string {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0') ||
      (process.platform === 'win32' && !/^[A-Za-z]:[\\/]$/u.test(parse(value).root))) throw new Error('Invalid local path');
  const path = normalize(value);
  return path === parse(path).root ? path : path.replace(/[\\/]+$/u, '');
}

export function readEvaluationConfig(file: string) {
  const path = evaluationLocalPath(file);
  if (relative(path, realpathSync.native(path)) !== '' || !lstatSync(path).isFile()) throw new Error('Invalid configuration location');
  const contents = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)));
  if (!isRecord(contents) || contents.version !== 1) throw new Error('Invalid registry');
  if (contents.legacyBatches !== undefined && (!Array.isArray(contents.legacyBatches) || contents.legacyBatches.length)) {
    throw new EvaluationError('unsupported_store');
  }
  return contents;
}

function options<T>(value: unknown, parseEntry: (entry: Record<string, unknown>, id: string, label: string) => T) {
  if (value === undefined) return new Map<string, T>();
  if (!Array.isArray(value)) throw new Error('Invalid evaluation options');
  const result = new Map<string, T>();
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !optionId.test(entry.id) || result.has(entry.id) ||
        typeof entry.label !== 'string' || !entry.label.trim()) throw new Error('Invalid evaluation option');
    result.set(entry.id, parseEntry(entry, entry.id, entry.label.trim()));
  }
  return result;
}

export function managedEvaluationConfig(file: string, home: string) {
  return parseManagedEvaluationConfig(readEvaluationConfig(file), home);
}

export function parseManagedEvaluationConfig(raw: ReturnType<typeof readEvaluationConfig>, home: string) {
  const base = realpathSync.native(home);
  const runRoot = join(base, 'semantic-eval');
  if (raw.runRoot !== undefined && relative(runRoot, evaluationLocalPath(raw.runRoot))) {
    throw new Error('评测运行目录必须属于本环境。');
  }
  const datasets = options(raw.datasets, (entry, id, label): Dataset => ({
    id, label, datasetFile: evaluationLocalPath(entry.datasetFile), dbRoot: evaluationLocalPath(entry.dbRoot),
  }));
  for (const { datasetFile, dbRoot } of datasets.values()) {
    if (overlapsWorkspace(base, datasetFile) || overlapsWorkspace(base, dbRoot)) throw new Error('评测数据与维护工作区重叠。');
  }
  const models = options(raw.models, (entry, id, label): EvaluationModel => {
    if (entry.protocol !== 'dsh' || typeof entry.provider !== 'string' || typeof entry.name !== 'string' ||
        Object.keys(entry).length !== 5) {
      throw new Error('Invalid DSH evaluation model');
    }
    return { id, label, descriptor: dshModel(entry.provider, entry.name) };
  });
  return { runRoot, datasets, models };
}
