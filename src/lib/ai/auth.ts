/**
 * Auth strategy: the module decides which headers to attach.
 */
export interface AuthStrategy {
  getHeaders(): Promise<Record<string, string>>;
}

/**
 * Header format for an API key.
 *
 * The key itself is just a string. "How to send it" is up to the provider:
 * almost everyone uses Authorization: Bearer; Google and Anthropic have their own headers.
 * The URL you send the request to + the correct header = the provider.
 */
export type KeyHeaderFormat = (apiKey: string) => Record<string, string>;

export const KEY_HEADERS = {
  /** OpenAI, OpenRouter, Groq, DeepSeek, GLM — the vast majority */
  bearer: (k: string) => ({ Authorization: `Bearer ${k}` }),
  /** Google Gemini */
  gemini: (k: string) => ({ 'x-goog-api-key': k }),
  /** Anthropic (Claude) — own header + mandatory API version */
  anthropic: (k: string) => ({ 'x-api-key': k, 'anthropic-version': '2023-06-01' }),
} as const;

/** Variant 1: API key (user's BYOK key or your own on the backend). */
export class ApiKeyAuth implements AuthStrategy {
  constructor(
    private apiKey: string,
    private format: KeyHeaderFormat = KEY_HEADERS.bearer,
  ) {}
  async getHeaders() {
    return this.format(this.apiKey);
  }
  get key() {
    return this.apiKey;
  }
}

/**
 * Variant 2: OAuth token of the user (Sign In With Google).
 * One-click sign-in; quota/billing goes to the Cloud project where the Client ID was created.
 */
export class GoogleOAuthAuth implements AuthStrategy {
  constructor(private accessToken: string) {}
  async getHeaders() {
    return { Authorization: `Bearer ${this.accessToken}` };
  }
}

/** Variant 3: no key in the frontend — requests go to your own /api/ai. */
export class NoAuth implements AuthStrategy {
  async getHeaders() {
    return {};
  }
}
