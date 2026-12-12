import type { Context } from '@deepseek-ai/cordis';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { SQLiteSources } from 'dsh-semantic-core';
import { sqliteTools } from '../../semantic-plugin/src/sqlite-host.ts';
import { queryReference } from './query-reference.ts';
import { descriptionTool, readDescription, type DescriptionBinding } from './descriptions.ts';

export const name = 'bird-sqlite';
export const inject = ['tools'];

export function apply(ctx: Context, config: { descriptions?: DescriptionBinding }) {
  const key = process.env.BIRD_QUERY_REF_KEY;
  if (!key) throw new Error('Missing BIRD query reference key');
  const sources = new SQLiteSources('/state/home/sqlite-source.json');
  sources.configure({ kind: 'directory', path: '/databases' });
  const successful = new Map<string, string>();
  const submitted = new Set<string>();
  const binding = config.descriptions;
  if (binding) ctx.tools.register(defineTool({
    name: descriptionTool,
    description: 'Read one page of native column descriptions. Use exact discovered names, starting without a cursor.',
    parameters: {
      database_id: { type: 'string', required: true }, table: { type: 'string', required: true },
      column: { type: 'string' }, cursor: { type: 'integer' },
    },
    output: { schema: { type: 'object', additionalProperties: true },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    async execute(args, exec) {
      exec.signal.throwIfAborted();
      return readDescription(binding, args);
    },
  }));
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
