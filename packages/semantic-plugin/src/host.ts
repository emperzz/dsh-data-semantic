import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import { statusPath, type WorkbenchStatus } from './status.ts';

export const name = 'semantic-workbench';
export const inject = ['connection'];

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.connection.fetch.register({
    path: `/${statusPath}`,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => Response.json({ ready: true } satisfies WorkbenchStatus, {
      headers: { 'Cache-Control': 'no-store' },
    }),
  }), 'semantic-workbench: read status');
}
