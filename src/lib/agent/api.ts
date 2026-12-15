// Thin same-origin client for the local agent server (/agent-api).
// Session lives in an HttpOnly cookie (never JS-readable); the CSRF token
// is returned by /auth/login and /auth/me and kept in memory only.

export async function agentFetch<T>(
  path: string,
  init: { method?: string; body?: unknown; csrfToken?: string | null } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.csrfToken) headers['x-csrf-token'] = init.csrfToken;

  const res = await fetch(path, {
    method: init.method ?? 'GET',
    credentials: 'same-origin',
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });

  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const message =
      json && typeof json === 'object' && 'error' in json
        ? String((json as { error?: { message?: unknown } }).error?.message ?? '')
        : '';
    // A bare 500 without our JSON shape usually means the Vite proxy could
    // not reach the agent server at all — say so instead of a cryptic code.
    const fallback =
      res.status === 500
        ? 'Agent server unreachable (500). Is `npm run agent` running on :3002?'
        : `Request failed (${res.status})`;
    throw new Error(message || fallback);
  }
  return json as T;
}

export interface MeResponse {
  principal: { id: string; username: string };
  csrfToken: string;
}

export interface KeyMetadataView {
  id: string;
  provider: string;
  hint: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface WorkspaceView {
  id: string;
  name: string;
}

/** Providers the local agent runtime can drive today (OpenAI-compatible wire). */
export const AGENT_PROVIDERS = ['openai-compat', 'openrouter', 'glm', 'nvidia'] as const;

/** Default model per provider (auto-filled when the provider changes). */
export const AGENT_DEFAULT_MODELS: Record<string, string> = {
  'openai-compat': 'gpt-4o-mini',
  openrouter: 'meta/muse-ember-1.1:free',
  glm: 'glm-4.6',
  nvidia: 'z-ai/glm-5.3-flash',
};
