import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';

export const name = 'eval-dsh-relay';
export const inject = ['llm'];

export function apply(ctx, { port, provider, model, contextWindow, maxTokens, retryPolicy }) {
  class RelayAdapter extends LlmAdapter {
    providerRetryPolicy() {
      return retryPolicy;
    }

    async resolveModel() {
      return { provider, id: model, name: model, defaultMaxTokens: maxTokens, ...(contextWindow && { context: { contextWindow } }) };
    }

    async *stream({ provider, model, messages, tools, sessionId, signal, purpose }) {
      const response = await fetch('http://127.0.0.1:' + port + '/dsh', {
        method: 'POST', body: JSON.stringify({ provider, model, messages, tools, sessionId, purpose }),
        headers: { 'content-type': 'application/json' }, signal, redirect: 'error',
      });
      if (!response.ok || !response.body) {
        const reason = response.headers.get('x-evaluation-error') ?? `HTTP ${response.status}`;
        throw new Error(`Evaluation DSH relay failed (${reason})`);
      }
      const input = Readable.fromWeb(response.body);
      try {
        for await (const line of createInterface({ input, crlfDelay: Infinity })) yield JSON.parse(line);
      } finally {
        input.destroy();
      }
    }
  }

  ctx.llm.registerAdapter([provider], new RelayAdapter());
}
