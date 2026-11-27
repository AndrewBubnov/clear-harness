import { useCallback, useMemo, useState } from "react";
import { createAi, DEFAULT_MODELS, ProviderKind } from "../AiModule";
import { AiModel, AuthConfig } from "../types";

const LS_KEY = "ai-connect.auth";

function loadAuth(): AuthConfig | null {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? (JSON.parse(raw) as AuthConfig) : null;
  } catch {
    return null;
  }
}

/**
 * Hook that encapsulates connection for React:
 * - stores auth (apiKey / google / proxy) in localStorage
 * - exposes a ready model: AiModel | null
 *
 * const { model, status, connectWithApiKey, disconnect } = useAi();
 * await model?.generate('Hello!');
 */
export function useModel(
  defaultProvider: ProviderKind = "gemini",
  defaultModel?: string,
) {
  const [auth, setAuth] = useState<AuthConfig | null>(() => loadAuth());
  const [provider, setProvider] = useState<ProviderKind>(defaultProvider);
  // start with the provider's default model visible in the UI
  const [modelName, setModelName] = useState<string | undefined>(
    defaultModel ?? DEFAULT_MODELS[defaultProvider],
  );

  const save = (a: AuthConfig | null) => {
    setAuth(a);
    if (a) localStorage.setItem(LS_KEY, JSON.stringify(a));
    else localStorage.removeItem(LS_KEY);
  };

  const connectWithApiKey = useCallback((apiKey: string) => {
    save({ kind: "apiKey", apiKey: apiKey.trim() });
  }, []);

  const connectWithGoogle = useCallback((accessToken: string) => {
    save({ kind: "google", accessToken });
  }, []);

  const connectWithGateway = useCallback((apiKey?: string) => {
    save(apiKey ? { kind: "proxy", apiKey } : { kind: "proxy" });
  }, []);

  const disconnect = useCallback(() => save(null), []);

  /** Switch provider and reset the model field to the new provider's default. */
  const selectProvider = useCallback((next: ProviderKind) => {
    setProvider(next);
    setModelName(DEFAULT_MODELS[next]);
  }, []);

  // createAi throws synchronously on a bad provider/auth combination.
  // Deriving BOTH the model and the error during render (no setState here!)
  // — the old pattern with setError() inside useMemo was an infinite-loop risk.
  const { model, creationError } = useMemo(() => {
    if (!auth) return { model: null, creationError: null };
    try {
      return {
        model: createAi({ provider, auth, model: modelName }),
        creationError: null,
      };
    } catch (e) {
      return {
        model: null,
        creationError: String((e as Error)?.message ?? e),
      };
    }
  }, [auth, provider, modelName]);

  // Simple race-free option: create the model on demand
  const getModel = useCallback(async (): Promise<AiModel> => {
    if (!auth) throw new Error("Not connected: enter an API key first");
    return createAi({ provider, auth, model: modelName });
  }, [auth, provider, modelName]);

  const status = !auth ? "disconnected" : creationError ? "error" : "ready";

  return {
    auth,
    model,
    getModel,
    status,
    error: creationError,
    provider,
    setProvider,
    selectProvider,
    modelName,
    setModelName,
    connectWithApiKey,
    connectWithGoogle,
    connectWithGateway,
    disconnect,
  };
}
