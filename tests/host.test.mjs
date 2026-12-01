import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { HostConnectionService } from '@deepseek-ai/dsh-client-connection';
import * as workbench from '../packages/semantic-plugin/lib/host.js';

test('the DSH Connection exposes the read-only status only while the plugin is mounted', async (t) => {
  const root = new Context();
  t.after(() => root.fiber.dispose());
  const provider = root.plugin((ctx) => { new HostConnectionService(ctx, [], {}); });
  await provider.await();
  const connection = root.get('connection');
  const shared = connection.createSharedFetchHandler('/api');
  const query = (method = 'GET') => shared.fetch(
    new Request('http://127.0.0.1/api/semantic-workbench.status', { method }), connection.browserPeer,
  );

  assert.equal((await query()).status, 404);
  const plugin = root.plugin(workbench);
  await plugin.await();
  const response = await query();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { ready: true });
  assert.equal((await query('POST')).status, 404);
  await plugin.dispose();
  assert.equal((await query()).status, 404);
});
