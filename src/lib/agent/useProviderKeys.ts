import { useCallback, useEffect, useState } from 'react';
import { agentFetch, type KeyMetadataView } from './api';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Stored provider keys: list (masked metadata only), add (sent once,
 * then cleared from state), revoke. Mounted only while signed in.
 */
export function useProviderKeys(csrfToken: string | null, provider: string) {
  const [keys, setKeys] = useState<KeyMetadataView[]>([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const data = await agentFetch<{ keys: KeyMetadataView[] }>('/agent-api/keys');
      setKeys(data.keys);
      setError(null);
    } catch (e) {
      setError(messageOf(e));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await agentFetch<{ keys: KeyMetadataView[] }>('/agent-api/keys');
        if (!cancelled) setKeys(data.keys);
      } catch (e) {
        if (!cancelled) setError(messageOf(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const add = useCallback(async () => {
    setError(null);
    try {
      await agentFetch('/agent-api/keys', {
        method: 'POST',
        csrfToken,
        body: { provider, apiKey: draft },
      });
      setDraft(''); // never kept in state after submit
      await reload();
    } catch (e) {
      setError(messageOf(e));
    }
  }, [csrfToken, provider, draft, reload]);

  const revoke = useCallback(
    async (id: string) => {
      setError(null);
      try {
        await agentFetch(`/agent-api/keys/${id}`, { method: 'DELETE', csrfToken });
        await reload();
      } catch (e) {
        setError(messageOf(e));
      }
    },
    [csrfToken, reload],
  );

  return { keys, draft, setDraft, error, add, revoke };
}
