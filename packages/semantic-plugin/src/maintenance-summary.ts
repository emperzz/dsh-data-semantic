import type { SessionObservation } from '@deepseek-ai/dsh-session-query';
import { defineTool, ToolArgsError, type InferValue, type ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { KnowledgeStore } from 'dsh-semantic-core';
import { pageCursor } from '../../semantic-core/src/catalog/open-changes.ts';
import { isPlainObject } from '../../semantic-core/src/document.ts';
import type { QueryEvidenceHost } from './query-evidence.ts';
import { priorTools } from './session-tools.ts';

type Submission = { session: string; turn: number; operation?: string; target?: string };
const changeId = (id: unknown): id is string => typeof id === 'string' && /^[0-9A-HJKMNP-TV-Z]{26}$/u.test(id);
const submit = /^submit_(asset_creation|asset_import|asset_update|(field|metric|domain)_proposal|proposal_batch)$/u;

// Only the parent's own native results are read. In particular, no child transcript or
// model-authored note can select a session or supply a publication decision.
function scope(view: SessionObservation, exec: ToolRunContext) {
  const history = priorTools(view, exec);
  if (!history) throw new Error('无法核实当前会话或调用，不能确认变更范围。');
  const parent = view.header.id;
  const sessions = new Set<string>([parent]);
  const truncated = new Set<string>();
  const writes = new Map<string, Submission>();
  const batchItems = new Map<string, string>();
  const conflicts = new Set<string>();
  const ids = new Set<string>();
  const receipt_issues = { failed: 0, unsubmitted: 0, failed_calls: 0, unknown: 0, incomplete_batches: 0, truncated_batches: 0 };
  for (const call of history.calls) {
    const { name, turn } = call.data;
    const child = name === 'maintain_semantic_batch';
    const read = name === 'get_knowledge_change';
    if (!child && !read && !submit.test(name)) continue;
    const result = history.outcome(call);
    if (!result || result.failed) {
      if (child) receipt_issues.incomplete_batches++;
      if (result?.failed) receipt_issues.failed_calls++;
      else receipt_issues.unknown++;
      continue;
    }
    try {
      if (read) {
        const { id, ids: list } = JSON.parse(call.data.arguments);
        for (const key of list ?? [id]) {
          if (changeId(key)) ids.add(key);
          else receipt_issues.unknown++;
        }
        continue;
      }
      const receipt = child ? JSON.parse(result.text) : result.meta;
      if (!isPlainObject(receipt) || !Array.isArray(receipt.changes)) throw new Error();
      let session: string = parent;
      if (child) {
        const id = receipt.session_id;
        if (typeof id !== 'string' || !id || result.meta !== id || sessions.has(id) ||
            !Array.isArray(receipt.checks)) throw new Error();
        session = id;
        sessions.add(session);
        if (receipt.truncated) {
          receipt_issues.truncated_batches++;
          truncated.add(session);
        }
        if (receipt.stop !== 'completed' || !receipt.notes) receipt_issues.incomplete_batches++;
        for (const row of receipt.checks) {
          if (changeId(row?.id)) ids.add(row.id);
          else receipt_issues.unknown++;
        }
      }
      for (const key of ['failed', 'unsubmitted', 'failed_calls', 'unknown'] as const) {
        const count = receipt[key] ?? 0;
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) throw new Error();
        receipt_issues[key] += count;
      }
      for (const row of receipt.changes) {
        if (!changeId(row?.id)) { receipt_issues.unknown++; continue; }
        const { id, document, operation } = row;
        if (row.read === 'receipt_mismatch') conflicts.add(id);
        if (!child && receipt.batch && row.key) {
          const key = JSON.stringify([receipt.batch, row.key]);
          const original = batchItems.get(key);
          if (original && original !== id) {
            conflicts.add(original);
            conflicts.add(id);
          } else batchItems.set(key, id);
        }
        const target = document && document.type + ':' + document.id;
        ids.add(id);
        const previous = writes.get(id);
        if (!previous) writes.set(id, { session, turn, operation, target });
        else if (previous.session !== session || previous.operation !== operation || previous.target !== target) conflicts.add(id);
      }
    } catch {
      if (child) receipt_issues.incomplete_batches++;
      receipt_issues.unknown++;
    }
  }
  return { parent, sessions, ids, writes, conflicts, receipt_issues, truncated };
}

function summarize(store: KnowledgeStore, selection: ReturnType<typeof scope>, limit: number, cursor?: string) {
  const { parent, sessions, ids, writes, conflicts, receipt_issues } = selection;
  const { items, incomplete } = store.verifySessionChanges(sessions, [...ids]);
  const submitted = { total: 0, create: 0, update: 0, published: 0, pending: 0, applying: 0, closed: 0, unverified: 0 };
  const objects = new Set<string>(), published = new Set<string>(), members = new Set<string>();
  let checks = 0, unknown = 0, missing_receipts = 0;
  const rows = items.map(item => {
    const { id, read } = item;
    const expected = writes.get(id);
    if (!('targets' in item) || !item.targets) {
      unknown++;
      return { id, read: conflicts.has(id) ? 'receipt_mismatch' : read, source: 'unknown', verified: false };
    }
    const { document, status, operation, dsh_session_id: session } = item;
    const target = document.type + ':' + document.id;
    if (expected && (!item.submitted || expected.session !== session || (expected.operation && operation !== expected.operation) ||
        (expected.target && expected.target !== target))) {
      conflicts.add(id);
      unknown++;
      return { id, read: 'receipt_mismatch', source: 'unknown', verified: false, publication_verified: item.verified };
    }
    if (!item.submitted || operation === 'delete') {
      checks++;
      return { id, source: 'check', status, verified: item.verified, document, operation };
    }
    if (!expected) missing_receipts++;
    // A builder can run out of room before it can report a known conflict.
    const issue = conflicts.has(id) ? 'receipt_mismatch' :
      !expected && session && selection.truncated.has(session) ? 'receipt_truncated' : undefined;
    const verified = item.verified && !issue;
    submitted.total++;
    submitted[operation]++;
    if (status === 'pending' || status === 'applying') submitted[status]++;
    else if (status === 'applied') submitted[verified ? 'published' : 'unverified']++;
    else submitted.closed++;
    const joint = [];
    for (const ref of item.targets) {
      const key = ref.type + ':' + ref.id;
      objects.add(key);
      if (verified) published.add(key);
      if (key !== target) {
        joint.push(ref);
        members.add(key);
      }
    }
    return { id, source: session === parent ? 'main' : 'builder', status, verified, document, operation,
      ...(issue && { read: issue, publication_verified: item.verified }),
      ...(expected ? { first_receipt_turn: expected.turn } : { receipt_missing: true }),
      ...(joint.length && { members: joint }) };
  });
  const { offset, token } = pageCursor(rows, [parent, receipt_issues, incomplete], cursor, row => row);
  const end = offset + limit;
  const details = rows.slice(offset, end).map(row => Buffer.byteLength(JSON.stringify(row)) <= 1024 ? row :
    { id: row.id, source: row.source, status: row.status, verified: row.verified, ...(row.read && { read: row.read }), detail_required: true });
  return { scope: 'current_session', coverage: 'not_assessed', submitted, checks, unknown,
    objects: { distinct: objects.size, joint_members: members.size, published: published.size },
    receipt_issues: { ...receipt_issues, mismatched: conflicts.size }, missing_receipts, catalog_incomplete: !!incomplete,
    total: rows.length, items: details, truncated: end < rows.length, next_cursor: end < rows.length ? token(end) : null };
}

const schema = { type: 'object', additionalProperties: true } as const;
export function maintenanceSummaryTool(store: KnowledgeStore, sessions: QueryEvidenceHost['sessions']) {
  return defineTool({
    name: 'summarize_semantic_changes',
    description: 'Recheck writes across this session and its Builder batches. Counts span all pages and turns. Checks are separate. Failed receipts include replay. First receipt turn may be later than acceptance. For receipt_mismatch or receipt_truncated, publication_verified checks only the approved snapshot. No coverage inference. Follow next_cursor, read detail_required by change ID.',
    parameters: { limit: { type: 'integer', description: '1–50 changes, default 20.' }, cursor: { type: 'string' } },
    presentCall: () => ({ card: 'generic', kind: 'read', title: '核实本会话维护变更' }),
    output: { schema, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute({ limit = 20, cursor, ...extra }, exec) {
      if (Object.keys(extra).length || !Number.isInteger(limit) || limit < 1 || limit > 50) {
        throw new ToolArgsError(['仅支持 limit（1–50）和 cursor。']);
      }
      if (exec.agent?.session.header?.origin === 'subagent') throw new Error('仅限 Semantic 主会话汇总维护变更。');
      const id = exec.agent?.session.id;
      const view = id && await sessions()?.observeSession(id, { projectionMode: 'none', signal: exec.signal });
      if (!view) throw new Error('本会话记录不可用，不能确认变更范围。请核对原变更和开放项。');
      let selection;
      try { selection = scope(view, exec); }
      finally { view[Symbol.dispose](); }
      exec.signal.throwIfAborted();
      return summarize(store, selection, limit, cursor) as InferValue<typeof schema>;
    },
  });
}
