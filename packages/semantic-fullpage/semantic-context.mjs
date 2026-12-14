export const name = 'semantic-context';
export const inject = ['systemPrompt'];

export function apply(ctx) {
  // Shadow both halves of dsh-harness-dev-context in this preset only.
  for (const name of ['harness:source', 'app:web-surface']) {
    ctx.systemPrompt.section({ name, order: 0, text: '' });
    ctx.systemPrompt.context({ name, order: 0, text: '' });
  }
}
