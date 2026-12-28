import { randomUUID } from 'node:crypto';
import { copyFileSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import { Context } from '@deepseek-ai/cordis';
import * as jsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import { readBatch, planDigest } from '../packages/semantic-eval/src/batch.ts';
import { isStrategy, mapStrategies } from '../packages/semantic-eval/src/strategies.ts';
import { checkEvaluationStore, executionPattern, managedBatchPattern, uuidPattern } from '../packages/semantic-plugin/src/evaluation-control.ts';
import { reviewSessionId } from '../packages/semantic-plugin/src/evaluation-reviews.ts';
import { workspace } from '../packages/semantic-plugin/src/evaluation-environment.ts';
import { busy, exists, fingerprint, json, lastReset, local, lockConsumer, publishReset, recoverReset, requireSafe, save } from './evaluation-reset-storage.mjs';

const previews = new Map();
const control = join('semantic-eval', 'control.sqlite');
const index = join('storages', 'workspace.json');
const stale = '预览已失效或目标已变化，请重新预览。';

function inspectResults(home, db, summary, include) {
  requireSafe(!db.prepare("SELECT 1 FROM jobs WHERE state IN ('queued','running')").get() &&
    !db.prepare("SELECT 1 FROM batches WHERE state IN ('preparing','queued','running','pause_requested')").get() &&
    !db.prepare('SELECT 1 FROM containers').get(), busy);
  const links = db.prepare('SELECT e.*, b.state FROM execution_links e JOIN batches b ON e.execution_id=b.id').all();
  summary.pausedC = links.some(link => link.strategy === 'C' && link.state === 'paused');
  const owners = new Map();
  const batches = new Set();
  const selected = new Set();
  const regrades = db.prepare("SELECT id,input FROM jobs WHERE batch_id=? AND action='regrade'");
  for (const link of links) {
    const { execution_id: id, batch_id: parent, strategy } = link;
    requireSafe(executionPattern.test(id) && managedBatchPattern.test(parent));
    const chosen = summary.scope === 'results' || summary.scope === strategy;
    const name = join('semantic-eval', 'batches', id);
    const path = local(home, name);
    const original = local(home, join('semantic-eval', 'batches', parent));
    requireSafe(original === link.original);
    const reviews = db.prepare("SELECT id,output FROM jobs WHERE batch_id=? AND action='review'").all(id);
    for (const job of reviews) {
      for (const [question, { digest }] of Object.entries(JSON.parse(job.output ?? '{}'))) {
        const session = reviewSessionId(job.id, Number(question), digest);
        requireSafe(!owners.has(session));
        owners.set(session, id);
      }
    }
    if (chosen) {
      summary.executions[strategy]++;
      batches.add(parent);
      selected.add(id);
      summary.reviews += reviews.length;
      for (const job of regrades.all(id)) {
        requireSafe(uuidPattern.test(job.id) && JSON.parse(job.input).source === path);
        include(join('semantic-eval', 'regrades', job.id));
      }
    }
    if (!exists(path) && link.state === 'prepare_failed') continue;
    if (chosen) include(name);
    else fingerprint(path);
    local(original, 'batch.json');
    const { plan, items } = readBatch(path);
    requireSafe(planDigest(plan) === link.plan_digest && plan.execution.batch_id === parent &&
      plan.execution.source_digest === link.source_digest && plan.execution.strategy === strategy);
    for (const { answer, attempts } of items) {
      for (const evidence of [answer?.evidence, ...attempts.map(a => a.end?.evidence)]) {
        if (!evidence?.session_id && !evidence?.dsh_session_archived) continue;
        const session = evidence.session_id;
        requireSafe(typeof session === 'string' && session.startsWith('session-') && uuidPattern.test(session.slice(8)) &&
          (!owners.has(session) || owners.get(session) === id));
        owners.set(session, id);
      }
    }
  }
  summary.batches = batches.size;
  return { selected, owners };
}

// The persisted receipt for a multi-strategy plan points at its first job.
// Keep an identical replay bound to the surviving plan, even if that job goes.
function prune(file, selected) {
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE; CREATE TEMP TABLE removed(id TEXT PRIMARY KEY)");
    const insert = db.prepare('INSERT INTO removed VALUES (?)');
    for (const id of selected) insert.run(id);
    db.exec(`
      UPDATE receipts AS r SET job_id = COALESCE((
        SELECT j.id FROM jobs j WHERE j.batch_id NOT IN removed AND j.action IN ('start','resume')
          AND json_extract(j.input,'$.schedule.planId') = json_extract(r.input,'$[2]')
          AND json_extract(j.input,'$.schedule.roundId') = json_extract(r.input,'$[1]')
        ORDER BY j.rowid LIMIT 1), r.job_id)
      WHERE job_id IN (SELECT id FROM jobs WHERE batch_id IN removed)
        AND json_extract(input,'$[0]') IN ('confirm-plan','pause-plan');
      UPDATE receipts AS r SET job_id = COALESCE((
        SELECT j.id FROM jobs j WHERE j.batch_id NOT IN removed AND j.action = 'review'
          AND json_extract(j.input,'$.groupId') = (SELECT json_extract(input,'$.groupId') FROM jobs WHERE id=r.job_id)
        ORDER BY j.rowid LIMIT 1), r.job_id)
      WHERE job_id IN (SELECT id FROM jobs WHERE batch_id IN removed AND action='review')
        AND NOT (json_extract(r.input,'$[0]')='resume-review' AND json_array_length(r.input)=3);
      DELETE FROM previews AS p WHERE EXISTS (
        SELECT 1 FROM execution_links e WHERE e.execution_id IN removed AND (
          (json_extract(p.data,'$.batchId') = e.batch_id AND json_extract(p.data,'$.strategy') = e.strategy)
          OR EXISTS (SELECT 1 FROM json_each(p.data,'$.targets') t
            WHERE json_extract(t.value,'$.batchId') = e.batch_id AND json_extract(t.value,'$.strategy') = e.strategy)
        )
      );
      DELETE FROM receipts WHERE job_id IN (SELECT id FROM jobs WHERE batch_id IN removed);
      DELETE FROM jobs WHERE batch_id IN removed;
      DELETE FROM sample_grades WHERE execution_id IN removed;
      DELETE FROM execution_links WHERE execution_id IN removed;
      DELETE FROM batches WHERE id IN removed;
    `);
    requireSafe(!db.prepare('PRAGMA foreign_key_check').get());
    db.exec('COMMIT');
  } finally { db.close(); }
}

async function inspectSessions(home, summary, selected, owners, include) {
  const removed = new Set();
  const found = new Map();
  const root = local(home, 'sessions');
  if (exists(root)) {
    fingerprint(root);
    const ctx = new Context();
    try {
      await ctx.plugin(jsonl, { root }).await();
      for (const { header: { id, cwd }, location } of await ctx.sessionPersistence.list()) {
        const directory = dirname(location.path);
        requireSafe(dirname(dirname(directory)) === root && basename(directory) === id && !found.has(id));
        found.set(id, { cwd, directory });
        const maintenance = cwd === join(home, workspace);
        requireSafe((maintenance && !owners.has(id)) || (owners.has(id) && cwd === join(home, 'semantic-eval-replay')),
          '无法匹配维护会话或答题回放，请核对会话与执行记录。');
        if (maintenance ? summary.scope === 'knowledge' : selected.has(owners.get(id))) {
          removed.add(id);
          include(relative(home, directory));
        }
      }
      for (const project of readdirSync(root)) {
        for (const session of readdirSync(join(root, project))) {
          requireSafe(found.get(session)?.directory === join(root, project, session));
        }
      }
    } finally { await ctx.fiber.dispose(); }
  }
  const path = local(home, index);
  const storage = exists(path) ? json(path) : undefined;
  if (storage) {
    for (const row of Object.values(storage.tables.workspaces)) {
      for (const id of row.sessionIds) {
        requireSafe(!owners.has(id) && (!found.has(id) || found.get(id).cwd === row.path));
        if (row.path === join(home, workspace) && summary.scope === 'knowledge') removed.add(id);
      }
    }
    for (const id of storage.global.archivedSessionIds) if (selected.has(owners.get(id))) removed.add(id);
    if (removed.size) {
      include(index);
      const retain = id => !removed.has(id);
      for (const row of Object.values(storage.tables.workspaces)) row.sessionIds = row.sessionIds.filter(retain);
      for (const key of ['archivedSessionIds', 'pinnedSessionIds']) storage.global[key] = storage.global[key].filter(retain);
    }
  }
  for (const id of removed) {
    requireSafe(/^[a-zA-Z0-9_-]+$/u.test(id));
    include(join('storages', 'session_projcache', 'sessions', id + '.json'));
  }
  summary.sessions = removed.size;
  return storage;
}

function inspectKnowledge(home, summary, include) {
  requireSafe(!exists(local(home, join('knowledge', '.write-lock'))), '知识目录被锁定，请先核对未结算写入。');
  for (const dir of ['assets', 'fields', 'metrics', 'domain', 'changes', '.proposal-batches']) {
    const name = join('knowledge', dir);
    const path = local(home, name);
    if (!exists(path)) continue;
    const files = readdirSync(path, { withFileTypes: true }).map(entry => {
      requireSafe(entry.isFile() && (dir === '.proposal-batches' ? /^[a-f0-9]{64}\.json$/u : /^[^.].*\.ya?ml$/u).test(entry.name),
        '知识目录包含非受管文件，请核对并移出后重试。');
      return entry.name;
    });
    if (!files.length) continue;
    include(name);
    if (dir === 'changes') {
      for (const file of files) requireSafe(parse(readFileSync(join(path, file), 'utf8')).status !== 'applying',
        '知识变更尚未结算，请先重开评测环境完成恢复。');
      summary.changes = files.length;
    } else if (dir === '.proposal-batches') summary.proposals = files.length;
    else summary.documents += files.length;
  }
}

async function inspect(home, scope) {
  const entries = new Map();
  function include(name) {
    const path = local(home, name);
    if (exists(path)) entries.set(name, fingerprint(path));
  }
  const summary = { scope, documents: 0, changes: 0, proposals: 0, sessions: 0, batches: 0,
    executions: mapStrategies(() => 0), reviews: 0, pausedC: false };
  const file = local(home, control);
  const version = ['.semantic-environment.json', '.running'].map(name => {
    const path = local(home, name);
    return exists(path) && fingerprint(path);
  });
  for (const suffix of ['-wal', '-shm', '-journal']) local(home, control + suffix);
  checkEvaluationStore(dirname(file));
  let selected = new Set(), owners = new Map();
  if (exists(file)) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      if (db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
        ({ selected, owners } = inspectResults(home, db, summary, include));
      }
    } finally { db.close(); }
    for (const f of [file, file + '-wal']) version.push(exists(f) && fingerprint(f));
  }
  if (scope === 'knowledge') inspectKnowledge(home, summary, include);
  const storage = await inspectSessions(home, summary, selected, owners, include);
  summary.empty = !selected.size && !entries.size;
  return { summary, version, entries, storage, selected };
}

export async function resetEnvironment(home, scope, operation) {
  const lock = lockConsumer(home);
  try {
    recoverReset(home);
    if (!scope) return lastReset(home);
    requireSafe(scope === 'knowledge' || scope === 'results' || isStrategy(scope));
    const previous = previews.get(home);
    previews.delete(home);
    if (operation) requireSafe(previous?.operation === operation && previous.expires > Date.now() && previous.scope === scope, stale);
    const plan = await inspect(home, scope);
    const { summary, entries, selected, storage, version } = plan;
    const identity = { summary, entries, version };
    if (!operation) {
      operation = randomUUID();
      if (!summary.empty) previews.set(home, { scope, operation, expires: Date.now() + 300_000, identity });
      return { ...summary, state: 'preview', operation };
    }
    requireSafe(!summary.empty && isDeepStrictEqual(previous.identity, identity), stale);
    const file = local(home, control);
    if (selected.size) {
      // Under both process locks, fold committed WAL frames into the main file
      // before cloning. Keep rowids (round order) and never copy a live WAL.
      const db = new DatabaseSync(file);
      try { requireSafe(!db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy, busy); }
      finally { db.close(); }
      requireSafe(!['-wal', '-shm', '-journal'].some(suffix => exists(file + suffix)), busy);
      entries.set(control, fingerprint(file));
    }
    return publishReset(home, { ...summary, operation }, entries, (name, next) => {
      if (name === index) save(next, storage);
      if (name === control) {
        copyFileSync(file, next);
        prune(next, selected);
      }
    });
  } finally { lock?.close(); }
}
