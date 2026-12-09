import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, normalize, parse, relative } from 'node:path';
import { isRecord, parseJson } from '../../semantic-eval/src/bird.ts';
import { describeModel, type ModelCredential, type ModelDescriptor } from '../../semantic-eval/src/model-gateway.ts';

export type Dataset = { id: string; label: string; datasetFile: string; dbRoot: string };
export type EvaluationModel = { id: string; label: string; descriptor: ModelDescriptor; credential: ModelCredential };
const optionId = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/u;
const credentialName = /^[A-Z_][A-Z0-9_]*$/u;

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
  if (!isRecord(contents) || contents.version !== 1 || !Array.isArray(contents.legacyBatches)) throw new Error('Invalid registry');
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

function modelCredential(value: unknown): ModelCredential {
  if (isRecord(value)) {
    if (value.kind === 'env' && typeof value.variable === 'string' && credentialName.test(value.variable)) {
      return { kind: 'env', variable: value.variable };
    }
    if (value.kind === 'dsh-ref' && typeof value.ref === 'string' && /^[A-Z0-9_]+$/u.test(value.ref)) {
      return { kind: 'dsh-ref', file: evaluationLocalPath(value.file), ref: value.ref,
        ...(value.fallbackFile !== undefined && { fallbackFile: evaluationLocalPath(value.fallbackFile) }) };
    }
  }
  throw new Error('Invalid model credential source');
}

export function managedEvaluationConfig(file: string, home: string) {
  return parseManagedEvaluationConfig(readEvaluationConfig(file), home);
}

export function parseManagedEvaluationConfig(raw: ReturnType<typeof readEvaluationConfig>, home: string) {
  const runRoot = raw.runRoot === undefined ? join(realpathSync.native(home), 'semantic-eval') : evaluationLocalPath(raw.runRoot);
  const datasets = options(raw.datasets, (entry, id, label): Dataset => ({
    id, label, datasetFile: evaluationLocalPath(entry.datasetFile), dbRoot: evaluationLocalPath(entry.dbRoot),
  }));
  const models = options(raw.models, (entry, id, label): EvaluationModel => {
    if (typeof entry.protocol !== 'string' || typeof entry.name !== 'string' || !entry.name.trim() || typeof entry.endpoint !== 'string') {
      throw new Error('Invalid evaluation model');
    }
    return { id, label, descriptor: describeModel(entry.protocol, entry.name, entry.endpoint), credential: modelCredential(entry.credential) };
  });
  const batchesRoot = join(runRoot, 'batches');
  for (const entry of raw.legacyBatches as unknown[]) {
    if (!isRecord(entry)) throw new Error('Invalid legacy registration');
    const path = evaluationLocalPath(entry.path);
    const rel = relative(batchesRoot, path);
    if (!rel || (!isAbsolute(rel) && !rel.startsWith('..'))) throw new Error('Managed batch locations are reserved');
  }
  return { runRoot, datasets, models };
}
