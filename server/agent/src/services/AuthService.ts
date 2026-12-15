import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Principal, ResolvedSession, SessionRecord } from '../domain.ts';
import { UnauthorizedError, ValidationError } from '../errors.ts';
import type {
  AuditSink,
  AuthServicePort,
  Clock,
  IdGenerator,
  LoginResult,
  PasswordHasher,
  SessionRepository,
  UserRepository,
} from '../ports.ts';

const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TOKEN_BYTES = 32;

const sha256Hex = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

export interface AuthServiceDeps {
  users: UserRepository;
  sessions: SessionRepository;
  hasher: PasswordHasher;
  clock: Clock;
  ids: IdGenerator;
  sessionTtlMs?: number;
  audit?: AuditSink;
}

/**
 * Single-owner auth for the local server: username + password (hash via
 * PasswordHasher port), opaque session tokens stored only as SHA-256
 * hashes, per-session CSRF tokens (also stored hashed, rotated on demand).
 * The identity concept (Principal) is already owner-scoped, so a future
 * OIDC/passkey adapter can issue the same sessions.
 */
export class AuthService implements AuthServicePort {
  private readonly users: UserRepository;
  private readonly sessions: SessionRepository;
  private readonly hasher: PasswordHasher;
  private readonly clock: Clock;
  private readonly ids: IdGenerator;
  private readonly sessionTtlMs: number;
  private readonly audit?: AuditSink;

  constructor(deps: AuthServiceDeps) {
    this.users = deps.users;
    this.sessions = deps.sessions;
    this.hasher = deps.hasher;
    this.clock = deps.clock;
    this.ids = deps.ids;
    this.sessionTtlMs = deps.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.audit = deps.audit;
  }

  /** Bootstrap: create the owner account on first run. No-op if it exists. */
  async ensureOwner(username: string, password: string): Promise<Principal> {
    const existing = await this.users.getByUsername(username);
    if (existing) return { id: existing.id, username: existing.username };
    if (!password) {
      throw new ValidationError('AGENT_OWNER_PASSWORD is required for first-run bootstrap');
    }
    const passwordHash = await this.hasher.hash(password);
    const now = this.clock.now().toISOString();
    const user = await this.users.createUser({
      id: this.ids.newId(),
      username,
      passwordHash,
      createdAt: now,
    });
    this.audit?.record({ type: 'auth.owner.bootstrapped', principalId: user.id });
    return { id: user.id, username: user.username };
  }

  async login(username: string, password: string): Promise<LoginResult> {
    const user = await this.users.getByUsername(username);
    const ok = user !== null && (await this.hasher.verify(password, user.passwordHash));
    if (!user || !ok) {
      this.audit?.record({ type: 'auth.login.failure' });
      // Same message for unknown user and wrong password.
      throw new UnauthorizedError('Invalid credentials');
    }

    const sessionToken = randomBytes(TOKEN_BYTES).toString('base64url');
    const csrfToken = randomBytes(TOKEN_BYTES).toString('base64url');
    const now = this.clock.now();
    await this.sessions.createSession({
      id: this.ids.newId(),
      userId: user.id,
      tokenHash: sha256Hex(sessionToken),
      csrfTokenHash: sha256Hex(csrfToken),
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + this.sessionTtlMs).toISOString(),
    });
    this.audit?.record({ type: 'auth.login.success', principalId: user.id });
    return {
      sessionToken,
      csrfToken,
      principal: { id: user.id, username: user.username },
    };
  }

  async resolveSession(token: string | undefined): Promise<ResolvedSession | null> {
    if (!token) return null;
    const session = await this.sessions.getByTokenHash(sha256Hex(token));
    if (!session) return null;
    if (new Date(session.expiresAt).getTime() <= this.clock.now().getTime()) {
      await this.sessions.deleteById(session.id);
      return null;
    }
    const user = await this.users.getById(session.userId);
    if (!user) return null;
    return { principal: { id: user.id, username: user.username }, session };
  }

  async requireSession(token: string | undefined): Promise<ResolvedSession> {
    const resolved = await this.resolveSession(token);
    if (!resolved) throw new UnauthorizedError('Not authenticated');
    return resolved;
  }

  async rotateCsrf(sessionId: string): Promise<string> {
    const csrfToken = randomBytes(TOKEN_BYTES).toString('base64url');
    await this.sessions.updateCsrfTokenHash(sessionId, sha256Hex(csrfToken));
    return csrfToken;
  }

  verifyCsrf(session: SessionRecord, presented: string | undefined): boolean {
    if (!presented || !session.csrfTokenHash) return false;
    const a = Buffer.from(sha256Hex(presented), 'hex');
    const b = Buffer.from(session.csrfTokenHash, 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  async logout(sessionId: string, principalId?: string): Promise<void> {
    await this.sessions.deleteById(sessionId);
    this.audit?.record({ type: 'auth.logout', principalId });
  }
}
