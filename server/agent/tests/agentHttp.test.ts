import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createAgentApp, type AgentApp } from '../src/composition.ts';
import type { LlmTurnEvent, LlmTurnRequest } from '../src/domain.ts';
import type { LlmPort } from '../src/ports.ts';

class ScriptedLlm implements LlmPort {
  private turnIndex = 0;
  constructor(private readonly turns: LlmTurnEvent[][]) {}
  async *streamTurn(_request: LlmTurnRequest): AsyncIterable<LlmTurnEvent> {
    const turn = this.turns[this.turnIndex] ?? [{ type: 'done', toolCalls: [] } as LlmTurnEvent];
    this.turnIndex += 1;
    for (const ev of turn) yield ev;
  }
}

interface SseEvent {
  type: string;
  [key: string]: unknown;
}

/** Read an SSE stream, invoking onEvent for each data payload until predicate matches. */
async function readSseUntil(
  base: string,
  runId: string,
  cookie: string,
  predicate: (event: SseEvent) => boolean,
  timeoutMs = 8000,
): Promise<SseEvent> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/agent-api/runs/${runId}/events`, {
      headers: { Cookie: cookie },
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split('\n\n');
      buf = parts.pop() ?? '';
      for (const part of parts) {
        const line = part.split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        const event = JSON.parse(line.slice(5).trim()) as SseEvent;
        // Named EventSource listeners require the SSE `event:` line to match.
        expect(part).toContain(`event: ${event.type}`);
        if (predicate(event)) {
          void reader.cancel();
          return event;
        }
      }
    }
    throw new Error('SSE stream ended before predicate matched');
  } finally {
    clearTimeout(timer);
  }
}

describe('agent HTTP + SSE end-to-end', () => {
  let app: AgentApp;
  let server: Server;
  let base: string;
  let root: string;
  let cookie = '';
  let csrfToken = '';

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'ai-connect-http-'));
    const llm = new ScriptedLlm([
      [
        {
          type: 'done',
          toolCalls: [
            {
              id: 'c1',
              name: 'write_file',
              arguments: { path: 'made.txt', content: 'via-http' },
            },
          ],
        },
      ],
      [
        { type: 'text_delta', delta: 'Created.' },
        { type: 'done', toolCalls: [] },
      ],
    ]);
    app = createAgentApp({
      dbPath: ':memory:',
      masterKey: randomBytes(32).toString('base64'),
      ownerPassword: 'pw-for-tests',
      workspaces: [{ id: 'ws', name: 'HTTP WS', root }],
      llmFactory: () => llm,
    });
    await app.init();
    server = createServer(app.handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no address');
    base = `http://127.0.0.1:${addr.port}`;

    const login = await fetch(`${base}/agent-api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: 'pw-for-tests' }),
    });
    expect(login.status).toBe(200);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    csrfToken = ((await login.json()) as { csrfToken: string }).csrfToken;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    app.close();
    rmSync(root, { recursive: true, force: true });
  });

  afterEach(() => {
    // no-op: file assertions happen inside the test
  });

  it('lists workspaces without exposing host paths', async () => {
    const res = await fetch(`${base}/agent-api/workspaces`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { workspaces: Array<{ id: string; root?: string }> };
    expect(body.workspaces).toHaveLength(1);
    expect(body.workspaces[0].id).toBe('ws');
    expect(JSON.stringify(body)).not.toContain(root);
    expect(existsSync(root)).toBe(true);
  });

  it('runs create → SSE approval → approve → file written → completed', async () => {
    const create = await fetch(`${base}/agent-api/runs`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'x-csrf-token': csrfToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        prompt: 'create made.txt',
        provider: 'openai-compat',
        workspaceId: 'ws',
      }),
    });
    expect(create.status).toBe(201);
    const { run } = (await create.json()) as { run: { id: string } };

    const approval = await readSseUntil(base, run.id, cookie, (e) => e.type === 'approval.requested');
    const approvalId = String(approval.approvalId);
    expect(String(approval.toolName)).toBe('write_file');

    const decide = await fetch(
      `${base}/agent-api/runs/${run.id}/approvals/${approvalId}/decision`,
      {
        method: 'POST',
        headers: {
          Cookie: cookie,
          'x-csrf-token': csrfToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ decision: 'approved' }),
      },
    );
    expect(decide.status).toBe(204);

    await readSseUntil(base, run.id, cookie, (e) => e.type === 'run.completed');
    expect(readFileSync(join(root, 'made.txt'), 'utf8')).toBe('via-http');

    const snapshotRes = await fetch(`${base}/agent-api/runs/${run.id}`, {
      headers: { Cookie: cookie },
    });
    const snapshot = (await snapshotRes.json()) as { run: { status: string } };
    expect(snapshot.run.status).toBe('completed');
  });
});
