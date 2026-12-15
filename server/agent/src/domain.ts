// Domain types for the local agent server. Pure data — no I/O, no framework.

export type ProviderKind =
  | 'gemini'
  | 'openai-compat'
  | 'openrouter'
  | 'anthropic'
  | 'glm'
  | 'nvidia';

export const PROVIDERS: readonly ProviderKind[] = [
  'gemini',
  'openai-compat',
  'openrouter',
  'anthropic',
  'glm',
  'nvidia',
] as const;

export function isProviderKind(value: unknown): value is ProviderKind {
  return typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value);
}

/** Authenticated identity. Single-owner locally, multi-user later — same shape. */
export interface Principal {
  id: string;
  username: string;
}

export interface UserRecord {
  id: string;
  username: string;
  passwordHash: string;
  createdAt: string; // ISO timestamp
}

export interface SessionRecord {
  id: string;
  userId: string;
  /** SHA-256 hex of the opaque session token (the token itself is never stored). */
  tokenHash: string;
  /** SHA-256 hex of the current CSRF token; null until one is issued. */
  csrfTokenHash: string | null;
  createdAt: string; // ISO timestamp
  expiresAt: string; // ISO timestamp
}

/** What the client may see about a stored key. Never contains the secret. */
export interface ProviderKeyMetadata {
  id: string;
  ownerId: string;
  provider: ProviderKind;
  /** Last 4 characters of the key, for display only (e.g. "••1234"). */
  hint: string;
  createdAt: string; // ISO timestamp
  updatedAt: string; // ISO timestamp
  lastUsedAt: string | null; // ISO timestamp
}

/** Envelope-encrypted secret material, as persisted. */
export interface EncryptedSecret {
  ciphertext: string; // base64
  nonce: string; // base64 (12 bytes)
  tag: string; // base64 (16 bytes)
  wrappedDek: string; // base64 — data-encryption key wrapped by the KEK
  dekNonce: string; // base64 (12 bytes)
  dekTag: string; // base64 (16 bytes)
  kekVersion: number;
}

export interface ProviderKeyRecord extends ProviderKeyMetadata {
  secret: EncryptedSecret;
  revokedAt: string | null; // ISO timestamp; secret fields are wiped on revoke
}

/** Resolved session: who is calling + which session record backs it. */
export interface ResolvedSession {
  principal: Principal;
  session: SessionRecord;
}

// ---- Agent runs ----

export type RunStatus =
  | 'running'
  | 'waiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
}

export interface AgentRunRecord {
  id: string;
  ownerId: string;
  provider: ProviderKind;
  model: string;
  workspaceId: string;
  prompt: string;
  status: RunStatus;
  error: string | null;
  usage: TokenUsage;
  createdAt: string; // ISO timestamp
  updatedAt: string; // ISO timestamp
  finishedAt: string | null; // ISO timestamp
}

/** One persisted domain event of a run (data = JSON payload). */
export interface AgentEventRecord {
  seq: number; // monotonic per-store sequence, used as SSE id / Last-Event-ID
  runId: string;
  type: string;
  data: unknown;
  createdAt: string; // ISO timestamp
}

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired';

export interface AgentApprovalRecord {
  id: string;
  runId: string;
  toolCallId: string;
  toolName: string;
  /** Human-readable summary for the approval UI (e.g. target path). */
  summary: string;
  status: ApprovalStatus;
  createdAt: string; // ISO timestamp
  decidedAt: string | null; // ISO timestamp
}

export interface WorkspaceInfo {
  id: string;
  name: string;
  /** Absolute host path on the server. Never accepted from the client. */
  root: string;
}

// ---- Normalized LLM conversation (provider adapters translate to/from wire) ----

export interface LlmToolCall {
  id: string;
  name: string;
  /** Parsed JSON arguments (object). Adapters yield {} on malformed JSON. */
  arguments: unknown;
}

export type ModelMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls: LlmToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string };

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON Schema for the arguments object. */
  parameters: Record<string, unknown>;
  risk: 'read' | 'write';
}

export interface LlmTurnRequest {
  model: string;
  messages: ModelMessage[];
  tools: ToolDefinition[];
  signal: AbortSignal;
}

export type LlmTurnEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'reasoning_delta'; delta: string }
  | {
      type: 'done';
      toolCalls: LlmToolCall[];
      finishReason?: string;
      usage?: TokenUsage;
    };

export interface ToolContext {
  runId: string;
  workspaceRoot: string;
  signal: AbortSignal;
}

export interface ToolResult {
  content: string;
}

export type PermissionDecision = 'allow' | 'deny' | 'ask';

