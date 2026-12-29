import { createHash } from 'node:crypto';
import { collectRepair, type Repairs } from './import-repair.ts';
import { collectReads, type Reads } from './read-reference.ts';
import { priorTools } from './session-tools.ts';
import type { SessionObservation, SessionQueryEngine } from '@deepseek-ai/dsh-session-query';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import { sqliteLimits, type SQLiteResult, type SQLiteSources } from 'dsh-semantic-core';
import type { QueryEvidence } from '../../semantic-core/src/changes/types.ts';
import { invalidMetadata, type QueryEvidenceResolver } from '../../semantic-core/src/catalog/store-shared.ts';
import type { AuthorizeTarget } from '../../semantic-core/src/catalog/knowledge-references.ts';
import { isPlainObject } from '../../semantic-core/src/document.ts';
import { candidateResolver, collectCandidates, type Candidates, type ProposalGuard } from './candidate-reference.ts';
import { proposalToolError } from './proposal-tool-parameters.ts';

type Query = { database_id?: string; sql: string; max_rows?: number };

export interface QueryEvidenceHost {
  sources: SQLiteSources;
  sessions: () => Pick<SessionQueryEngine, 'observeSession'> | undefined;
  allowed: (exec: ToolRunContext, database: string) => boolean;
  userEvidenceGuard?: (session: string) => (() => boolean) | undefined;
  guard?: ProposalGuard;
}

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
}

// A lookup key, never authority. Only the host's original event pair can establish a receipt.
export function queryReference(session: string, call: string, args: Query, database: string, snapshot: string, result: SQLiteResult) {
  const query_digest = digest([session, call, database, args.database_id, args.sql, args.max_rows, snapshot,
    result.columns, result.rows, result.returned_rows, result.truncated, result.truncation_reason]);
  // All twelve digits form a multiple of 97. A single substitution or adjacent
  // transposition of different digits cannot produce another valid reference.
  const number = (Number.parseInt(query_digest.slice(0, 12), 16) % 10_000_000_000) * 100;
  const query_ref = 'q_' + String(number + (97 - number % 97) % 97).padStart(12, '0');
  return { query_ref, query_meta: { database_id: database, query_digest } };
}

const unavailable = { code: 'QUERY_SESSION_UNAVAILABLE', message: '无法读取本次提交所在会话的事件，请在原会话重试。' };
const invalid = { code: 'QUERY_REFERENCE', message: '找不到本会话提交前唯一且匹配的成功查询回执，请核对 query_ref 或重新查证。' };

function receipts(view: SessionObservation, exec: ToolRunContext, wanted: Set<string>, refs: Set<string>) {
  const history = priorTools(view, exec);
  if (!history) return;
  const found = new Map<string, QueryEvidence>();
  const seen = new Set<string>();
  const candidates: Candidates = new Map();
  const repairs: Repairs = new Map();
  const reads: Reads = new Map();
  const needsCandidates = [...refs].some(ref => ref.startsWith('c_'));
  const needsRepairs = needsCandidates || [...refs].some(ref => ref.startsWith('f_'));
  if (refs.size) for (const call of history.calls) {
    if (call.data.name !== 'get_knowledge' && !(needsRepairs && call.data.name === 'validate_knowledge_candidate')) continue;
    const result = history.outcome(call);
    if (!result || result.failed) continue;
    try {
      if (call.data.name === 'get_knowledge') {
        collectReads(view.header.id, call.data.callId, JSON.parse(call.data.arguments), result, reads);
      } else if (result.text.includes('"repair_ref"')) {
        collectRepair(repairs, view.header.id, call.data.callId, JSON.parse(call.data.arguments),
          JSON.parse(result.text.slice(result.text.lastIndexOf('\n') + 1)), result.seq);
      }
    } catch { /* A malformed or spilled read cannot supply old values. */ }
  }
  for (const call of history.calls) {
    const { callId, name } = call.data;
    const query = name === 'query_sqlite' && wanted.size;
    const preflight = name === 'validate_knowledge_candidate' && needsCandidates;
    if (!query && !preflight) continue;
    const result = history.outcome(call);
    if (!result || result.failed) continue;
    try {
      if (name === 'validate_knowledge_candidate') {
        collectCandidates(view.header.id, callId, JSON.parse(call.data.arguments),
          JSON.parse(result.text.slice(result.text.lastIndexOf('\n') + 1)), refs, candidates, reads, call.seq, repairs);
        continue;
      }
      const { query_ref, ...visible } = JSON.parse(result.text);
      const { pairs, ...body }: SQLiteResult & { snapshot_id: string; pairs?: unknown } = visible;
      if (!wanted.has(query_ref)) continue;
      // A second claim poisons the lookup even when one of the digests is invalid.
      if (seen.has(query_ref)) {
        found.delete(query_ref);
        continue;
      }
      seen.add(query_ref);
      // Recover the original projection before verifying the same digest as a columns/rows receipt.
      if (pairs !== undefined) {
        if (Object.hasOwn(body, 'columns') || Object.hasOwn(body, 'rows') || body.truncated !== false ||
            Buffer.byteLength(result.text) > sqliteLimits.resultBytes || !Array.isArray(pairs) || pairs.length < 2 ||
            !pairs.every(pair => Array.isArray(pair) && pair.length === 2)) continue;
        body.columns = pairs.map(pair => pair[0]);
        body.rows = [pairs.map(pair => pair[1])];
      }
      const args: Query = JSON.parse(call.data.arguments);
      if (!isPlainObject(result.meta) || typeof result.meta.database_id !== 'string' ||
          (args.database_id !== undefined && typeof args.database_id !== 'string') || typeof args.sql !== 'string' ||
          (args.max_rows !== undefined && (!Number.isInteger(args.max_rows) || args.max_rows < 1 || args.max_rows > 500)) ||
          Object.keys(args).some(key => !['database_id', 'sql', 'max_rows'].includes(key)) ||
          Object.keys(body).some(key => !['snapshot_id', 'columns', 'rows', 'returned_rows', 'truncated', 'truncation_reason'].includes(key)) ||
          typeof body.snapshot_id !== 'string' || !/^[a-f0-9]{24}$/u.test(body.snapshot_id) ||
          !Array.isArray(body.columns) || !body.columns.every(c => typeof c === 'string') ||
          !Array.isArray(body.rows) || body.returned_rows !== body.rows.length ||
          !body.rows.every(row => Array.isArray(row) && row.length === body.columns.length) ||
          typeof body.truncated !== 'boolean' ||
          (body.truncated ? !['row_limit', 'byte_limit'].includes(body.truncation_reason) : body.truncation_reason !== undefined)) continue;
      const { database_id, query_digest } = result.meta;
      const expected = queryReference(view.header.id, callId, args, database_id, body.snapshot_id, body);
      if (expected.query_ref !== query_ref || expected.query_meta.query_digest !== query_digest) continue;
      found.set(query_ref, { ...args, database_id, ...visible });
    } catch {
      // A malformed or spilled result cannot establish facts for this reference.
    }
  }
  return { queries: found, candidates, reads, repairs };
}

// Observe once outside the write lock. Resolve only when the store actually accepts a new item.
export async function submissionReferences(host: QueryEvidenceHost | undefined, exec: ToolRunContext,
  proposals: readonly Record<string, unknown>[]) {
  const wanted = new Set<string>();
  const refs = new Set<string>();
  for (const { evidence, candidate_ref, read_ref, repair_ref } of proposals) {
    if (typeof repair_ref === 'string') refs.add(repair_ref);
    if (typeof read_ref === 'string') refs.add(read_ref);
    if (typeof candidate_ref === 'string') refs.add(candidate_ref);
    if (!Array.isArray(evidence)) continue;
    for (const item of evidence) {
      if (isPlainObject(item) && item.source === 'query_log' && typeof item.query_ref === 'string') wanted.add(item.query_ref);
    }
  }
  const session = exec.agent?.session.id;
  // Capture the host's grant before awaiting history. Losing it cannot turn a builder into a main session.
  const canCiteUser = session ? host?.userEvidenceGuard?.(session) : undefined;
  let found: ReturnType<typeof receipts>;
  if ((wanted.size || refs.size) && host && session) {
    try {
      const view = await host.sessions()?.observeSession(session, { projectionMode: 'none', signal: exec.signal });
      if (view) {
        try { found = receipts(view, exec, wanted, refs); }
        finally { view[Symbol.dispose](); }
      }
    } catch {
      found = undefined;
    }
  }
  exec.signal.throwIfAborted();
  const queryEvidence: QueryEvidenceResolver = (sessionId, reference) => {
    if (!host || !found || sessionId !== session) return unavailable;
    const query = found.queries.get(reference);
    if (!query) return invalid;
    try {
      if (!host.allowed(exec, query.database_id)) return { code: 'QUERY_TOOL_UNAVAILABLE', message: '当前执行范围不允许使用 query_sqlite。' };
      if (host.sources.currentSnapshotId(query.database_id) !== query.snapshot_id) {
        return { code: 'QUERY_SNAPSHOT_CHANGED', message: '查询时的快照已变化，请重新查证后再提交。' };
      }
    } catch {
      return { code: 'QUERY_SOURCE_UNAVAILABLE', message: '查询来源已超出配置范围或当前不可用。' };
    }
    return { query };
  };
  const authorize: AuthorizeTarget = (kind, id, key) => {
    exec.signal.throwIfAborted();
    const update = { operation: 'update', [kind + '_id']: 'id:' + id };
    const denial = host?.guard?.(exec, key ? { entries: [{ key, kind, ...update }] } : update);
    if (denial !== undefined) throw invalidMetadata(exec.name, '/' + kind + '_id', denial, 'CANDIDATE_SCOPE');
  };
  return { evidenceChecks: { query: queryEvidence, canCiteUser }, repairs: found?.repairs,
    candidate: candidateResolver(exec, found?.candidates, found?.reads, host?.guard), authorize };
}

export async function singleSubmission<T extends Record<string, unknown>>(host: QueryEvidenceHost | undefined,
  exec: ToolRunContext, args: T) {
  exec.signal.throwIfAborted();
  const { evidenceChecks, candidate, authorize } = await submissionReferences(host, exec, [args]);
  try {
    const resolved = args.candidate_ref === undefined && args.read_ref === undefined ? undefined : candidate(args);
    return { input: (resolved?.input ?? args) as T, evidenceChecks, check: { pinned: resolved?.bindings, read: resolved?.read, authorize } };
  } catch (error) {
    throw proposalToolError(error);
  }
}
