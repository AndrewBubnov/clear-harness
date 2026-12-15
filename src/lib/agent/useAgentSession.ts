import { useCallback, useEffect, useState } from 'react';
import { agentFetch, type MeResponse } from './api';

export type AgentPrincipal = MeResponse['principal'];

/**
 * Owns the agent session: probes /auth/me on mount (cookie may still be
 * valid), login, logout. The CSRF token lives in memory only and is
 * exposed via a stable getter for the run hook.
 */
export function useAgentSession() {
  const [principal, setPrincipal] = useState<AgentPrincipal | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await agentFetch<MeResponse>('/agent-api/auth/me');
        if (cancelled) return;
        setPrincipal(data.principal);
        setCsrfToken(data.csrfToken);
      } catch {
        // 401 -> login form
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const data = await agentFetch<MeResponse>('/agent-api/auth/login', {
      method: 'POST',
      body: { username, password },
    });
    setPrincipal(data.principal);
    setCsrfToken(data.csrfToken);
  }, []);

  const logout = useCallback(async () => {
    try {
      await agentFetch('/agent-api/auth/logout', {
        method: 'POST',
        csrfToken,
        body: {},
      });
    } catch {
      // Session may already be gone; UI resets either way.
    }
    setPrincipal(null);
    setCsrfToken(null);
  }, [csrfToken]);

  const getCsrfToken = useCallback(() => csrfToken, [csrfToken]);

  return { principal, csrfToken, checking, login, logout, getCsrfToken };
}
