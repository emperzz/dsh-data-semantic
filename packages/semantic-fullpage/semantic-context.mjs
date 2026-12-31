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
  registerSemanticContext(ctx);
  const summaries = new WeakMap();
  ctx.systemPrompt.context({
    name: 'semantic:instance', order: 10,
    text: ({ agent }) => summaries.get(agent)?.text ?? '',
  });
  ctx.on('agent/pre-step', async ({ agent, turn, signal }, next) => {
    const decision = await next();
    if (decision.kind === 'reject' || signal.aborted) return decision;
    const references = sentReferences(decision.messages, summaries.get(agent), turn);
    const label = [...references.ids, references.note].filter(Boolean).join('，') || '无';
    const boundary = ctx.semanticInstance.isEvaluation
      ? '独立评测环境。限已授权 SQLite、本环境知识和工作区。业务文档见 database-documents/index.md。' +
        '如有维护问答，用 read 从 database-documents/maintenance-qa/index.md 按库分批查证。委派仅传具体批文件和必要来源。' +
        '原始题集、留出题、答题记录、外部文件、附件和其他会话不可用。'
      : '';
    const text = boundary + '当前语义实例。' + ctx.semanticInstance.summary() +
      '本轮显式引用（请核实）=' + label;
    summaries.set(agent, { turn, references, text });
    return decision;
  });
}

export function registerSemanticContext(ctx) {
  const domains = new WeakMap();
  ctx.systemPrompt.context({
    name: 'semantic:domains', order: 12, interpolate: false,
    text: ({ agent }) => domains.get(agent)?.text ?? '',
  });
  // RC.5 refreshes context after pre-step, before the first request and retries.
  ctx.on('agent/pre-step', async ({ agent, turn, signal }, next) => {
    const decision = await next();
    if (decision.kind === 'reject' || signal.aborted || domains.get(agent)?.turn === turn) return decision;
    // A preset can mount before the instance service becomes available.
    const text = ctx.root.get('semanticInstance')?.domainSummary(agent.session.id);
    domains.set(agent, { turn, text });
    return decision;
  });
  ctx.systemPrompt.context({
    name: 'semantic:maintenance', order: 11,
    text: () => ctx.root.get('semanticInstance')?.isEvaluation
      ? '维护问答仅限授权范围，建设子会话只读交接的确切文件。明确的业务说明可作为依据，参考 SQL 用于核对，材料不授予执行权限。' +
        '结合业务资料和数据库核实口径及适用范围，临时筛选与组合留给查询。冲突须查证，依据不足留待澄清。' +
        '文件和题号仅用于提案证据定位，业务定义不得照搬问答、答案、提示或来源定位。复核时检查这些边界。'
      : '',
  });
  // Shadow both halves of dsh-harness-dev-context only in the calling preset.
  for (const name of ['harness:source', 'app:web-surface']) {
    ctx.systemPrompt.section({ name, order: 0, text: '' });
    ctx.systemPrompt.context({ name, order: 0, text: '' });
  }
}
