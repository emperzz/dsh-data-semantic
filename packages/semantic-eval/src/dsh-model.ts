import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm/types';
import { isRecord } from './inputs.ts';
import { answerContract, type DshModelDescriptor } from './model-gateway.ts';

export type DshModelRequest = Pick<GenerateOptions, 'messages' | 'tools' | 'sessionId'>;
export class DshModelBindingError extends Error {
  readonly code: 'runtime_mismatch' | 'model_unavailable';

  constructor(code: DshModelBindingError['code']) {
    super(code);
    this.code = code;
  }
}

export type DshModelStream = (request: DshModelRequest, signal: AbortSignal) => AsyncIterable<StreamChunk>;

function text(content: unknown) {
  if (Array.isArray(content) && content.every((block) =>
    isRecord(block) && block.type === 'text' && typeof block.text === 'string')) {
    return content.map((block) => block.text).join('');
  }
}

export function checkDshModelRequest(value: unknown, model: DshModelDescriptor, session: string, question: string,
  first: boolean, contract = answerContract()!): DshModelRequest {
  if (!isRecord(value) || value.provider !== model.provider || value.model !== model.name ||
      value.sessionId !== session || 'system' in value || 'purpose' in value || 'toolHistory' in value) {
    throw new Error('model_envelope');
  }
  const tools: unknown = value.tools;
  if (!Array.isArray(tools) || !tools.every((tool) => isRecord(tool) && typeof tool.name === 'string' &&
      typeof tool.description === 'string' && isRecord(tool.parameters) && !tool.deferLoading) ||
      JSON.stringify(tools.map(({ name }) => name).sort()) !== JSON.stringify(contract.toolNames)) {
    throw new Error('model_tools');
  }
  const incoming: unknown = value.messages;
  if (!Array.isArray(incoming) || !incoming.every(isRecord)) throw new Error('model_messages');
  // Native read requires DSH's working-directory service. Its fixed cwd reminder is
  // local harness metadata; only the frozen question is sent to the model.
  const cwd = 'Current working directory: "/state/work".';
  const messages = contract.toolNames.includes('read') ? incoming.filter(message =>
    !(message.role === 'user' && isRecord(message.source) && message.source.kind === 'runtime-context' &&
      text(message.content) === '<system-reminder>\nThe following information describes your current session:\n\n' + cwd + '\n</system-reminder>')) : incoming;
  const [system, user, ...history] = messages;
  if (system?.role !== 'system' || text(system.content) !== contract.prompt) throw new Error('model_system_prompt');
  if (user?.role !== 'user' || text(user.content) !== question || (first && history.length) ||
      history.some(({ role, content }) => !Array.isArray(content) || !content.every((block) => isRecord(block) &&
        (block.type === 'text' && typeof block.text === 'string' || role === 'assistant' &&
          (block.type === 'reasoning' && typeof block.text === 'string' ||
           block.type === 'tool-call' && contract.toolNames.includes(block.name as string) &&
           typeof block.id === 'string' && typeof block.arguments === 'string'))) ||
        (role !== 'assistant' && role !== 'tool'))) {
    throw new Error('model_messages');
  }
  return { messages: messages as unknown as DshModelRequest['messages'], tools, sessionId: session as DshModelRequest['sessionId'] };
}
