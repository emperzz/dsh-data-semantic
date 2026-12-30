import { isDeepStrictEqual } from 'node:util';
import type { SessionObservation } from '@deepseek-ai/dsh-session-query';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';

const validPosition = (value: number) => Number.isSafeInteger(value) && value >= 0;

// Bind the current invocation and index native pairs once. A missing result is significant for write recovery.
export function priorTools(view: SessionObservation, exec: ToolRunContext) {
  const { events, inheritedEventCount } = view;
  const calls = Map.groupBy(events.filter(event => event.type === 'tool/call'), e => e.data.callId);
  const submits = calls.get(exec.callId);
  if (view.header.id !== exec.agent?.session.id || submits?.length !== 1 || !exec.callId ||
      !validPosition(inheritedEventCount) || !validPosition(view.cursor)) return;
  const [submit] = submits;
  if (submit.data.name !== exec.name || ![submit.seq, submit.data.turn, submit.data.step].every(validPosition) ||
      submit.seq < inheritedEventCount || submit.seq > view.cursor ||
      !isDeepStrictEqual(JSON.parse(submit.data.arguments), exec.arguments)) return;

  return completedTools(view, submit.seq, calls);
}

// For a verified direct child there is no current parent call in the child's log.
export function completedTools(view: SessionObservation, before = Infinity,
  calls = Map.groupBy(view.events.filter(event => event.type === 'tool/call'), e => e.data.callId)) {
  const { events, inheritedEventCount } = view;
  const results = events.filter(event => event.type === 'tool/result');
  const byCall = Map.groupBy(results, e => e.data.message.toolCallId);
  const bySource = new Map<number, number>();
  for (const result of results) for (const seq of result.sourceEventSeqs ?? []) {
    bySource.set(seq, (bySource.get(seq) ?? 0) + 1);
  }

  function outcome(call: Extract<(typeof events)[number], { type: 'tool/call' }>) {
    const { callId, turn, step } = call.data;
    if (!callId || calls.get(callId)?.length !== 1 || ![call.seq, turn, step].every(validPosition)) return;
    const pairs = byCall.get(callId);
    if (pairs?.length !== 1 || bySource.get(call.seq) !== 1) return;
    const result = pairs[0];
    const message = result.data.message;
    if (!validPosition(result.seq) || result.seq <= call.seq || result.seq >= before || result.sourceEventSeqs?.length !== 1 ||
        result.sourceEventSeqs[0] !== call.seq || result.data.turn !== turn || result.data.step !== step ||
        message.role !== 'tool' || message.source.kind !== 'tool' || message.source.callId !== callId ||
        message.toolCallId !== callId) return;
    if (message.isError === true) return { failed: true as const };
    if (message.isError !== false || result.data.error !== undefined ||
        message.content.length !== 1 || message.content[0].type !== 'text') return;
    return { failed: false as const, seq: result.seq, text: message.content[0].text, meta: result.data.meta };
  }
  return {
    calls: events.filter(e => e.type === 'tool/call').filter(call =>
      call.seq >= inheritedEventCount && call.seq < before),
    outcome,
  };
}
