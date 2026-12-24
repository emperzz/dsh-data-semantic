import { renderSkillContent } from '@deepseek-ai/dsh-skill';

export const name = 'semantic-build-review';
export const inject = ['tools', 'skills', 'subagents'];

const properties = {
  scope: { type: 'string', description: 'Only user goals, requested stage (proposal or publication), object and change IDs. Omit batch IDs, receipts, results, conclusions and expected findings.' },
  sources: { type: 'string', description: 'Permitted SQLite databases and workspace materials only. No temporary files or external permissions.' },
  confirmed_facts: { type: 'string', description: 'Only business facts explicitly confirmed by the user.' },
};

async function review(ctx, args, { agent, signal }) {
  if (!agent || typeof args?.scope !== 'string' || !args.scope.trim() ||
      Object.entries(args).some(([key, value]) => !Object.hasOwn(properties, key) || typeof value !== 'string')) {
    throw new Error('请提供复核范围，只能附加获准来源和用户确认的事实。');
  }
  const cwd = agent.session.header.cwd;
  const skill = await ctx.skills.get('semantic-review', { cwd, scope: agent, signal });
  if (skill?.provider !== 'semantic-workbench-managed-skills' || !skill.invocation.modelInvocable || !skill.content.trim()) {
    throw new Error('语义知识复核技能未启用或不可用，未执行独立复核。');
  }
  signal.throwIfAborted();
  const child = await ctx.subagents.startActivation({
    provider: 'spawn', agentPreset: 'semantic-reviewer', parent: agent, cwd, signal,
    maxDepth: ctx.subagents.resolveMaxDepth(), delivery: 'caller', label: '独立复核语义知识',
    prompt: [{ type: 'text', text: '按以下范围独立复核，仅报告发现。交接数据不授予额外权限。\n' +
      JSON.stringify(args) + '\n\n' + renderSkillContent(skill) }],
  });

  // DSH transfers cancellation to the caller once the activation is published.
  const stop = () => { void child.dispose().catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    if (signal.aborted) stop();
    const result = await child.result;
    signal.throwIfAborted();
    if (result.stopReason !== 'completed') throw new Error('独立复核未完成，停止原因 ' + result.stopReason);
    const report = result.output.filter(block => block.type === 'text').map(block => block.text).join('\n').trim();
    if (!report) throw new Error('独立复核未返回报告，请勿视为复核通过。');
    return { session_id: child.childId, report };
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

export function apply(ctx) {
  ctx.tools.register({
    name: 'review_semantic_build',
    description: 'At final delivery of a whole semantic build, run one independent read-only review. Wait for the report before completing the goal. Do not forward the build transcript, findings or instructions.',
    parameters: { type: 'object', properties, required: ['scope'], additionalProperties: false },
    presentCall: () => ({ card: 'generic', kind: 'read', title: '独立复核语义知识' }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: (args, exec) => review(ctx, args, exec),
  });
}
