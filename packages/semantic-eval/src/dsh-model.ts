import { hash } from 'node:crypto';
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm/types';
import { isRecord } from './inputs.ts';
import { answerContract, type DshModelDescriptor } from './model-gateway.ts';

// Import only the purpose declaration, not Headless's server-side session services.
import type {} from '@deepseek-ai/dsh-compaction-basic/src/types.ts';

export const relayFailureLabels = {
  model_request_too_large: '答题中继请求超过缓冲上限',
  model_envelope: '答题请求的模型、会话或调用配置不匹配',
  model_tools: '答题工具与策略不匹配',
  model_system_prompt: '答题指令与执行计划不匹配',
  model_messages: '题目或会话消息不符合答题约定',
  model_compaction: '上下文压缩请求不符合答题约定',
  invalid_model_request: '答题中继请求无效',
};

export type DshModelRequest = Pick<GenerateOptions, 'messages' | 'tools' | 'sessionId' | 'purpose'>;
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

// Pinned DSH compaction-basic/src/summarizer.ts: validate the two non-exported
// strings without duplicating the prompts. The Docker test exercises both.
const compactionInstruction = '3b7aa71f525b9a82afc2f1747c4434ceb7b3bc1fadf8b64c37c4e97db70d074b';
const checkpointOpening = '7986ebcdf3457b678a1d08a59d9ec746ade700b5a5cb036c72284169103aca2d';

function repeatReminder(source: unknown, content: unknown, tools: readonly string[]) {
  if (!isRecord(source) || source.kind !== 'repeat-tool-reminder' || source.form !== 'notice' ||
      typeof source.summary !== 'string') return false;
  const [name, count] = source.summary.split(' × ');
  const notice = text(content);
  return tools.includes(name) && /^\d+$/.test(count) && notice !== undefined &&
    (notice.startsWith('You are repeating the exact same tool call with identical arguments.') ||
      notice.startsWith(`Repeated tool call detected:\n- tool: ${name}\n- consecutive_calls: ${count}\n- arguments: `));
}

export function checkDshModelRequest(value: unknown, model: DshModelDescriptor, session: string, question: string,
  first: boolean, contract = answerContract()!, summaries?: ReadonlySet<string>, domains?: string): DshModelRequest {
  if (!isRecord(value) || value.provider !== model.provider || value.model !== model.name ||
      value.sessionId !== session || 'system' in value || 'toolHistory' in value) {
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
  const request: DshModelRequest = { messages: messages as unknown as DshModelRequest['messages'], tools,
    sessionId: session as DshModelRequest['sessionId'] };
  if (!first && value.purpose === 'compaction') {
    const instruction = history.pop();
    if (instruction?.role !== 'user' || hash('sha256', text(instruction.content) ?? '') !== compactionInstruction) {
      throw new Error('model_compaction');
    }
    request.purpose = 'compaction';
  } else if ('purpose' in value) throw new Error('model_envelope');
  const checkpoint = !first && user?.role === 'user' && isRecord(user.source) && user.source.kind === 'compact-checkpoint' &&
      typeof user.source.compactionId === 'string' && Array.isArray(user.content) &&
      hash('sha256', text(user.content.slice(0, 1)) ?? '') === checkpointOpening &&
      summaries?.has(hash('sha256', text(user.content.slice(1, -1)) ?? '')) &&
      text(user.content.slice(-1)) === '</compacted-summary>';
  if (checkpoint) {
    // The checkpoint replaces the original user message. Keep the frozen question visible.
    request.messages = [request.messages[0], { role: 'user', content: [{ type: 'text', text: question }] }, ...request.messages.slice(1)];
  } else if (user?.role !== 'user' || text(user.content) !== question) throw new Error('model_messages');
  // A second compaction can summarize only the authenticated checkpoint.
  if (domains && !(checkpoint && request.purpose === 'compaction' && !history.length)) {
    // RC.5 appends a fresh snapshot after compaction. Validate it in place,
    // keeping the original context in the messages forwarded to the model.
    const index = history.findIndex(message => isRecord(message.source) && message.source.kind === 'runtime-context');
    if (!contract.toolNames.includes('get_knowledge') || index < 0) throw new Error('model_messages');
    const [context] = history.splice(index, 1);
    const source = context.source;
    const intro = checkpoint
      ? 'The following information describes your current session. It replaces earlier versions of this context, including any retained in conversation summaries.'
      : 'The following information describes your current session:';
    if (context.role !== 'user' || !isRecord(source) || source.form !== 'snapshot' ||
        !Array.isArray(source.sections) || source.sections.length !== 1 ||
        source.sections[0]?.name !== 'semantic:domains' || source.sections[0].text !== domains ||
        text(context.content) !== `<system-reminder>\n${intro}\n\n${domains}\n</system-reminder>`) {
      throw new Error('model_messages');
    }
  }
  if (first && history.length) throw new Error('model_messages');
  for (const { role, content, source } of history) {
    if (role === 'user' && repeatReminder(source, content, contract.toolNames)) continue;
    if ((role !== 'assistant' && role !== 'tool') || !Array.isArray(content) ||
        !content.every((block) => isRecord(block) &&
          (block.type === 'text' && typeof block.text === 'string' || role === 'assistant' &&
            (block.type === 'reasoning' && typeof block.text === 'string' ||
             block.type === 'tool-call' && contract.toolNames.includes(block.name as string) &&
             typeof block.id === 'string' && typeof block.arguments === 'string')))) {
      throw new Error('model_messages');
    }
  }
  return request;
}
