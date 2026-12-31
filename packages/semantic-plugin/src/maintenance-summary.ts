import type { SessionObservation } from '@deepseek-ai/dsh-session-query';
import { defineTool, ToolArgsError, type InferValue, type ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { KnowledgeStore } from 'dsh-semantic-core';
import { pageCursor } from '../../semantic-core/src/catalog/open-changes.ts';
import { isPlainObject } from '../../semantic-core/src/document.ts';
import { inlineChangeItems, publicationComparison } from './change-verification.ts';
import type { QueryEvidenceHost } from './query-evidence.ts';
import { completedTools, priorTools } from './session-tools.ts';

type Submission = { session: string; turn: number; operation?: string; target?: string };
const changeId = (id: unknown): id is string => typeof id === 'string' && /^[0-9A-HJKMNP-TV-Z]{26}$/u.test(id);
const submit = /^submit_((asset|field|metric|domain)_proposal|proposal_batch)$/u;

type Query = ReturnType<QueryEvidenceHost['sessions']>;

// Only a successful, host-paired start in the live parent's own history can
// authorize a continuation. Names and message text never carry grants.
export async function delegatedTask(exec: ToolRunContext, id: string, query: Query) {
  if (!exec.agent || !query) return;
  using view = await query.observeSession(exec.agent.session.id, { projectionMode: 'none', signal: exec.signal });
  const history = priorTools(view, exec);
  if (!history) return;
  for (const call of history.calls) {
    if (call.data.name !== 'subagent') continue;
    const result = history.outcome(call);
    if (!result || result.failed) continue;
    const grant = result.meta;
    if (isPlainObject(grant) && grant.id === id && (grant.role === 'semantic-builder' || grant.role === 'semantic-reviewer')) return grant;
  }
}

async function scope(view: SessionObservation, exec: ToolRunContext, query: Query) {
  const history = priorTools(view, exec);
  if (!history) throw new Error('无法核实当前会话或调用，不能确认变更范围。');
  const parent = view.header.id;
  const sessions = new Set<string>([parent]);
  const writes = new Map<string, Submission>();
  const batchItems = new Map<string, string>();
  const conflicts = new Set<string>();
  const ids = new Set<string>();
  const receipt_issues = { failed: 0, unsubmitted: 0, failed_calls: 0, unknown: 0, incomplete_batches: 0 };

  // Use identical submission metadata for both roles. No model-authored
  // closing text or child transcript is used to decide publication.
  function collect(log: ReturnType<typeof completedTools>, session: string) {
    for (const call of log.calls) {
      const { name, turn } = call.data;
      const child = session === parent && name === 'subagent';
      const read = name === 'get_knowledge_change';
      if (!child && !read && !submit.test(name)) continue;
      const result = log.outcome(call);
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
        const receipt: unknown = result.meta;
        if (!isPlainObject(receipt)) throw new Error();
        if (child) {
          if (receipt.role === 'semantic-reviewer') continue;
          if (receipt.role !== 'semantic-builder' || typeof receipt.id !== 'string' || !receipt.id) throw new Error();
          sessions.add(receipt.id);
          continue;
        }
        if (!Array.isArray(receipt.changes)) throw new Error();
        for (const key of ['failed', 'unsubmitted', 'failed_calls', 'unknown'] as const) {
          const count = receipt[key] ?? 0;
          if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) throw new Error();
          receipt_issues[key] += count;
        }
        for (const row of receipt.changes) {
          if (!changeId(row?.id)) { receipt_issues.unknown++; continue; }
          const { id, document, operation } = row;
          if (row.read === 'receipt_mismatch') conflicts.add(id);
          if (receipt.batch && row.key) {
            const key = JSON.stringify([session, receipt.batch, row.key]);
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
  }
  collect(history, parent);
  for (const session of sessions) {
    if (session === parent) continue;
    try {
      using child = await query?.observeSession(session as typeof parent, { projectionMode: 'none', signal: exec.signal });
      if (!child || child.header.id !== session || child.header.parentSession !== parent ||
          child.header.origin !== 'subagent' || child.header.agentPreset !== 'semantic-builder' || child.header.isSeeded) throw new Error();
      let open = false, reported = false;
      for (const event of child.events) {
        if (event.type === 'turn/start') {
          open = true;
          reported = false;
        } else if (event.type === 'assistant/message') {
          reported = event.data.message.content.some(block => block.type === 'text' && !!block.text.trim());
        } else if (event.type === 'turn/end') {
          if (!reported || event.data.reason.kind !== 'completed') receipt_issues.incomplete_batches++;
          open = false;
        }
      }
      if (open) receipt_issues.incomplete_batches++;
      collect(completedTools(child), session);
    } catch {
      exec.signal.throwIfAborted();
      receipt_issues.incomplete_batches++;
    }
  }
  return { parent, sessions, ids, writes, conflicts, receipt_issues };
}

function summarize(store: KnowledgeStore, selection: Awaited<ReturnType<typeof scope>>, view: 'issues' | 'all', limit: number, cursor?: string) {
  const { parent, sessions, ids, writes, conflicts, receipt_issues } = selection;
  const { items, incomplete } = store.verifySessionChanges(sessions, [...ids]);
  const submitted = { total: 0, create: 0, update: 0, delete: 0, deleted: 0, published: 0, revised: 0,
    pending: 0, applying: 0, closed: 0, unverified: 0 };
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
    const { comparison, exceptions } = publicationComparison(item);
    // Only hand off member identities and change links, never child diagnostics or evidence.
    const result = { id, status, document, operation, comparison,
      ...(exceptions.length && { exceptions: exceptions.map(member => ({
        type: member.type, id: member.id, comparison: member.comparison,
        ...(member.applying && { applying: member.applying }),
        ...('later' in member && member.later && { later: member.later }),
      })) }) };
    if (!item.submitted) {
      checks++;
      return { ...result, source: 'check', verified: item.verified };
    }
    if (!expected) missing_receipts++;
    let issue = conflicts.has(id) ? 'receipt_mismatch' : undefined;
    if (!issue && !expected && session && session !== parent) {
      issue = 'receipt_missing';
    }
    const verified = item.verified && !issue;
    submitted.total++;
    submitted[operation]++;
    if (status === 'pending' || status === 'applying') submitted[status]++;
    else if (status === 'applied') {
      if (verified) submitted[operation === 'delete' ? 'deleted' : 'published']++;
      else if (!issue && comparison === 'revised') submitted.revised++;
      else submitted.unverified++;
    } else submitted.closed++;
    const joint = [];
    for (const ref of item.targets) {
      const key = ref.type + ':' + ref.id;
      objects.add(key);
      if (verified && operation !== 'delete') published.add(key);
      if (key !== target) {
        joint.push(ref);
        members.add(key);
      }
    }
    return { ...result, source: session === parent ? 'main' : 'builder', verified,
      ...(issue && { read: issue, publication_verified: item.verified }),
      ...(expected ? { first_receipt_turn: expected.turn } : { receipt_missing: true }),
      ...(joint.length && { members: joint }) };
  });
  const issues = rows.filter(row => 'read' in row || 'receipt_missing' in row || (!row.verified && row.comparison !== 'revised'));
  const visible = view === 'all' ? rows : issues;
  // Offsets count visible rows. Even a hidden publication changes the whole-session totals.
  const { offset, token } = pageCursor(rows, [parent, view, receipt_issues, incomplete], cursor, row => row);
  const end = offset + limit;
  const details = inlineChangeItems(visible.slice(offset, end).map(row => {
    if (!('document' in row)) return [row];
    const { document, members, exceptions, ...result }: typeof row & { members?: unknown } = row;
    const brief = { ...result, detail_required: true };
    return Buffer.byteLength(JSON.stringify(row)) <= 1024 ? [brief, row] : [brief];
  }));
  return { scope: 'current_session', coverage: 'not_assessed', submitted, checks, unknown,
    objects: { distinct: objects.size, joint_members: members.size, published: published.size },
    receipt_issues: { ...receipt_issues, mismatched: conflicts.size }, missing_receipts, catalog_incomplete: !!incomplete,
    total: rows.length, issues: issues.length, view, items: details,
    truncated: end < visible.length, next_cursor: end < visible.length ? token(end) : null };
}

const schema = { type: 'object', additionalProperties: true } as const;
export function maintenanceSummaryTool(store: KnowledgeStore, sessions: QueryEvidenceHost['sessions']) {
  return defineTool({
    name: 'summarize_semantic_changes',
    description: 'Recheck this session and Builders. Counts span pages, not task coverage. Checks exclude writes. Failures include replay. published=current matches, revised=linked older versions, deleted=verified removals. publication_verified checks only the snapshot. Page within view, restart if stale.',
    parameters: {
      view: { type: 'string', enum: ['issues', 'all'], description: 'Default issues skips normal revisions. Use all for later IDs. For omitted details use get_knowledge_change with view=verify.' },
      limit: { type: 'integer', description: '1–50, default 50.' }, cursor: { type: 'string' },
    },
    presentCall: () => ({ card: 'generic', kind: 'read', title: '核实本会话维护变更' }),
    output: { schema, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute({ view = 'issues', limit = 50, cursor, ...extra }, exec) {
      if (Object.keys(extra).length || (view !== 'issues' && view !== 'all') ||
          !Number.isInteger(limit) || limit < 1 || limit > 50) {
        throw new ToolArgsError(['仅支持 view（issues 或 all）、limit（1–50）和 cursor。']);
      }
      if (exec.agent?.session.header?.origin === 'subagent') throw new Error('仅限 Semantic 主会话汇总维护变更。');
      const id = exec.agent?.session.id;
      const query = sessions();
      const history = id && await query?.observeSession(id, { projectionMode: 'none', signal: exec.signal });
      if (!history) throw new Error('本会话记录不可用，不能确认变更范围。请核对原变更和开放项。');
      let selection;
      try { selection = await scope(history, exec, query); }
      finally { history[Symbol.dispose](); }
      exec.signal.throwIfAborted();
      return summarize(store, selection, view, limit, cursor) as InferValue<typeof schema>;
    },
  });
}
