import type {
  AgentApprovalRecord,
  AgentEventRecord,
  AgentRunRecord,
  ApprovalStatus,
  EncryptedSecret,
  LlmTurnEvent,
  LlmTurnRequest,
  PermissionDecision,
  Principal,
  ProviderKeyMetadata,
  ProviderKeyRecord,
  ProviderKind,
  ResolvedSession,
  RunStatus,
  SessionRecord,
  TokenUsage,
  ToolContext,
  ToolDefinition,
  ToolResult,
  UserRecord,
  WorkspaceInfo,
} from './domain.ts';

// Ports (interfaces). Application services depend only on these;
// infrastructure adapters (SQLite, node:crypto, HTTP) implement them.
// This is the dependency-inversion seam: swap adapters, keep the core.

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  newId(): string;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, encoded: string): Promise<boolean>;
}

/** Envelope encryption: per-secret DEK wrapped by a KEK (env locally, KMS later). */
export interface KeyEncryptionPort {
  encryptSecret(plaintext: string, aad: string): Promise<EncryptedSecret>;
  decryptSecret(secret: EncryptedSecret, aad: string): Promise<string>;
}

export interface UserRepository {
  getByUsername(username: string): Promise<UserRecord | null>;
  getById(id: string): Promise<UserRecord | null>;
  createUser(record: UserRecord): Promise<UserRecord>;
}

export interface SessionRepository {
  createSession(record: SessionRecord): Promise<SessionRecord>;
  getByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  updateCsrfTokenHash(sessionId: string, csrfTokenHash: string): Promise<void>;
  deleteById(id: string): Promise<void>;
  deleteExpired(nowIso: string): Promise<void>;
}

export interface ProviderKeyRepository {
  createKey(record: ProviderKeyRecord): Promise<ProviderKeyRecord>;
  getKeyById(id: string): Promise<ProviderKeyRecord | null>;
  getActiveByOwnerProvider(
    ownerId: string,
    provider: ProviderKind,
  ): Promise<ProviderKeyRecord | null>;
  listActiveByOwner(ownerId: string): Promise<ProviderKeyRecord[]>;
  /** Revoke + wipe secret material for the owner's active key of a provider. */
  revokeActiveByOwnerProvider(
    ownerId: string,
    provider: ProviderKind,
    atIso: string,
  ): Promise<void>;
  /** Revoke + wipe one key. Owner-scoped. Returns false when not found. */
  revokeById(ownerId: string, id: string, atIso: string): Promise<boolean>;
  touchLastUsed(id: string, atIso: string): Promise<void>;
}

/**
 * The narrow credential seam. Implementations hand the plaintext to the
 * callback only for the duration of one provider call; callers never
 * receive, log, or serialize the secret.
 */
export interface SecretProvider {
  withProviderKey<T>(
    ownerId: string,
    provider: ProviderKind,
    use: (apiKey: string) => Promise<T>,
  ): Promise<T>;
  /**
   * Infrastructure adapters only (never call from runtime/services):
   * decrypts the key for streaming provider calls where a callback
   * boundary would buffer the whole turn. The caller must not log,
   * return, or persist the returned string.
   */
  getKey(ownerId: string, provider: ProviderKind): Promise<string>;
}

export interface AuditEvent {
  /** e.g. "auth.login.success", "auth.login.failure", "key.stored", "key.revoked". */
  type: string;
  principalId?: string;
  /** Safe metadata only: provider names, ids, counts. Never secrets or prompts. */
  metadata?: Record<string, string>;
}

export interface AuditSink {
  record(event: AuditEvent): void;
}

export interface LoginResult {
  /** Opaque session token — goes into an HttpOnly cookie, never returned to JS storage. */
  sessionToken: string;
  /** CSRF token for mutating requests (rotated on /auth/me). */
  csrfToken: string;
  principal: Principal;
}

export interface AuthServicePort {
  ensureOwner(username: string, password: string): Promise<Principal>;
  login(username: string, password: string): Promise<LoginResult>;
  resolveSession(token: string | undefined): Promise<ResolvedSession | null>;
  rotateCsrf(sessionId: string): Promise<string>;
  verifyCsrf(session: SessionRecord, presented: string | undefined): boolean;
  logout(sessionId: string, principalId?: string): Promise<void>;
}

export interface VaultServicePort extends SecretProvider {
  putKey(
    ownerId: string,
    provider: ProviderKind,
    apiKey: string,
  ): Promise<ProviderKeyMetadata>;
  listMetadata(ownerId: string): Promise<ProviderKeyMetadata[]>;
  revoke(ownerId: string, keyId: string): Promise<void>;
}

// ---- Agent ports ----

/** One normalized model turn (streaming). Adapters hide provider wire formats. */
export interface LlmPort {
  streamTurn(request: LlmTurnRequest): AsyncIterable<LlmTurnEvent>;
}

export type LlmPortFactory = (provider: ProviderKind, ownerId: string) => LlmPort;

export interface ToolPort {
  definition: ToolDefinition;
  execute(args: unknown, ctx: ToolContext): Promise<ToolResult>;
}

/** Deterministic policy — server code, never the model. */
export interface PermissionPolicy {
  evaluate(
    ctx: ToolContext,
    tool: ToolDefinition,
    args: unknown,
  ): Promise<PermissionDecision>;
}

export type ApprovalDecision = 'approved' | 'denied' | 'expired';

/** Waits for a human decision on a pending approval. Server-side state wins. */
export interface ApprovalGate {
  waitForDecision(
    approvalId: string,
    opts: { signal: AbortSignal; timeoutMs: number },
  ): Promise<ApprovalDecision>;
  resolve(approvalId: string, decision: ApprovalDecision): boolean;
}

/** In-process fan-out of run events to SSE subscribers. */
export interface RunEventBus {
  publish(event: AgentEventRecord): void;
  subscribe(runId: string, listener: (event: AgentEventRecord) => void): () => void;
}

export interface RunPatch {
  status?: RunStatus;
  error?: string | null;
  usage?: TokenUsage;
  finishedAt?: string | null;
}

export interface RunStore {
  createRun(record: AgentRunRecord): Promise<AgentRunRecord>;
  getRun(id: string): Promise<AgentRunRecord | null>;
  updateRun(id: string, patch: RunPatch, atIso: string): Promise<void>;
  appendEvent(
    runId: string,
    type: string,
    data: unknown,
    createdAtIso: string,
  ): Promise<AgentEventRecord>;
  listEventsAfter(
    runId: string,
    afterSeq: number,
    limit?: number,
  ): Promise<AgentEventRecord[]>;
  createApproval(record: AgentApprovalRecord): Promise<AgentApprovalRecord>;
  getApproval(id: string): Promise<AgentApprovalRecord | null>;
  decideApproval(
    id: string,
    status: ApprovalStatus,
    atIso: string,
  ): Promise<boolean>;
  listPendingApprovals(runId: string): Promise<AgentApprovalRecord[]>;
}

export interface WorkspaceRegistry {
  list(): WorkspaceInfo[];
  resolve(id: string): WorkspaceInfo | undefined;
}

