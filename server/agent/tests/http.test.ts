import { randomBytes } from 'node:crypto';
import { createServer, request, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentApp, type AgentApp } from '../src/composition.ts';

const SECRET = 'sk-live-super-secret-9876';
const PASSWORD = 'owner-password-for-tests';

let app: AgentApp;
let server: Server;
let base: string;
let cookie = '';
let csrfToken = '';

beforeAll(async () => {
  app = createAgentApp({
    dbPath: ':memory:',
    masterKey: randomBytes(32).toString('base64'),
    ownerUsername: 'owner',
    ownerPassword: PASSWORD,
  });
  await app.init();
  server = createServer(app.handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('no address');
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  app.close();
});

const authHeaders = (extra: Record<string, string> = {}) => ({
  Cookie: cookie,
  'x-csrf-token': csrfToken,
  ...extra,
});

describe('agent HTTP API', () => {
  it('health is public and contains nothing sensitive', async () => {
    const res = await fetch(`${base}/agent-api/health`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
  });

  it('rejects unauthenticated access to keys', async () => {
    const res = await fetch(`${base}/agent-api/keys`);
    expect(res.status).toBe(401);
  });

  it('rejects bad passwords', async () => {
    const res = await fetch(`${base}/agent-api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: 'wrong' }),
    });
    expect(res.status).toBe(401);
  });

  it('logs in, sets an HttpOnly cookie, and never leaks the password', async () => {
    const res = await fetch(`${base}/agent-api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: PASSWORD }),
    });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('agent_session=');
    expect(setCookie).toContain('HttpOnly');
    cookie = setCookie.split(';')[0];

    const text = await res.text();
    expect(text).not.toContain(PASSWORD);
    const body = JSON.parse(text) as { csrfToken: string; principal: { username: string } };
    expect(body.principal.username).toBe('owner');
    csrfToken = body.csrfToken;
    expect(csrfToken.length).toBeGreaterThan(20);
  });

  it('applies CSRF protection to key creation', async () => {
    const res = await fetch(`${base}/agent-api/keys`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'gemini', apiKey: SECRET }),
    });
    expect(res.status).toBe(403);
  });

  it('rejects cross-origin mutations', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        `${base}/agent-api/keys`,
        {
          method: 'POST',
          headers: {
            Cookie: cookie,
            'x-csrf-token': csrfToken,
            'Content-Type': 'application/json',
            Origin: 'http://evil.example',
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify({ provider: 'gemini', apiKey: SECRET }));
    });
    expect(status).toBe(403);
  });

  it('stores a key and returns metadata only (no secret anywhere)', async () => {
    const res = await fetch(`${base}/agent-api/keys`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ provider: 'gemini', apiKey: SECRET }),
    });
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain(SECRET);
    const body = JSON.parse(text) as { key: { id: string; provider: string; hint: string } };
    expect(body.key.provider).toBe('gemini');
    expect(body.key.hint).toBe(SECRET.slice(-4));

    const listRes = await fetch(`${base}/agent-api/keys`, { headers: { Cookie: cookie } });
    const listText = await listRes.text();
    expect(listText).not.toContain(SECRET);
    const list = JSON.parse(listText) as { keys: Array<{ id: string }> };
    expect(list.keys).toHaveLength(1);
    expect(list.keys[0].id).toBe(body.key.id);

    // Revoke via DELETE with CSRF.
    const del = await fetch(`${base}/agent-api/keys/${body.key.id}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    expect(del.status).toBe(204);

    const afterRes = await fetch(`${base}/agent-api/keys`, { headers: { Cookie: cookie } });
    const after = (await afterRes.json()) as { keys: unknown[] };
    expect(after.keys).toHaveLength(0);
  });

  it('404s on unknown routes', async () => {
    const res = await fetch(`${base}/agent-api/nope`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(404);
  });
});
