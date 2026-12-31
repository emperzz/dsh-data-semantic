import { isReviewerTool } from 'dsh-semantic-plugin';
import { registerSemanticContext } from './semantic-context.mjs';
import { guardHandoff } from './semantic-batch.mjs';

export const name = 'semantic-reviewer';
export const inject = ['systemPrompt', 'tools'];

export function apply(ctx) {
  const active = guardHandoff(ctx, 'semantic-reviewer');
  // Global proposals can register after this preset. In rc.5 an allow filter
  // here also hides the preset's own readers when viewed from the child.
  const hidden = new Set();
  function hideNonReaders() {
    const deny = ctx.tools.definitions().map(tool => tool.name)
      .filter(name => !isReviewerTool(name) && !hidden.has(name));
    if (!deny.length) return;
    // restrict() emits tools/change synchronously. Restrictions persist by name.
    for (const name of deny) hidden.add(name);
    ctx.tools.restrict({ deny });
  }
  hideNonReaders();
  ctx.on('tools/change', hideNonReaders);
  ctx.tools.guard(({ agent, name }) => {
    if (!isReviewerTool(name)) return '独立复核只允许读取。';
    if (agent?.session?.header.origin === 'subagent' && !active(agent)) return '复核委派已结束。';
  });
  registerSemanticContext(ctx);
}
