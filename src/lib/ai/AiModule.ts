import type { AuthConfig } from "./types";
import { ApiKeyAuth, GoogleOAuthAuth, KEY_HEADERS } from "./auth";
import type { KeyHeaderFormat } from "./auth";
import {
  GeminiDirectModel,
  OpenAICompatModel,
  AnthropicDirectModel,
  BackendProxyModel,
} from "./providers";
import type { AiModel } from "./types";

/** Providers callable directly from the browser or routable through the gateway. */
export type ProviderKind =
  | "gemini"
  | "openai-compat"
  | "anthropic"
  | "glm"
  | "nvidia";

/** Default model per provider — also exported for UI (auto-fill the model field). */
const DEFAULT_MODELS: Record<ProviderKind, string> = {
  gemini: "gemini-2.0-flash",
  "openai-compat": "gpt-4o-mini",
  anthropic: "claude-sonnet-4-5",
  glm: "glm-4.6",
  nvidia: "z-ai/glm-5.3-flash",
};

/** Which API-key header format each provider uses (for direct calls). */
const KEY_FORMAT: Record<ProviderKind, KeyHeaderFormat> = {
  gemini: KEY_HEADERS.gemini,
  "openai-compat": KEY_HEADERS.bearer,
  anthropic: KEY_HEADERS.anthropic,
  glm: KEY_HEADERS.bearer, // server-side only; the browser cannot call z.ai directly
  nvidia: KEY_HEADERS.bearer,
};

export interface CreateAiOptions {
  provider: ProviderKind;
  auth: AuthConfig;
  /** gemini-2.0-flash / gpt-4o-mini / claude-sonnet-4-5 / glm-4.6 by default */
  model?: string;
  /** for openai-compat: https://api.openai.com/v1, https://openrouter.ai/api/v1 ... */
  baseUrl?: string;
  /** for proxy: '/api/ai' by default */
  proxyUrl?: string;
}

/**
 * Facade: encapsulates all connection logic,
 * exposes only a working model { generate, stream }.
 *
 * Direct call with the user's key (only CORS-friendly providers):
 *   const ai = createAi({ provider: 'gemini', auth: { kind: 'apiKey', apiKey } });
 *
 * Through the backend gateway (any provider, keys stay server-side):
 *   const ai = createAi({ provider: 'glm', auth: { kind: 'proxy' } });
 */
export function createAi(opts: CreateAiOptions): AiModel {
  const { provider, auth, model, baseUrl, proxyUrl } = opts;

  // Gateway mode: one origin for every provider, no CORS issues.
  // The gateway routes by `provider` and resolves the key (forwarded BYOK or its own).
  if (auth.kind === "proxy") {
    return new BackendProxyModel({
      provider,
      model: model ?? DEFAULT_MODELS[provider],
      proxyUrl: proxyUrl ?? "/api/ai",
      apiKey: auth.apiKey, // optional; omit to let the gateway use its own key
    });
  }

  // glm (z.ai) and nvidia (NIM) do not send CORS headers,
  // so the browser cannot call them directly.
  // (auth.kind === 'proxy' already returned the gateway model above.)
  if (provider === "glm" || provider === "nvidia") {
    throw new Error(
      `AiModule: ${provider} cannot be called from the browser (no CORS headers from the provider). ` +
        "Use auth { kind: 'proxy' } to route it through your backend gateway.",
    );
  }

  if (auth.kind === "apiKey") {
    if (!auth.apiKey) throw new Error("AiModule: empty apiKey");
    // the header format is determined by the provider, not by the key:
    const strategy = new ApiKeyAuth(auth.apiKey, KEY_FORMAT[provider]);

    if (provider === "gemini")
      return new GeminiDirectModel(strategy, model ?? DEFAULT_MODELS.gemini);

    if (provider === "anthropic")
      return new AnthropicDirectModel(
        strategy,
        model ?? DEFAULT_MODELS.anthropic,
      );

    if (provider === "openai-compat") {
      // a key passed directly from the browser is visible in DevTools!
      // only do this with a BYOK key owned by the user;
      // your own key belongs on the backend (see auth: { kind: 'proxy' }).
      //
      // Key-prefix convenience: OpenRouter keys (sk-or-...) are not valid at
      // api.openai.com, so default the baseUrl to OpenRouter for them.
      // (Prefix detection is a UX hint, not a guarantee — an explicit baseUrl always wins.)
      const detectedBaseUrl =
        !baseUrl && auth.apiKey.startsWith("sk-or-")
          ? "https://openrouter.ai/api/v1"
          : undefined;
      return new OpenAICompatModel(strategy, {
        model: model ?? DEFAULT_MODELS["openai-compat"],
        baseUrl: baseUrl ?? detectedBaseUrl ?? "https://api.openai.com/v1",
      });
    }
  }

  if (auth.kind === "google") {
    if (provider !== "gemini") {
      throw new Error(
        `AiModule: google auth works only with provider 'gemini', not '${provider}'`,
      );
    }
    if (!auth.accessToken)
      throw new Error("AiModule: empty google accessToken");
    return new GeminiDirectModel(
      new GoogleOAuthAuth(auth.accessToken),
      model ?? DEFAULT_MODELS.gemini,
    );
  }

  throw new Error(`AiModule: cannot build a model for provider '${provider}'`);
}

// re-exports for convenience: import { createAi, useAi } from './AiModule'
export { ApiKeyAuth, GoogleOAuthAuth, NoAuth } from "./auth";
export { KEY_HEADERS } from "./auth";
export { DEFAULT_MODELS };
export type { AiModel, AuthConfig } from "./types";
