export const name = 'semantic-context';
export const inject = ['systemPrompt', 'semanticInstance'];

function sentReferences(messages, previous, turn) {
  const input = messages.filter(({ source }) => source.kind === 'user');
  const retry = !input.length && messages.some(({ source }) => source.kind === 'retry');
  const continuing = previous?.turn === turn || (retry && previous?.turn === turn - 1);
  const refs = continuing ? previous.references : { ids: new Set(), length: 0, note: retry ? '重试，请核对原问题' : '' };
  for (const message of input) {
    for (const block of message.content) {
      if (block.type !== 'text') continue;
      for (const [, kind, id] of block.text.matchAll(/^知识对象 (asset|field|metric|domain): (\w[\w.-]*)[ \t]*$/gmu)) {
        if (kind !== 'asset' && !/^[0-9A-HJKMNP-TV-Z]{26}$/u.test(id)) continue;
        if (kind === 'metric' && !/^[0-7]/u.test(id)) continue;
        const ref = kind + ':' + id;
        if (refs.ids.has(ref)) continue;
        const length = refs.length + ref.length + Number(refs.ids.size > 0);
        if (length > 1024) {
          refs.note = '引用超限，请核对本轮原文';
          return refs;
        }
        refs.length = length;
        refs.ids.add(ref);
      }
    }
  }
  return refs;
}

export function apply(ctx) {
  const summaries = new WeakMap();
  ctx.systemPrompt.context({
    name: 'semantic:instance', order: 10,
    text: ({ agent }) => summaries.get(agent)?.text ?? '',
  });
  // RC.5 refreshes context after pre-step, before the first request and retries.
  ctx.on('agent/pre-step', async ({ agent, turn, signal }, next) => {
    const decision = await next();
    if (decision.kind === 'reject' || signal.aborted) return decision;
    const references = sentReferences(decision.messages, summaries.get(agent), turn);
    const label = [...references.ids, references.note].filter(Boolean).join('，') || '无';
    const boundary = ctx.semanticInstance.isEvaluation
      ? '独立评测环境。仅使用当前工作区业务文档、已授权 SQLite 和本环境知识。外部文件、附件、其他会话、题集和答题记录不可用。'
      : '';
    const text = boundary + '当前语义实例。' + ctx.semanticInstance.summary() +
      '本轮显式引用（请核实）=' + label;
    summaries.set(agent, { turn, references, text });
    return decision;
  });

  hideDeveloperContext(ctx);
}

// Shadow both halves of dsh-harness-dev-context only in the calling preset.
export function hideDeveloperContext(ctx) {
  for (const name of ['harness:source', 'app:web-surface']) {
    ctx.systemPrompt.section({ name, order: 0, text: '' });
    ctx.systemPrompt.context({ name, order: 0, text: '' });
  }
}
