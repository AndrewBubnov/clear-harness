import type {
  LlmToolCall,
  LlmTurnEvent,
  LlmTurnRequest,
  ModelMessage,
  ProviderKind,
  TokenUsage,
} from '../../domain.ts';
import type { LlmPort, SecretProvider } from '../../ports.ts';

// OpenAI-compatible streaming adapter (OpenAI / DeepSeek / GLM / NVIDIA NIM…).
// The API key is obtained via SecretProvider.getKey (infra-only seam) and is
// used solely to build this request's Authorization header — the runtime
// and application services never see it.

export interface OpenAICompatDeps {
  secrets: SecretProvider;
  ownerId: string;
  provider: ProviderKind;
  baseUrl: string;
  fetchFn?: typeof fetch;
}

export const OPENAI_COMPAT_BASE_URLS: Partial<Record<ProviderKind, string>> = {
  'openai-compat': 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  glm: 'https://api.z.ai/api/paas/v4',
  nvidia: 'https://integrate.api.nvidia.com/v1',
};

interface ToolCallAccum {
  id: string;
  name: string;
  argsRaw: string;
}

export class OpenAICompatAdapter implements LlmPort {
  private readonly secrets: SecretProvider;
  private readonly ownerId: string;
  private readonly provider: ProviderKind;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(deps: OpenAICompatDeps) {
    this.secrets = deps.secrets;
    this.ownerId = deps.ownerId;
    this.provider = deps.provider;
    this.baseUrl = deps.baseUrl.replace(/\/$/, '');
    this.fetchFn = deps.fetchFn ?? fetch;
  }

  async *streamTurn(request: LlmTurnRequest): AsyncIterable<LlmTurnEvent> {
    const apiKey = await this.secrets.getKey(this.ownerId, this.provider);
    yield* this.streamWithKey(apiKey, request);
  }

  private async *streamWithKey(
    apiKey: string,
    request: LlmTurnRequest,
  ): AsyncIterable<LlmTurnEvent> {
    const res = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: request.model,
        messages: request.messages.map(toWireMessage),
        tools: request.tools.map((t) => ({
          type: 'function',
          function: {
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          },
        })),
        tool_choice: 'auto',
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal: request.signal,
    });

    if (!res.ok || !res.body) {
      const body = res.body ? (await res.text()).slice(0, 300) : '';
      throw new Error(`provider '${this.provider}' responded ${res.status}: ${body}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const toolCalls = new Map<number, ToolCallAccum>();
    let usage: TokenUsage | undefined;

    const handleData = function* (line: string): Generator<LlmTurnEvent> {
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') return;
      let json: unknown;
      try {
        json = JSON.parse(data);
      } catch {
        return; // partial chunk — skip
      }
      const root = json as {
        choices?: Array<{
          delta?: {
            content?: string | null;
            reasoning_content?: string | null;
            reasoning?: string | null;
            tool_calls?: Array<{
              index: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
      };
      if (root.usage) {
        usage = {
          promptTokens: root.usage.prompt_tokens ?? 0,
          completionTokens: root.usage.completion_tokens ?? 0,
        };
      }
      const delta = root.choices?.[0]?.delta;
      if (!delta) return;
      // Reasoning channel: DeepSeek sends reasoning_content, OpenRouter sends
      // reasoning. Surface it separately; never merge into answer text.
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (typeof reasoning === 'string' && reasoning) {
        yield { type: 'reasoning_delta', delta: reasoning };
      }
      if (typeof delta.content === 'string' && delta.content) {
        yield { type: 'text_delta', delta: delta.content };
      }
      for (const tc of delta.tool_calls ?? []) {
        const acc = toolCalls.get(tc.index) ?? { id: '', name: '', argsRaw: '' };
        if (tc.id) acc.id = tc.id;
        if (tc.function?.name) acc.name = tc.function.name;
        if (tc.function?.arguments) acc.argsRaw += tc.function.arguments;
        toolCalls.set(tc.index, acc);
      }
    };

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split('\n\n');
        buf = parts.pop() ?? '';
        for (const part of parts) {
          for (const line of part.split('\n')) {
            if (line.startsWith('data:')) yield* handleData(line);
          }
        }
      }
      if (buf.trim()) {
        for (const line of buf.split('\n')) {
          if (line.startsWith('data:')) yield* handleData(line);
        }
      }
    } finally {
      reader.releaseLock();
    }

    const calls: LlmToolCall[] = [...toolCalls.values()]
      .filter((c) => c.name)
      .map((c) => ({
        id: c.id || `call_${c.name}`,
        name: c.name,
        arguments: parseArguments(c.argsRaw),
      }));
    yield { type: 'done', toolCalls: calls, usage };
  }
}

function parseArguments(raw: string): unknown {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    // Malformed JSON: runtime tool validation will report the missing fields,
    // and the model gets that error back as a tool result to fix its call.
    return {};
  }
}

function toWireMessage(message: ModelMessage): Record<string, unknown> {
  switch (message.role) {
    case 'system':
    case 'user':
      return { role: message.role, content: message.content };
    case 'assistant':
      return {
        role: 'assistant',
        content: message.content || null,
        tool_calls: message.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments ?? {}),
          },
        })),
      };
    case 'tool':
      return {
        role: 'tool',
        tool_call_id: message.toolCallId,
        content: message.content,
      };
  }
}
