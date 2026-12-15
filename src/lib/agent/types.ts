// Client-side mirror of the server agent protocol (server/agent/src/domain.ts).
// The client is a thin view: it sends intents (prompt / approve / cancel)
// and renders the event stream. No keys, no tool execution, no policy here.

export interface AgentServerEvent {
  seq: number;
  type: string;
  runId: string;
  createdAt: string;
  [key: string]: unknown;
}

export interface AgentRunInfo {
  id: string;
  provider: string;
  model: string;
  workspaceId: string;
  status: string;
  error: string | null;
  usage: { promptTokens: number; completionTokens: number };
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface PendingApprovalView {
  approvalId: string;
  toolCallId: string;
  toolName: string;
  summary: string;
  args?: unknown;
}

export interface ToolCallView {
  runId: string;
  toolCallId: string;
  toolName: string;
  args?: unknown;
  status: 'proposed' | 'running' | 'done' | 'denied';
  ok?: boolean;
  resultPreview?: string;
}

export interface MessageView {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

export interface AgentRunState {
  runId: string | null;
  status: string; // mirrors server RunStatus, plus 'idle' before first run
  messages: MessageView[]; // conversation history across runs (preserved)
  reasoning: string; // accumulated model reasoning, display-only
  toolCalls: ToolCallView[];
  pendingApproval: PendingApprovalView | null;
  error: string | null;
  events: AgentServerEvent[];
}

export const initialAgentRunState: AgentRunState = {
  runId: null,
  status: 'idle',
  messages: [],
  reasoning: '',
  toolCalls: [],
  pendingApproval: null,
  error: null,
  events: [],
};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Pure reducer: one server event in, next UI state out. Unit-tested. */
export function reduceAgentEvent(
  state: AgentRunState,
  event: AgentServerEvent,
): AgentRunState {
  const next: AgentRunState = {
    ...state,
    events: [...state.events, event],
  };

  switch (event.type) {
    case 'run.started':
      next.status = 'running';
      break;
    case 'assistant.reasoning_delta':
      next.reasoning = state.reasoning + str(event.delta);
      break;
    case 'assistant.text_delta': {
      const delta = str(event.delta);
      if (!delta) break;
      const last = state.messages[state.messages.length - 1];
      if (last?.role === 'assistant') {
        next.messages = [
          ...state.messages.slice(0, -1),
          { ...last, content: last.content + delta },
        ];
      } else {
        next.messages = [
          ...state.messages,
          {
            id: `${event.runId}:assistant:${state.messages.length}`,
            role: 'assistant',
            content: delta,
          },
        ];
      }
      break;
    }
    case 'tool.proposed':
      next.toolCalls = [
        ...state.toolCalls,
        {
          runId: event.runId,
          toolCallId: str(event.toolCallId),
          toolName: str(event.toolName),
          args: event.args,
          status: 'proposed',
        },
      ];
      break;
    case 'tool.started':
      next.toolCalls = state.toolCalls.map((t) =>
        t.toolCallId === event.toolCallId ? { ...t, status: 'running' as const } : t,
      );
      break;
    case 'tool.completed':
      next.toolCalls = state.toolCalls.map((t) =>
        t.toolCallId === event.toolCallId
          ? {
              ...t,
              status: 'done' as const,
              ok: event.ok === true,
              resultPreview: str(event.resultPreview),
            }
          : t,
      );
      break;
    case 'tool.denied':
      next.toolCalls = state.toolCalls.map((t) =>
        t.toolCallId === event.toolCallId ? { ...t, status: 'denied' as const } : t,
      );
      break;
    case 'approval.requested':
      next.status = 'waiting_approval';
      next.pendingApproval = {
        approvalId: str(event.approvalId),
        toolCallId: str(event.toolCallId),
        toolName: str(event.toolName),
        summary: str(event.summary),
        args: event.args,
      };
      break;
    case 'approval.decided':
      if (state.pendingApproval?.approvalId === event.approvalId) {
        next.pendingApproval = null;
      }
      next.status = 'running';
      break;
    case 'run.completed':
      next.status = 'completed';
      next.pendingApproval = null;
      break;
    case 'run.failed':
      next.status = 'failed';
      next.error = str(event.error) || 'Run failed';
      next.pendingApproval = null;
      break;
    case 'run.cancelled':
      next.status = 'cancelled';
      next.pendingApproval = null;
      break;
    default:
      break;
  }
  return next;
}

export function isRunActive(status: string): boolean {
  return status === 'running' || status === 'waiting_approval';
}
