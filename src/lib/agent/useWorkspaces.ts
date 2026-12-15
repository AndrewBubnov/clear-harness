import { useEffect, useState } from 'react';
import { agentFetch, type WorkspaceView } from './api';

/** Server-registered workspaces (id + name only; host paths never leave the server). */
export function useWorkspaces() {
  const [workspaces, setWorkspaces] = useState<WorkspaceView[]>([]);
  const [workspaceId, setWorkspaceId] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await agentFetch<{ workspaces: WorkspaceView[] }>(
          '/agent-api/workspaces',
        );
        if (cancelled) return;
        setWorkspaces(data.workspaces);
        setWorkspaceId((prev) => prev || data.workspaces[0]?.id || '');
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return { workspaces, workspaceId, setWorkspaceId, error };
}
