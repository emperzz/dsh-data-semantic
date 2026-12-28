import { isDeepStrictEqual } from 'node:util';
import { createAssistantMessage, createSystemMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm';
import { Session, SessionId, type SessionEvent, type SessionEventInput } from '@deepseek-ai/dsh-session';
import type { AnswerSession } from '../../semantic-eval/src/container.ts';
import type { ReviewReplay } from './evaluation-host.ts';

// Each SQL call in the published trace is followed by its result. Never execute it again.
export function reviewSession({ trace, replay }: ReviewReplay): AnswerSession {
  const id = SessionId(replay.id);
  const source = { provider: replay.provider, model: replay.model };
  const append = { surfaceOp: 'append' } as const;
  let position = { turn: 1, step: 1 };
  const inputs: SessionEventInput[] = [['turn/start', { turn: 1 }], ['step/start', position]];
  for (let i = 0; i < trace.length; i++) {
    const { role, text } = trace[i];
    const content = [{ type: 'text' as const, text }];
    if (role === 'system') {
      inputs.push(['system/message', { ...position, message: createSystemMessage(text) }, append]);
    } else if (role === 'user') {
      inputs.push(['user/message', createUserMessage({ source: { kind: 'user' }, content }), append]);
    } else if (role === 'assistant') {
      const call = text.startsWith('query_sqlite ') && trace[i + 1]?.role === 'tool'
        ? { type: 'tool-call' as const, id: ToolCallId(String(i)), name: 'query_sqlite', arguments: text.slice('query_sqlite '.length) }
        : undefined;
      const message = createAssistantMessage({ source, content: call ? [call] : content });
      inputs.push(['assistant/message', { ...position, message, stream: [] }, append]);
      if (call) {
        const result = trace[++i].text;
        const reply = createToolResultMessage({ callId: call.id, content: [{ type: 'text', text: result }],
          isError: result.startsWith('{"error":') });
        inputs.push(['tool/call', { ...position, callId: call.id, name: call.name, arguments: call.arguments }],
          ['tool/result', { ...position, message: reply }, append], ['step/end', position]);
        position = { turn: 1, step: position.step + 1 };
        inputs.push(['step/start', position]);
      }
    } else throw new Error('Invalid review transcript');
  }
  inputs.push(['step/end', position], ['turn/end', { turn: 1, reason: { kind: 'completed' } }]);
  return { id, createdAt: Date.now(), events: Session.create(id).append(inputs) };
}

// DSH assigns fresh message IDs and timestamps on every reconstruction.
function replayContent({ time, ...event }: SessionEvent) {
  if (event.type === 'user/message') return { ...event, data: { ...event.data, id: undefined } };
  if (event.type === 'system/message' || event.type === 'assistant/message' || event.type === 'tool/result') {
    return { ...event, data: { ...event.data, message: { ...event.data.message, id: undefined } } };
  }
  return event;
}

export function matchesReview(events: readonly SessionEvent[], expected: readonly SessionEvent[]) {
  // Opening a read-only archive in DSH can append restore boundaries and policy metadata.
  // They may follow the complete replay, but cannot replace an event or add another turn.
  return events.length >= expected.length && events.slice(expected.length).every(event =>
    ['session/end-seed', 'permission/preset', 'sandbox/mode', 'approval/policy'].includes(event.type)) &&
    expected.every((event, i) => isDeepStrictEqual(replayContent(events[i]), replayContent(event)));
}
