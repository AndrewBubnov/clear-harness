export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export type GenerateInput = string | ChatMessage[];

/** A working model — everything a component sees. No agentic mode yet: text only. */
export interface AiModel {
  generate(input: GenerateInput): Promise<string>;
  /** Token/chunk streaming (SSE). Optional — generate is enough. */
  stream?(input: GenerateInput): AsyncGenerator<string, void, unknown>;
}

/**
 * How the module connects:
 * - apiKey: direct call with the user's key (BYOK). Works only for providers
 *   that send CORS headers (gemini, openai, anthropic with a special header).
 * - google: OAuth access_token from Sign In With Google (user identity).
 * - proxy: ALL requests go through your backend gateway /api/ai.
 *   The key is optional: if present it is forwarded (BYOK through the gateway),
 *   if absent the gateway uses its own server-side key.
 */
export type AuthConfig =
  | { kind: 'apiKey'; apiKey: string }
  | { kind: 'google'; accessToken: string }
  | { kind: 'proxy'; apiKey?: string };
