import { useCallback, useEffect, useRef, useState } from 'react';
import { agentFetch } from './api';
import {
  initialAgentRunState,
  isRunActive,
  reduceAgentEvent,
  type AgentRunInfo,
  type AgentRunState,
  type AgentServerEvent,
} from './types';

export interface StartRunInput {
  prompt: string;
  provider: string;
  model?: string;
  workspaceId: string;
}

const EVENT_TYPES = [
  'run.started',
  'assistant.text_delta',
  'assistant.reasoning_delta',
  'tool.proposed',
  'tool.started',
  'tool.completed',
  'tool.denied',
  'approval.requested',
  'approval.decided',
  'run.completed',
  'run.failed',
  'run.cancelled',
] as const;

/**
 * Subscribes to a run's SSE stream in useEffect and folds events into UI
 * state via a pure reducer. Reconnects are handled by the browser
 * (EventSource retries); the server replays missed events by Last-Event-ID.
 * Prompt/approve/cancel are plain POSTs — SSE is server→client only.
 */
export function useAgentRun(getCsrfToken: () => string | null) {
  const [state, setState] = useState<AgentRunState>(initialAgentRunState);
  const [runId, setRunId] = useState<string | null>(null);
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    if (!runId) return;
    const source = new EventSource(`/agent-api/runs/${runId}/events`);
    const onEvent = (e: MessageEvent) => {
      let event: AgentServerEvent;
      try {
        event = JSON.parse(e.data) as AgentServerEvent;
      } catch {
        return;
      }
      setState((prev) => reduceAgentEvent(prev, event));
    };
    for (const type of EVENT_TYPES) source.addEventListener(type, onEvent);
    source.onerror = () => {
      // Browser auto-reconnects with Last-Event-ID; nothing to do here.
    };
    return () => source.close();
  }, [runId]);

  const start = useCallback(
    async (input: StartRunInput): Promise<AgentRunInfo> => {
      const data = await agentFetch<{ run: AgentRunInfo }>('/agent-api/runs', {
        method: 'POST',
        csrfToken: getCsrfToken(),
        body: input,
      });
      // Keep history across runs: append the user turn, clear per-run flags.
      setState((prev) => ({
        ...prev,
        runId: data.run.id,
        status: 'running',
        error: null,
        pendingApproval: null,
        messages: [
          ...prev.messages,
          { id: `${data.run.id}:user`, role: 'user' as const, content: input.prompt },
        ],
      }));
      setRunId(data.run.id);
      return data.run;
    },
    [getCsrfToken],
  );

  const decide = useCallback(
    async (decision: 'approved' | 'denied') => {
      const pending = stateRef.current.pendingApproval;
      const { runId: currentRunId } = stateRef.current;
      if (!pending || !currentRunId) return;
      await agentFetch(
        `/agent-api/runs/${currentRunId}/approvals/${pending.approvalId}/decision`,
        {
          method: 'POST',
          csrfToken: getCsrfToken(),
          body: { decision },
        },
      );
      // approval.decided arrives over SSE and clears the banner.
    },
    [getCsrfToken],
  );

  const cancel = useCallback(async () => {
    const { runId: currentRunId } = stateRef.current;
    if (!currentRunId) return;
    await agentFetch(`/agent-api/runs/${currentRunId}/cancel`, {
      method: 'POST',
      csrfToken: getCsrfToken(),
      body: {},
    });
  }, [getCsrfToken]);

  return {
    state,
    runId,
    active: isRunActive(state.status),
    start,
    decide,
    cancel,
  };
}
