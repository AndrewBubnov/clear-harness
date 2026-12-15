import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AgentEventRecord, ResolvedSession } from '../../domain.ts';
import { isProviderKind } from '../../domain.ts';
import { AppError, ForbiddenError, PayloadTooLargeError, ValidationError } from '../../errors.ts';
import type { VaultServicePort } from '../../ports.ts';
import type { AuthService } from '../../services/AuthService.ts';
import type { AgentRunService } from '../../services/AgentRunService.ts';

// HTTP adapter: the only place that knows about cookies, headers, and routes.
// Domain services stay transport-agnostic; this adapter maps AppError -> HTTP.

const PREFIX = '/agent-api';
const COOKIE_NAME = 'agent_session';
const CSRF_HEADER = 'x-csrf-token';
const MAX_BODY_BYTES = 16 * 1024;

export interface HttpDeps {
  auth: AuthService;
  vault: VaultServicePort;
  runs?: AgentRunService;
  /** Set Secure cookie flag (true behind HTTPS). */
  secureCookies?: boolean;
  sessionMaxAgeSec?: number;
}

export function createAgentHttpHandler(deps: HttpDeps) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      await route(deps, req, res);
    } catch (err) {
      if (err instanceof AppError) {
        sendJson(res, err.status, { error: { code: err.code, message: err.message } });
      } else {
        // Never echo upstream/internal details to the client.
        console.error('[agent-api] unhandled error:', err);
        sendJson(res, 500, {
          error: { code: 'internal_error', message: 'Internal server error' },
        });
      }
    }
  };
}

async function route(deps: HttpDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname;
  const method = req.method ?? 'GET';

  if (method === 'GET' && path === `${PREFIX}/health`) {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (method === 'POST' && path === `${PREFIX}/auth/login`) {
    assertSameOrigin(req);
    const body = await readJsonBody(req);
    const username = requireString(body, 'username');
    const password = requireString(body, 'password');
    const result = await deps.auth.login(username, password);
    setSessionCookie(req, res, deps, result.sessionToken);
    sendJson(res, 200, { principal: result.principal, csrfToken: result.csrfToken });
    return;
  }

  if (method === 'POST' && path === `${PREFIX}/auth/logout`) {
    const resolved = await requireAuth(deps, req);
    assertMutation(deps, req, resolved);
    await deps.auth.logout(resolved.session.id, resolved.principal.id);
    clearSessionCookie(res, deps);
    sendNoContent(res);
    return;
  }

  if (method === 'GET' && path === `${PREFIX}/auth/me`) {
    const resolved = await requireAuth(deps, req);
    const csrfToken = await deps.auth.rotateCsrf(resolved.session.id);
    sendJson(res, 200, { principal: resolved.principal, csrfToken });
    return;
  }

  if (method === 'GET' && path === `${PREFIX}/keys`) {
    const resolved = await requireAuth(deps, req);
    const keys = await deps.vault.listMetadata(resolved.principal.id);
    sendJson(res, 200, { keys });
    return;
  }

  if (method === 'POST' && path === `${PREFIX}/keys`) {
    const resolved = await requireAuth(deps, req);
    assertMutation(deps, req, resolved);
    const body = await readJsonBody(req);
    const provider = body.provider;
    if (!isProviderKind(provider)) {
      throw new ValidationError(`unknown provider '${String(provider)}'`);
    }
    const apiKey = requireString(body, 'apiKey');
    const metadata = await deps.vault.putKey(resolved.principal.id, provider, apiKey);
    sendJson(res, 201, { key: metadata });
    return;
  }

  const keyMatch = path.match(new RegExp(`^${PREFIX}/keys/([^/]+)$`));
  if (method === 'DELETE' && keyMatch) {
    const resolved = await requireAuth(deps, req);
    assertMutation(deps, req, resolved);
    await deps.vault.revoke(resolved.principal.id, decodeURIComponent(keyMatch[1]));
    sendNoContent(res);
    return;
  }

  // ---- agent runs ----
  const runs = deps.runs;
  if (!runs) throw new AppError(404, 'not_found', 'Not found');

  if (method === 'GET' && path === `${PREFIX}/workspaces`) {
    const resolved = await requireAuth(deps, req);
    sendJson(res, 200, { workspaces: runs.listWorkspaces(resolved.principal.id) });
    return;
  }

  if (method === 'POST' && path === `${PREFIX}/runs`) {
    const resolved = await requireAuth(deps, req);
    assertMutation(deps, req, resolved);
    const body = await readJsonBody(req);
    const provider = body.provider;
    if (!isProviderKind(provider)) {
      throw new ValidationError(`unknown provider '${String(provider)}'`);
    }
    const workspaceId = requireString(body, 'workspaceId');
    const model = typeof body.model === 'string' ? body.model : undefined;
    const run = await runs.createRun(resolved.principal.id, {
      prompt: requireString(body, 'prompt'),
      provider,
      model,
      workspaceId,
    });
    sendJson(res, 201, { run });
    return;
  }

  const eventsMatch = path.match(new RegExp(`^${PREFIX}/runs/([^/]+)/events$`));
  if (method === 'GET' && eventsMatch) {
    const resolved = await requireAuth(deps, req);
    await handleRunEvents(deps, req, res, resolved, decodeURIComponent(eventsMatch[1]), url);
    return;
  }

  const decisionMatch = path.match(
    new RegExp(`^${PREFIX}/runs/([^/]+)/approvals/([^/]+)/decision$`),
  );
  if (method === 'POST' && decisionMatch) {
    const resolved = await requireAuth(deps, req);
    assertMutation(deps, req, resolved);
    const body = await readJsonBody(req);
    const decision = body.decision;
    if (decision !== 'approved' && decision !== 'denied') {
      throw new ValidationError("decision must be 'approved' or 'denied'");
    }
    await runs.resolveApproval(
      resolved.principal.id,
      decodeURIComponent(decisionMatch[1]),
      decodeURIComponent(decisionMatch[2]),
      decision,
    );
    sendNoContent(res);
    return;
  }

  const cancelMatch = path.match(new RegExp(`^${PREFIX}/runs/([^/]+)/cancel$`));
  if (method === 'POST' && cancelMatch) {
    const resolved = await requireAuth(deps, req);
    assertMutation(deps, req, resolved);
    await runs.cancelRun(resolved.principal.id, decodeURIComponent(cancelMatch[1]));
    sendNoContent(res);
    return;
  }

  const runMatch = path.match(new RegExp(`^${PREFIX}/runs/([^/]+)$`));
  if (method === 'GET' && runMatch) {
    const resolved = await requireAuth(deps, req);
    const snapshot = await runs.getSnapshot(
      resolved.principal.id,
      decodeURIComponent(runMatch[1]),
    );
    sendJson(res, 200, snapshot);
    return;
  }

  throw new AppError(404, 'not_found', 'Not found');
}

const TERMINAL_EVENT_TYPES = new Set(['run.completed', 'run.failed', 'run.cancelled']);

/**
 * SSE stream for one run: replay persisted events after the client's
 * Last-Event-ID (EventSource resends it on reconnect), then live events
 * from the bus. Closes itself after the terminal event.
 */
async function handleRunEvents(
  deps: HttpDeps,
  req: IncomingMessage,
  res: ServerResponse,
  resolved: ResolvedSession,
  runId: string,
  url: URL,
): Promise<void> {
  const runs = deps.runs;
  if (!runs) throw new AppError(404, 'not_found', 'Not found');
  // Owner check + 404 before switching to event-stream.
  await runs.getRun(resolved.principal.id, runId);

  const lastEventIdHeader = Number(req.headers['last-event-id']);
  const afterParam = Number(url.searchParams.get('after') ?? '');
  let lastSent = Number.isFinite(lastEventIdHeader) && lastEventIdHeader > 0
    ? lastEventIdHeader
    : Number.isFinite(afterParam) && afterParam > 0
      ? afterParam
      : 0;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  let closed = false;
  const pending: AgentEventRecord[] = [];
  let replaying = true;

  const send = (event: AgentEventRecord): void => {
    if (closed || event.seq <= lastSent) return;
    lastSent = event.seq;
    const payload = {
      seq: event.seq,
      type: event.type,
      runId: event.runId,
      createdAt: event.createdAt,
      ...(typeof event.data === 'object' && event.data !== null
        ? (event.data as Record<string, unknown>)
        : { data: event.data }),
    };
    res.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(payload)}\n\n`);
    if (TERMINAL_EVENT_TYPES.has(event.type)) cleanup();
  };

  const unsubscribe = runs.subscribe(runId, (event) => {
    if (replaying) {
      pending.push(event);
    } else {
      send(event);
    }
  });

  const heartbeat = setInterval(() => {
    if (!closed) res.write(': ping\n\n');
  }, 25_000);
  (heartbeat as { unref?: () => void }).unref?.();

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
    res.end();
  };
  req.on('close', cleanup);

  const replay = await runs.listEventsAfter(resolved.principal.id, runId, lastSent);
  for (const event of replay) {
    send(event);
    if (closed) return;
  }
  replaying = false;
  for (const event of pending) {
    send(event);
    if (closed) return;
  }
  pending.length = 0;
}

// ---- helpers ----

async function requireAuth(deps: HttpDeps, req: IncomingMessage): Promise<ResolvedSession> {
  const token = parseCookies(req)[COOKIE_NAME];
  return deps.auth.requireSession(token);
}

function assertMutation(deps: HttpDeps, req: IncomingMessage, resolved: ResolvedSession): void {
  assertSameOrigin(req);
  const presented = req.headers[CSRF_HEADER];
  const value = Array.isArray(presented) ? presented[0] : presented;
  if (!deps.auth.verifyCsrf(resolved.session, value)) {
    throw new ForbiddenError('Missing or invalid CSRF token');
  }
}

/** Same-origin check for mutating/auth routes. Absent Origin (curl/tests) is allowed. */
function assertSameOrigin(req: IncomingMessage): void {
  const origin = req.headers.origin;
  if (!origin) return;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new ForbiddenError('Invalid Origin');
  }
  if (originHost !== req.headers.host) {
    throw new ForbiddenError('Cross-origin request rejected');
  }
}

function parseCookies(req: IncomingMessage): Record<string, string> {
  const header = req.headers.cookie;
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name) out[name] = decodeURIComponent(value);
  }
  return out;
}

function setSessionCookie(
  req: IncomingMessage,
  res: ServerResponse,
  deps: HttpDeps,
  token: string,
): void {
  const maxAge = deps.sessionMaxAgeSec ?? 7 * 24 * 60 * 60;
  const secure = deps.secureCookies ?? isHttps(req);
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    `Path=${PREFIX}`,
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res: ServerResponse, deps: HttpDeps): void {
  const parts = [
    `${COOKIE_NAME}=`,
    'HttpOnly',
    `Path=${PREFIX}`,
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (deps.secureCookies) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function isHttps(req: IncomingMessage): boolean {
  const proto = req.headers['x-forwarded-proto'];
  return proto === 'https' || Boolean((req.socket as { encrypted?: boolean }).encrypted);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new PayloadTooLargeError();
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ValidationError('Request body must be valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ValidationError('Request body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function requireString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new ValidationError(`field '${field}' must be a non-empty string`);
  }
  return value;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendNoContent(res: ServerResponse): void {
  res.writeHead(204, { 'Cache-Control': 'no-store' });
  res.end();
}
