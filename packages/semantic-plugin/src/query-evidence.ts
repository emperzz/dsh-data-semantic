import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { SessionObservation, SessionQueryEngine } from '@deepseek-ai/dsh-session-query';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { SQLiteResult, SQLiteSources } from 'dsh-semantic-core';
import type { QueryEvidenceResolver } from '../../semantic-core/src/catalog/store-shared.ts';
import { isPlainObject } from '../../semantic-core/src/document.ts';
import { candidateResolver, collectCandidates, type Candidates, type ProposalGuard } from './candidate-reference.ts';
import { proposalToolError } from './proposal-tool-parameters.ts';

type Query = { database_id: string; sql: string; max_rows?: number };

export interface QueryEvidenceHost {
  sources: SQLiteSources;
  sessions: () => Pick<SessionQueryEngine, 'observeSession'> | undefined;
  allowed: (exec: ToolRunContext, database: string) => boolean;
  guard?: ProposalGuard;
}

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
}

// A lookup key, never authority. Only the host's original event pair can establish a receipt.
export function queryReference(session: string, call: string, args: Query, snapshot: string, result: SQLiteResult) {
  return 'q_' + digest([session, call, args.database_id, args.sql, args.max_rows, snapshot,
    result.columns, result.rows, result.returned_rows, result.truncated, result.truncation_reason]);
}

// Deliberately accept only an entire, unfiltered, single-table count projection.
// Never copy arbitrary SQL, output labels, expressions or cells from a short result.
function countFacts(sql: string, result: SQLiteResult): string {
  // Non-ASCII whitespace can be part of an unquoted SQLite identifier.
  if (result.truncated || result.rows.length !== 1 || result.columns.length > 8 || /[^\t\n\r\f -~]/u.test(sql)) return '';
  // SQLite's workbench reader disables double-quoted string literals.
  const select = /^\s*select\s+([^;]{1,2048}?)\s+from\s+([a-z_]\w{0,63}|"[a-z_]\w{0,63}")\s*;?\s*$/iu.exec(sql);
  if (!select) return '';
  const expressions = select[1].split(',');
  if (expressions.length !== result.columns.length) return '';
  const facts: string[] = [];
  for (const [index, expression] of expressions.entries()) {
    const match = /^\s*count\s*\(\s*(distinct\s+)?(\*|[a-z_]\w{0,63}|"[a-z_]\w{0,63}")\s*\)(?:\s+(?:as\s+)?(?:[a-z_]\w{0,63}|"[a-z_]\w{0,63}"))?\s*$/iu.exec(expression);
    const value = result.rows[0][index];
    if (!match || typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return '';
    if (/^(?:null|true|false|current_date|current_time|current_timestamp)$/iu.test(match[2])) return '';
    facts.push('#' + (index + 1) + ' COUNT(' + (match[1] ? 'DISTINCT ' : '') + match[2] + ')=' + value);
  }
  return ' · ' + select[2] + ' ' + facts.join(', ');
}

type Receipt = { database: string; snapshot: string; locator: string };
const unavailable = { code: 'QUERY_SESSION_UNAVAILABLE', message: '无法读取本次提交所在会话的事件，请在原会话重试。' };
const invalid = { code: 'QUERY_REFERENCE', message: '找不到本会话提交前唯一且匹配的成功查询回执，请核对 query_ref 或重新查证。' };

const validPosition = (value: number) => Number.isSafeInteger(value) && value >= 0;

function receipts(view: SessionObservation, exec: ToolRunContext, wanted: Set<string>, refs: Set<string>) {
  const { events, inheritedEventCount } = view;
  const calls = Map.groupBy(events.filter(event => event.type === 'tool/call'), e => e.data.callId);
  const submits = calls.get(exec.callId);
  if (view.header.id !== exec.agent?.session.id || submits?.length !== 1 || !exec.callId ||
      !validPosition(inheritedEventCount) || !validPosition(view.cursor)) return;
  const [submit] = submits;
  if (submit.data.name !== exec.name || ![submit.seq, submit.data.turn, submit.data.step].every(validPosition) ||
      submit.seq < inheritedEventCount || submit.seq > view.cursor ||
      !isDeepStrictEqual(JSON.parse(submit.data.arguments), exec.arguments)) return;

  const results = events.filter(event => event.type === 'tool/result');
  const byCall = Map.groupBy(results, e => e.data.message.toolCallId);
  const bySource = new Map<number, number>();
  for (const result of results) for (const seq of result.sourceEventSeqs ?? []) {
    bySource.set(seq, (bySource.get(seq) ?? 0) + 1);
  }
  const found = new Map<string, Receipt>();
  const candidates: Candidates = new Map();
  for (const group of calls.values()) {
    if (found.size === wanted.size && candidates.size === refs.size) break;
    if (group.length !== 1) continue;
    const [call] = group;
    const { callId, name, turn, step } = call.data;
    if ((name !== 'query_sqlite' && name !== 'validate_knowledge_candidate') ||
        !callId || ![call.seq, turn, step].every(validPosition) || call.seq < inheritedEventCount || call.seq >= submit.seq) continue;
    const pairs = byCall.get(callId);
    if (pairs?.length !== 1 || bySource.get(call.seq) !== 1) continue;
    const result = pairs[0];
    const message = result.data.message;
    if (!validPosition(result.seq) || result.seq <= call.seq || result.seq >= submit.seq || result.sourceEventSeqs?.length !== 1 ||
        result.sourceEventSeqs[0] !== call.seq || result.data.turn !== turn || result.data.step !== step ||
        message.role !== 'tool' || message.source.kind !== 'tool' || message.source.callId !== callId ||
        message.toolCallId !== callId || message.isError !== false || result.data.error !== undefined ||
        message.content.length !== 1 || message.content[0].type !== 'text') continue;
    try {
      if (name === 'validate_knowledge_candidate') {
        if (candidates.size < refs.size) {
          const text = message.content[0].text;
          collectCandidates(view.header.id, callId, JSON.parse(call.data.arguments),
            JSON.parse(text.slice(text.lastIndexOf('\n') + 1)), refs, candidates);
        }
        continue;
      }
      if (found.size === wanted.size) continue;
      const body: SQLiteResult & { query_ref: string; snapshot_id: string } = JSON.parse(message.content[0].text);
      if (!wanted.has(body.query_ref)) continue;
      const args: Query = JSON.parse(call.data.arguments);
      if (typeof args.database_id !== 'string' || typeof args.sql !== 'string' ||
          typeof body.snapshot_id !== 'string' || !/^[a-f0-9]{24}$/u.test(body.snapshot_id) ||
          !Array.isArray(body.columns) || !body.columns.every(c => typeof c === 'string') ||
          !Array.isArray(body.rows) || body.returned_rows !== body.rows.length ||
          !body.rows.every(row => Array.isArray(row) && row.length === body.columns.length) ||
          typeof body.truncated !== 'boolean' ||
          (body.truncated ? !['row_limit', 'byte_limit'].includes(body.truncation_reason) : body.truncation_reason !== undefined) ||
          queryReference(view.header.id, callId, args, body.snapshot_id, body) !== body.query_ref) continue;
      const locator = 'query_sqlite seq=' + call.seq + '→' + result.seq + ' db=' + digest(args.database_id) +
        ' snapshot=' + body.snapshot_id + ' returned_rows=' + body.returned_rows +
        ' truncated=' + body.truncated + (body.truncated ? ' (' + body.truncation_reason + ')' : '') +
        countFacts(args.sql, body);
      found.set(body.query_ref, { database: args.database_id, snapshot: body.snapshot_id, locator });
    } catch {
      // A malformed or spilled result cannot establish facts for this reference.
    }
  }
  return { queries: found, candidates };
}

// Observe once outside the write lock. Resolve only when the store actually accepts a new item.
export async function submissionReferences(host: QueryEvidenceHost | undefined, exec: ToolRunContext,
  proposals: readonly Record<string, unknown>[]) {
  const wanted = new Set<string>();
  const refs = new Set<string>();
  for (const { evidence, candidate_ref } of proposals) {
    if (typeof candidate_ref === 'string') refs.add(candidate_ref);
    if (!Array.isArray(evidence)) continue;
    for (const item of evidence) {
      if (isPlainObject(item) && item.source === 'query_log' && typeof item.query_ref === 'string') wanted.add(item.query_ref);
    }
  }
  const session = exec.agent?.session.id;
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
    const receipt = found.queries.get(reference);
    if (!receipt) return invalid;
    try {
      if (!host.allowed(exec, receipt.database)) return { code: 'QUERY_TOOL_UNAVAILABLE', message: '当前执行范围不允许使用 query_sqlite。' };
      if (host.sources.currentSnapshotId(receipt.database) !== receipt.snapshot) {
        return { code: 'QUERY_SNAPSHOT_CHANGED', message: '查询时的快照已变化，请重新查证后再提交。' };
      }
    } catch {
      return { code: 'QUERY_SOURCE_UNAVAILABLE', message: '查询来源已超出配置范围或当前不可用。' };
    }
    return { locator: receipt.locator };
  };
  return { queryEvidence, candidate: candidateResolver(exec, found?.candidates, host?.guard) };
}

export async function singleSubmission<T extends Record<string, unknown>>(host: QueryEvidenceHost | undefined,
  exec: ToolRunContext, args: T) {
  exec.signal.throwIfAborted();
  const { queryEvidence, candidate } = await submissionReferences(host, exec, [args]);
  try {
    const input = args.candidate_ref === undefined ? args : candidate(args);
    return { input: input as T, queryEvidence };
  } catch (error) {
    throw proposalToolError(error);
  }
}
