import type { Context } from '@deepseek-ai/cordis';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { SQLiteSources } from 'dsh-semantic-core';
import { sqliteTools } from '../../semantic-plugin/src/sqlite-host.ts';
import { queryReference } from './query-reference.ts';
import { loadDescriptions, writeDocuments, type DescriptionBinding } from './descriptions.ts';

export const name = 'eval-sqlite';
export const inject = ['tools', 'systemPrompt'];

export function apply(ctx: Context, config: { descriptions?: DescriptionBinding; prompt: string }) {
  const key = process.env.EVAL_QUERY_REF_KEY;
  if (!key) throw new Error('Missing evaluation query reference key');
  const sources = new SQLiteSources('/state/home/sqlite-source.json');
  sources.configure({ kind: 'directory', path: '/databases' });
  const successful = new Map<string, string>();
  const submitted = new Set<string>();
  const binding = config.descriptions;
  if (binding) {
    const root = '/state/work/documents';
    const paths = new Set(writeDocuments(root, loadDescriptions(binding)).map(file => root + '/' + file));
    ctx.tools.guard(exec => exec.name === 'read' && !paths.has(String(exec.arguments.file_path))
      ? 'Use an absolute file path from /state/work/documents/index.md.' : undefined);
    ctx.systemPrompt.section({ name: 'evaluation-task', order: 0, text: config.prompt, complete: true });
  }
  for (const tool of sqliteTools(sources)) {
    if (tool.name === 'query_sqlite') {
      ctx.tools.register({ ...tool, async execute(args, exec) {
        const result = await tool.execute(args, exec) as object;
        exec.signal.throwIfAborted();
        const session = exec.agent!.session.id;
        const ref = queryReference(key, exec.callId);
        successful.set(ref, session);
        return { ...result, query_ref: ref };
      } });
    } else {
      ctx.tools.register(tool);
    }
  }
  ctx.tools.register(defineTool({
    name: 'submit_answer',
    description: 'Finish the question by submitting a query_ref returned by a successful query_sqlite call, or abstain with abstain: true.',
    parameters: { query_ref: { type: 'string' }, abstain: { type: 'boolean' } },
    output: { schema: { type: 'object', properties: { accepted: { type: 'boolean', required: true } }, additionalProperties: false },
      render: () => [{ type: 'text', text: 'Submission accepted.' }] },
    async execute(args, exec) {
      const session = exec.agent?.session.id;
      const accepted = args.abstain === true ||
        (typeof args.query_ref === 'string' && successful.get(args.query_ref) === session);
      if (!session || Object.keys(args).length !== 1 || !accepted || submitted.has(session)) {
        throw new ToolArgsError(['Submit one successful query_ref from this session, or abstain: true.']);
      }
      exec.signal.throwIfAborted();
      submitted.add(session);
      exec.concludeTurn();
      return { accepted: true };
    },
  }));
}
