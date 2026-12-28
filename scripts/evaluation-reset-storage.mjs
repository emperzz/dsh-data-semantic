import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isStrategy, mapStrategies } from '../packages/semantic-eval/src/strategies.ts';
import { evaluationNonce } from '../packages/semantic-plugin/src/evaluation-api.ts';
import { checkLocalPath } from '../packages/semantic-plugin/src/evaluation-environment.ts';

export function requireSafe(ok, message = '无法核实初始化范围，请检查评测目录、控制库和会话归属。') {
  if (!ok) throw Object.assign(new Error(message), { code: 'EVAL_LAUNCH' });
}

export const exists = path => !!lstatSync(path, { throwIfNoEntry: false });
export const json = path => JSON.parse(readFileSync(path, 'utf8'));
export const save = (path, data) => writeFileSync(path, JSON.stringify(data), { flag: 'wx', mode: 0o600, flush: true });

// Validate each existing ancestor before inspecting the next component, including on recovery.
export function local(root, name) {
  let path = root;
  for (const part of name.split(sep)) {
    requireSafe(part && !/[\\/:]/u.test(part) && !/^[.]{1,2}$/u.test(part));
    path = join(path, part);
    checkLocalPath(path);
  }
  requireSafe(relative(root, path) === name);
  return path;
}

export function fingerprint(path) {
  const hash = createHash('sha256');
  function visit(file) {
    checkLocalPath(file);
    const stat = lstatSync(file, { bigint: true });
    requireSafe(stat.isDirectory() || stat.isFile());
    hash.update(JSON.stringify([relative(path, file), String(stat.ino), String(stat.mtimeNs), String(stat.size)]));
    if (stat.isDirectory()) {
      for (const name of readdirSync(file).sort()) visit(join(file, name));
    } else hash.update(readFileSync(file));
  }
  visit(path);
  return hash.digest('hex');
}

const rootName = '.evaluation-resets';
const pending = 'pending.json';
const unsafe = '初始化恢复记录异常，请保留备份并核对评测目录后重试。';
export const busy = '有未结算作业或容器，请重开评测环境，等待恢复并暂停答题后再停止。';
export function lockConsumer(home) {
  const file = local(home, join('semantic-eval', '.consumer.sqlite'));
  if (!exists(file)) return;
  const db = new DatabaseSync(file);
  try { db.exec('BEGIN EXCLUSIVE'); return db; }
  catch { db.close(); requireSafe(false, busy); }
}

export function recoverBeforeStartup(home) {
  if (!exists(local(home, join(rootName, pending)))) return;
  const lock = lockConsumer(home);
  try { recoverReset(home); } finally { lock?.close(); }
}

function target(home, name) {
  const key = name.split(sep).join('/');
  requireSafe(/^(knowledge\/(assets|fields|domain|metrics|changes|\.proposal-batches)|sessions\/[^/]+\/[a-zA-Z0-9_~-]+|storages\/(workspace\.json|session_projcache\/sessions\/[a-zA-Z0-9_~-]+\.json)|semantic-eval\/(control\.sqlite(-wal|-shm|-journal)?|batches\/exec-[a-f0-9-]{36}|regrades\/[a-f0-9-]{36}))$/u.test(key), unsafe);
  return local(home, name);
}

// A pending manifest is published before any live file moves. Each destination has
// a unique backup slot. A crash during rollback leaves the same decision on retry.
export function recoverReset(home) {
  const root = local(home, rootName);
  const journal = local(root, pending);
  if (!exists(journal)) return;
  const { dataset, summary, files } = json(journal);
  requireSafe(dataset === basename(home) && evaluationNonce.test(summary.operation) && files.length, unsafe);
  const dir = local(root, summary.operation);
  requireSafe(exists(dir), unsafe);
  for (const [i, { name, before, after }] of files.entries()) {
    const path = target(home, name);
    const old = local(dir, 'old-' + i);
    if (!exists(old)) {
      requireSafe(exists(path) && fingerprint(path) === before, unsafe);
      continue;
    }
    requireSafe(fingerprint(old) === before, unsafe);
    if (exists(path)) {
      const next = local(dir, 'new-' + i);
      requireSafe(after && !exists(next) && fingerprint(path) === after, unsafe);
      renameSync(path, next);
    }
    renameSync(old, path);
  }
  const result = local(dir, 'rolled-back.json');
  requireSafe(!exists(result), unsafe);
  renameSync(journal, result);
}

export function lastReset(home) {
  const root = local(home, rootName);
  if (!exists(root)) return null;
  let last;
  for (const name of readdirSync(root)) {
    if (!evaluationNonce.test(name)) continue;
    const dir = local(root, name);
    for (const state of ['completed', 'rolled-back']) {
      const file = local(dir, state + '.json');
      if (!exists(file)) continue;
      const record = json(file);
      requireSafe(record.dataset === basename(home) && record.summary.operation === name, unsafe);
      if (!last || record.at > last.at) last = { ...record, state };
    }
  }
  if (!last) return null;
  const { operation, scope, sessions, batches, executions, reviews = 0, documents, proposals, changes, pausedC } = last.summary;
  requireSafe(scope === 'knowledge' || scope === 'results' || isStrategy(scope), unsafe);
  const counts = mapStrategies(id => executions[id]);
  requireSafe([sessions, batches, ...Object.values(counts), reviews, documents, proposals, changes]
    .every(n => Number.isSafeInteger(n) && n >= 0), unsafe);
  return { operation, scope, sessions, batches, executions: counts, reviews, documents, proposals, changes,
    pausedC: pausedC === true, empty: false, state: last.state };
}

export function publishReset(home, summary, entries, stage) {
  const root = local(home, rootName);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = local(root, summary.operation);
  mkdirSync(dir, { mode: 0o700 });
  const files = [];
  for (const [name, before] of entries) {
    const next = join(dir, 'new-' + files.length);
    stage(name, next);
    files.push({ name, before, after: exists(next) ? fingerprint(next) : null });
  }
  const journal = local(root, pending);
  requireSafe(!exists(journal), unsafe);
  const manifest = join(dir, 'manifest.json');
  save(manifest, { dataset: basename(home), actor: 'owner', at: Date.now(), summary, files });
  renameSync(manifest, journal);
  try {
    for (const [i, { name, before, after }] of files.entries()) {
      const path = target(home, name);
      requireSafe(fingerprint(path) === before, '目标已变化，请重新预览。');
      renameSync(path, join(dir, 'old-' + i));
      if (after) renameSync(join(dir, 'new-' + i), path);
    }
    renameSync(journal, join(dir, 'completed.json'));
  } catch (error) {
    recoverReset(home);
    throw error;
  }
  return { ...summary, state: 'completed' };
}
