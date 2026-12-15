import { describe, expect, it } from 'vitest';
import {
  initialAgentRunState,
  isRunActive,
  reduceAgentEvent,
  type AgentServerEvent,
} from './types';

const ev = (type: string, extra: Record<string, unknown> = {}): AgentServerEvent =>
  ({ seq: 1, type, runId: 'run-1', createdAt: '2026-01-01T00:00:00Z', ...extra }) as AgentServerEvent;

describe('reduceAgentEvent', () => {
  it('accumulates streamed text into assistant messages', () => {
    let s = initialAgentRunState;
    s = reduceAgentEvent(s, ev('run.started'));
    s = reduceAgentEvent(s, ev('assistant.text_delta', { delta: 'Hel' }));
    s = reduceAgentEvent(s, ev('assistant.text_delta', { delta: 'lo' }));
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0].role).toBe('assistant');
    expect(s.messages[0].content).toBe('Hello');
    expect(s.status).toBe('running');
    expect(isRunActive(s.status)).toBe(true);
  });

  it('accumulates reasoning separately from answer text', () => {
    let s = initialAgentRunState;
    s = reduceAgentEvent(s, ev('assistant.reasoning_delta', { delta: 'think ' }));
    s = reduceAgentEvent(s, ev('assistant.reasoning_delta', { delta: 'more' }));
    s = reduceAgentEvent(s, ev('assistant.text_delta', { delta: 'Answer' }));
    expect(s.reasoning).toBe('think more');
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0].content).toBe('Answer');
  });

  it('tracks tool calls and pending approvals', () => {
    let s = reduceAgentEvent(initialAgentRunState, ev('tool.proposed', {
      toolCallId: 'c1',
      toolName: 'write_file',
      args: { path: 'x.txt' },
    }));
    expect(s.toolCalls).toHaveLength(1);
    expect(s.toolCalls[0].status).toBe('proposed');

    s = reduceAgentEvent(s, ev('approval.requested', {
      approvalId: 'a1',
      toolCallId: 'c1',
      toolName: 'write_file',
      summary: 'write_file x.txt',
    }));
    expect(s.status).toBe('waiting_approval');
    expect(s.pendingApproval?.summary).toBe('write_file x.txt');

    s = reduceAgentEvent(s, ev('approval.decided', { approvalId: 'a1', decision: 'approved' }));
    expect(s.pendingApproval).toBeNull();
    expect(s.status).toBe('running');

    s = reduceAgentEvent(s, ev('tool.completed', {
      toolCallId: 'c1',
      ok: true,
      resultPreview: 'Wrote x.txt',
    }));
    expect(s.toolCalls[0].status).toBe('done');
    expect(s.toolCalls[0].ok).toBe(true);
  });

  it('records failures', () => {
    const s = reduceAgentEvent(initialAgentRunState, ev('run.failed', { error: 'boom' }));
    expect(s.status).toBe('failed');
    expect(s.error).toBe('boom');
    expect(isRunActive(s.status)).toBe(false);
  });
});
