import { isRecord, submission } from './bird.ts';
import { queryReference } from '../headless/query-reference.ts';
import { type Protocol } from './model-gateway.ts';

function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

// Providers send cumulative usage for one request. Record the latest values once,
// without retaining response text or altering the event stream sent to DSH.
export function streamUsage(protocol: Protocol) {
  const decoder = new TextDecoder();
  let buffer = '';
  let input: number | undefined;
  let output: number | undefined;
  let cacheCreation: number | undefined;
  let cacheRead: number | undefined;
  function observe(frame: string) {
    const data = frame.split(/\r?\n/u).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
    if (!data || data === '[DONE]') return;
    let event: unknown;
    try { event = JSON.parse(data); } catch { return; }
    if (!isRecord(event)) return;
    if (protocol === 'openai' && isRecord(event.usage)) {
      input = tokenCount(event.usage.prompt_tokens) ?? input;
      output = tokenCount(event.usage.completion_tokens) ?? output;
    }
    if (protocol === 'anthropic') {
      const usage = event.type === 'message_start' && isRecord(event.message) ? event.message.usage :
        event.type === 'message_delta' ? event.usage : undefined;
      if (isRecord(usage)) {
        input = tokenCount(usage.input_tokens) ?? input;
        output = tokenCount(usage.output_tokens) ?? output;
        cacheCreation = tokenCount(usage.cache_creation_input_tokens) ?? cacheCreation;
        cacheRead = tokenCount(usage.cache_read_input_tokens) ?? cacheRead;
      }
    }
  }
  return {
    push(chunk: Uint8Array) {
      const frames = (buffer + decoder.decode(chunk, { stream: true })).split(/\r?\n\r?\n/u);
      buffer = frames.pop() ?? '';
      for (const frame of frames) observe(frame);
    },
    finish() {
      observe(buffer + decoder.decode());
      return { input, output, cacheCreation, cacheRead };
    },
  };
}

type ToolArguments = { database_id?: string; sql?: string; max_rows?: number };
type ObservedCall = { name: string; call_id: string; status?: string; arguments?: unknown };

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

export function observeToolArguments(payload: unknown, protocol: Protocol, observed: Map<string, ToolArguments>) {
  if (!isRecord(payload) || !Array.isArray(payload.messages)) return;
  for (const turn of payload.messages) {
    if (!isRecord(turn) || turn.role !== 'assistant') continue;
    const calls: unknown = protocol === 'openai' ? turn.tool_calls : turn.content;
    if (!Array.isArray(calls)) continue;
    for (const call of calls) {
      if (!isRecord(call) || typeof call.id !== 'string' || observed.has(call.id)) continue;
      let args: unknown;
      if (protocol === 'openai' && call.type === 'function' && isRecord(call.function) && typeof call.function.arguments === 'string') {
        try { args = JSON.parse(call.function.arguments); } catch { continue; }
      } else if (protocol === 'anthropic' && call.type === 'tool_use') {
        args = call.input;
      }
      if (!isRecord(args)) continue;
      observed.set(call.id, {
        ...(typeof args.database_id === 'string' && { database_id: args.database_id.slice(0, 1024) }),
        ...(typeof args.sql === 'string' && { sql: args.sql.slice(0, 20_000) }),
        ...(typeof args.max_rows === 'number' && { max_rows: args.max_rows }),
      });
    }
  }
}
