import type { Context } from '@deepseek-ai/cordis';
import { SQLiteSources } from 'dsh-semantic-core';
import { sqliteTools } from '../../semantic-plugin/src/sqlite-host.ts';

export const name = 'bird-sqlite';
export const inject = ['tools'];

export function apply(ctx: Context) {
  const sources = new SQLiteSources('/state/home/sqlite-source.json');
  sources.configure({ kind: 'directory', path: '/databases' });
  for (const tool of sqliteTools(sources)) ctx.tools.register(tool);
}
