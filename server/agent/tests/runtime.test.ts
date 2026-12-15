import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createAgentApp, type AgentApp } from '../src/composition.ts';
import type { LlmTurnEvent, LlmTurnRequest } from '../src/domain.ts';
import type { LlmPort } from '../src/ports.ts';

/** Scripted fake LLM: each turn is a fixed list of events. */
class ScriptedLlm implements LlmPort {
  private turnIndex = 0;
  constructor(private readonly turns: LlmTurnEvent[][]) {}
  async *streamTurn(_request: LlmTurnRequest): AsyncIterable<LlmTurnEvent> {
    const turn = this.turns[this.turnIndex] ?? [{ type: 'done', toolCalls: [] } as LlmTurnEvent];
    this.turnIndex += 1;
    for (const ev of turn) yield ev;
  }
}

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('agent runtime (scripted LLM, real tools)', () => {
  let app: AgentApp | undefined;
  let root: string | undefined;

  afterEach(() => {
    app?.close();
    app = undefined;
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function setup(turns: LlmTurnEvent[][]) {
    root = mkdtempSync(join(tmpdir(), 'ai-connect-agent-'));
    const llm = new ScriptedLlm(turns);
    app = createAgentApp({
      dbPath: ':memory:',
      masterKey: randomBytes(32).toString('base64'),
      ownerPassword: 'pw-for-tests',
      workspaces: [{ id: 'ws', name: 'Test WS', root }],
      llmFactory: () => llm,
    });
    return { app: app!, root };
  }

  it('reads a file automatically, asks before writing, completes after approval', async () => {
    const { app: a, root: ws } = setup([
      [
        {
          type: 'done',
          toolCalls: [
            { id: 'c1', name: 'read_file', arguments: { path: 'hello.txt' } },
          ],
        },
      ],
      [
        {
          type: 'done',
          toolCalls: [
            {
              id: 'c2',
              name: 'write_file',
              arguments: { path: 'out.txt', content: 'written-by-agent' },
            },
          ],
        },
      ],
      [
        { type: 'text_delta', delta: 'All done.' },
        { type: 'done', toolCalls: [] },
      ],
    ]);
    writeFileSync(join(ws, 'hello.txt'), 'hello world');
    await a.init();
    const { principal } = await a.auth.login('owner', 'pw-for-tests');

    const run = await a.runs.createRun(principal.id, {
      prompt: 'copy hello to out',
      provider: 'openai-compat',
      workspaceId: 'ws',
    });

    // Wait for the write approval, then approve it via the service.
    const snapshot = await waitFor(async () => {
      const s = await a.runs.getSnapshot(principal.id, run.id);
      return s.pendingApprovals.length > 0 ? s : null;
    });
    expect(snapshot.pendingApprovals[0].toolName).toBe('write_file');
    await a.runs.resolveApproval(
      principal.id,
      run.id,
      snapshot.pendingApprovals[0].id,
      'approved',
    );

    const finished = await waitFor(async () => {
      const r = await a.runs.getRun(principal.id, run.id);
      return r.status === 'completed' ? r : null;
    });
    expect(finished.status).toBe('completed');
    expect(readFileSync(join(ws, 'out.txt'), 'utf8')).toBe('written-by-agent');

    const events = await a.runs.listEventsAfter(principal.id, run.id, 0);
    const types = events.map((e) => e.type);
    expect(types).toContain('tool.proposed');
    expect(types).toContain('approval.requested');
    expect(types).toContain('approval.decided');
    expect(types).toContain('run.completed');
  });

  it('denied write feeds an error back and creates nothing', async () => {
    const { app: a, root: ws } = setup([
      [
        {
          type: 'done',
          toolCalls: [
            {
              id: 'c1',
              name: 'write_file',
              arguments: { path: 'nope.txt', content: 'x' },
            },
          ],
        },
      ],
      [
        { type: 'text_delta', delta: 'Understood, skipping.' },
        { type: 'done', toolCalls: [] },
      ],
    ]);
    await a.init();
    const { principal } = await a.auth.login('owner', 'pw-for-tests');

    const run = await a.runs.createRun(principal.id, {
      prompt: 'write nope.txt',
      provider: 'openai-compat',
      workspaceId: 'ws',
    });

    const snapshot = await waitFor(async () => {
      const s = await a.runs.getSnapshot(principal.id, run.id);
      return s.pendingApprovals.length > 0 ? s : null;
    });
    await a.runs.resolveApproval(
      principal.id,
      run.id,
      snapshot.pendingApprovals[0].id,
      'denied',
    );

    await waitFor(async () => {
      const r = await a.runs.getRun(principal.id, run.id);
      return r.status === 'completed' ? r : null;
    });
    expect(existsSync(join(ws, 'nope.txt'))).toBe(false);
  });
});
