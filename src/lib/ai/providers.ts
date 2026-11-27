import type { AuthStrategy } from './auth';
import type { AiModel, ChatMessage, GenerateInput } from './types';

// ---------- helpers ----------

function toGeminiBody(input: GenerateInput) {
  const messages: ChatMessage[] =
    typeof input === 'string' ? [{ role: 'user', content: input }] : input;

  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n');

  const contents = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

  return {
    system_instruction: system ? { parts: [{ text: system }] } : undefined,
    contents: contents.length ? contents : [{ role: 'user', parts: [{ text: '' }] }],
  };
}

function toOpenAIMessages(input: GenerateInput): { role: string; content: string }[] {
  if (typeof input === 'string') return [{ role: 'user', content: input }];
  return input.map((m) => ({ role: m.role, content: m.content }));
}

// ---------- 1. Gemini direct (apiKey or google OAuth) ----------

export class GeminiDirectModel implements AiModel {
  constructor(
    private auth: AuthStrategy,
    private model = 'gemini-2.0-flash',
  ) {}

  async generate(input: GenerateInput): Promise<string> {
    const headers = await this.auth.getHeaders();
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(toGeminiBody(input)),
      },
    );
    if (!res.ok) throw new Error(`Gemini ${res.status}: ${await res.text()}`);
    const json = await res.json();
    return json.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? '').join('') ?? '';
  }

  async *stream(input: GenerateInput): AsyncGenerator<string, void, unknown> {
    const headers = await this.auth.getHeaders();
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:streamGenerateContent?alt=sse`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(toGeminiBody(input)),
      },
    );
    if (!res.ok || !res.body) throw new Error(`Gemini stream ${res.status}: ${await res.text()}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split('\n\n');
      buf = parts.pop() ?? '';
      for (const part of parts) {
        const line = part.split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        try {
          const json = JSON.parse(data);
          const text = json.candidates?.[0]?.content?.parts
            ?.map((p: { text?: string }) => p.text ?? '')
            .join('');
          if (text) yield text;
        } catch {
          /* partial chunk — skip */
        }
      }
    }
  }
}

// ---------- 2. OpenAI-compatible (OpenAI / DeepSeek / OpenRouter / Ollama) ----------

export class OpenAICompatModel implements AiModel {
  constructor(
    private auth: AuthStrategy,
    private opts: { model: string; baseUrl: string },
  ) {}

  private async headers(): Promise<Record<string, string>> {
    // ApiKeyAuth already returns the right Authorization: Bearer
    // (the format is picked in createAi based on the provider)
    return this.auth.getHeaders();
  }

  async generate(input: GenerateInput): Promise<string> {
    const res = await fetch(`${this.opts.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await this.headers()) },
      body: JSON.stringify({
        model: this.opts.model,
        messages: toOpenAIMessages(input),
      }),
    });
    if (!res.ok) throw new Error(`OpenAI-compat ${res.status}: ${await res.text()}`);
    const json = await res.json();
    return json.choices?.[0]?.message?.content ?? '';
  }

  async *stream(input: GenerateInput): AsyncGenerator<string, void, unknown> {
    const res = await fetch(`${this.opts.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await this.headers()) },
      body: JSON.stringify({
        model: this.opts.model,
        messages: toOpenAIMessages(input),
        stream: true,
      }),
    });
    if (!res.ok || !res.body) throw new Error(`Stream ${res.status}: ${await res.text()}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split('\n\n');
      buf = parts.pop() ?? '';
      for (const part of parts) {
        const line = part.split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        try {
          const delta = JSON.parse(data).choices?.[0]?.delta?.content;
          if (delta) yield delta;
        } catch {
          /* skip */
        }
      }
    }
  }
}

// ---------- 3. Anthropic direct (Claude, BYOK only) ----------
// Claude Pro / Max subscriptions are NOT usable via the API — only API keys
// from console.anthropic.com (sk-ant-...).

export class AnthropicDirectModel implements AiModel {
  constructor(
    private auth: AuthStrategy,
    private model = 'claude-sonnet-4-5',
  ) {}

  private async headers(): Promise<Record<string, string>> {
    // ApiKeyAuth already returns { x-api-key, anthropic-version }
    return this.auth.getHeaders();
  }

  async generate(input: GenerateInput): Promise<string> {
    const messages = toOpenAIMessages(input);
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    const rest = messages.filter((m) => m.role !== 'system');
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await this.headers()) },
      body: JSON.stringify({
        model: this.model,
        max_tokens: 1024,
        system: system || undefined,
        messages: rest,
      }),
    });
    if (!res.ok) throw new Error(`Anthropic ${res.status}: ${await res.text()}`);
    const json = await res.json();
    return json.content?.map((b: { text?: string }) => b.text ?? '').join('') ?? '';
  }
}

// ---------- 4. GLM (Zhipu / Z.ai) ----------
// GLM's API is OpenAI-compatible, so it reuses OpenAICompatModel.
// International: https://api.z.ai/api/paas/v4   (models: glm-4.6, glm-4.5-air)
// China mainland: https://open.bigmodel.cn/api/paas/v4
// Key format is `id.secret`, sent as a plain Bearer token.
// Note: the GLM Coding Plan (subscription) is a separate product — it issues
// its own key for an Anthropic-compatible endpoint, not this one.

// ---------- 5. Meta / Llama ----------
// Meta has no "subscription with API access". Llama models are served through
// OpenAI-compatible gateways: Groq, Together, Fireworks, OpenRouter.
// Example: new OpenAICompatModel(auth, { model: 'llama-3.3-70b-versatile', baseUrl: 'https://api.groq.com/openai/v1' })

// ---------- 6. Backend gateway (recommended for production) ----------
// The frontend never talks to providers directly: it posts to ONE gateway
// endpoint on your own origin, so CORS never comes up and keys stay hidden.
// The gateway routes by `provider` and resolves the key itself.
// Contract: POST { provider, model, apiKey?, messages } -> { text }
// See server/gateway.mjs for a dependency-free reference implementation.

export class BackendProxyModel implements AiModel {
  constructor(
    private opts: { provider: string; model: string; proxyUrl: string; apiKey?: string },
  ) {}

  async generate(input: GenerateInput): Promise<string> {
    const messages: ChatMessage[] =
      typeof input === 'string' ? [{ role: 'user', content: input }] : input;
    const res = await fetch(this.opts.proxyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: this.opts.provider,
        model: this.opts.model,
        apiKey: this.opts.apiKey, // optional (BYOK forwarded through the gateway)
        messages,
      }),
    });
    if (!res.ok) throw new Error(`Gateway ${res.status}: ${await res.text()}`);
    const json = await res.json();
    return json.text ?? '';
  }
}
