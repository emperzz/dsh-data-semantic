import { createServer } from 'node:http';

// Exchange Messages SSE with the real DSH model adapter using synthetic data.
export async function proposalModel(t, proposals, toolName = 'submit_asset_creation', matches = (text, key) => text === key, observe) {
  const turns = [];
  const results = [];
  const errors = [];
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/messages') {
      response.writeHead(404).end();
      return;
    }
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      observe?.(body);
      const content = body.messages.at(-1)?.content;
      const blocks = Array.isArray(content) ? content : [{ type: 'text', text: content }];
      const titleRequest = blocks.some(({ type, text }) => type === 'text' && text?.startsWith('Generate the session title'));
      let step;
      if (!titleRequest) {
        if (typeof proposals === 'function') {
          step = proposals(blocks, body);
        } else {
          const key = Object.keys(proposals).find((key) => blocks.some(({ type, text }) => type === 'text' && matches(text, key)));
          if (key) step = { key, tool: typeof toolName === 'function' ? toolName(key) : toolName, args: proposals[key] };
        }
      }
      const { key, tool, args } = step ?? {};
      const call = key && body.tools?.some(({ name }) => name === tool) ? args : undefined;
      if (key) turns.push({ key, declared: !!call });
      const answer = titleRequest ? 'Synthetic asset review' : step?.answer ?? 'Synthetic model turn finished.';
      for (const block of blocks) {
        if (block.type === 'tool_result') results.push(block);
      }
      const events = [
        { type: 'message_start', message: {
          id: 'msg_fixture', type: 'message', role: 'assistant', model: body.model,
          content: [], usage: { input_tokens: 3, output_tokens: 0 },
        } },
        { type: 'content_block_start', index: 0, content_block: call
          ? { type: 'tool_use', id: `semantic-${key.replace(/[^\w-]/gu, '-')}`, name: tool, input: {} }
          : { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: call
          ? { type: 'input_json_delta', partial_json: JSON.stringify(call) }
          : { type: 'text_delta', text: answer } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null },
          usage: { output_tokens: 2 } },
        { type: 'message_stop' },
      ];
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
    } catch (error) {
      errors.push(error.message);
      response.writeHead(500).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { baseURL: `http://127.0.0.1:${server.address().port}`, turns, results, errors };
}
