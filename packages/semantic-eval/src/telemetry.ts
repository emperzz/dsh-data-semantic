import { isRecord, submission } from './bird.ts';
import { queryReference } from '../headless/query-reference.ts';
type ToolArguments = { database_id?: string; sql?: string; max_rows?: number };
type ObservedCall = { name: string; call_id: string; status?: string; arguments?: unknown;
  description?: string; semantic?: string; delivered?: boolean };

export function descriptionScope(args: unknown) {
  if (!isRecord(args)) return {};
  const scope: Record<string, string | number> = {};
  for (const key of ['database_id', 'table', 'column']) {
    if (typeof args[key] === 'string') scope[key] = args[key].slice(0, 1024);
  }
  if (typeof args.cursor === 'number') scope.cursor = args.cursor;
  return scope;
}

export function submittedAnswer(calls: ObservedCall[], key: string) {
  const accepted = calls.filter(({ name, status }) => name === 'submit_answer' && status === 'completed');
  if (accepted.length !== 1) return null;
  const [submit] = accepted;
  if (calls.filter(({ call_id }) => call_id === submit.call_id).length !== 1) return null;
  const args = submit.arguments;
  if (!isRecord(args) || Object.keys(args).length !== 1) return null;
  if (args.abstain === true) return { abstain: true } as const;
  if (typeof args.query_ref !== 'string' || !args.query_ref) return null;
  const matching = calls.filter(({ call_id }) => queryReference(key, call_id) === args.query_ref);
  if (matching.length !== 1) return null;
  const [query] = matching;
  if (query.name !== 'query_sqlite' || query.status !== 'completed' || calls.indexOf(query) >= calls.indexOf(submit) ||
      !isRecord(query.arguments)) return null;
  return submission({ database_id: query.arguments.database_id, sql: query.arguments.sql }) ?? null;
}

export function observedSuccessfulQuery(calls: unknown, databaseId: string, sql: string): boolean {
  if (!Array.isArray(calls)) return false;
  const matches = new Map<string, boolean>();
  for (const call of calls) {
    if (!isRecord(call) || typeof call.call_id !== 'string' || !call.call_id) continue;
    const args = call.arguments;
    matches.set(call.call_id, !matches.has(call.call_id) && call.name === 'query_sqlite' && call.status === 'completed' &&
      isRecord(args) && args.database_id === databaseId && args.sql === sql);
  }
  return [...matches.values()].includes(true);
}

export function observeQueryArguments(id: string, args: unknown, observed: Map<string, ToolArguments>) {
  if (observed.has(id) || !isRecord(args)) return;
  observed.set(id, {
    ...(typeof args.database_id === 'string' && { database_id: args.database_id.slice(0, 1024) }),
    ...(typeof args.sql === 'string' && { sql: args.sql.slice(0, 20_000) }),
    ...(typeof args.max_rows === 'number' && { max_rows: args.max_rows }),
  });
}
