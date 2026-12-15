import { describe, expect, it } from 'vitest';
import { OpenAICompatAdapter } from '../src/adapters/llm/OpenAICompatAdapter.ts';
import type { LlmTurnEvent } from '../src/domain.ts';
import type { SecretProvider } from '../src/ports.ts';

const fakeSecrets: SecretProvider = {
  async withProviderKey(_o, _p, use) {
    return use('sk-test-key');
  },
  async getKey() {
    return 'sk-test-key';
  },
};

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

describe('OpenAICompatAdapter', () => {
  it('streams text deltas and assembles split tool_calls', async () => {
    let seenAuth = '';
    let seenBody: Record<string, unknown> | null = null;
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seenAuth = (init?.headers as Record<string, string>)['Authorization'];
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(url).toBe('https://api.example.test/v1/chat/completions');
      const data = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;
      const toolChunk1 = data({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  function: { name: 'read_file', arguments: '{"pa' },
                },
              ],
            },
          },
        ],
      });
      const toolChunk2 = data({
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, function: { arguments: 'th":"a.txt"}' } },
              ],
            },
          },
        ],
      });
      // Split the first tool chunk mid-line to exercise stream reassembly.
      const cut = Math.floor(toolChunk1.length / 2);
      return sseResponse([
        data({ choices: [{ delta: { reasoning_content: 'thinking… ' } }] }),
        'data: {"choices":[{"delta":{"content":"Hel',
        'lo"}}]}\n\n',
        toolChunk1.slice(0, cut),
        toolChunk1.slice(cut),
        toolChunk2,
        data({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } }),
        'data: [DONE]\n\n',
      ]);
    }) as unknown as typeof fetch;

    const adapter = new OpenAICompatAdapter({
      secrets: fakeSecrets,
      ownerId: 'owner-1',
      provider: 'openai-compat',
      baseUrl: 'https://api.example.test/v1',
      fetchFn,
    });

    const events: LlmTurnEvent[] = [];
    for await (const ev of adapter.streamTurn({
      model: 'test-model',
      messages: [{ role: 'user', content: 'read a.txt' }],
      tools: [
        {
          name: 'read_file',
          description: 'read',
          risk: 'read',
          parameters: { type: 'object', properties: { path: { type: 'string' } } },
        },
      ],
      signal: new AbortController().signal,
    })) {
      events.push(ev);
    }

    expect(seenAuth).toBe('Bearer sk-test-key');
    const toolsBody = (seenBody as Record<string, unknown> | null)?.tools as Array<
      Record<string, unknown>
    > | undefined;
    expect(toolsBody?.[0]?.type).toBe('function');

    const text = events
      .filter((e) => e.type === 'text_delta')
      .map((e) => (e.type === 'text_delta' ? e.delta : ''))
      .join('');
    expect(text).toBe('Hello');

    const reasoning = events
      .filter((e) => e.type === 'reasoning_delta')
      .map((e) => (e.type === 'reasoning_delta' ? e.delta : ''))
      .join('');
    expect(reasoning).toBe('thinking… ');

    const done = events[events.length - 1];
    expect(done.type).toBe('done');
    if (done.type === 'done') {
      expect(done.toolCalls).toHaveLength(1);
      expect(done.toolCalls[0].name).toBe('read_file');
      expect(done.toolCalls[0].arguments).toEqual({ path: 'a.txt' });
      expect(done.usage).toEqual({ promptTokens: 10, completionTokens: 5 });
    }
  });
});
