import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AgentApprovalRecord,
  AgentEventRecord,
  AgentRunRecord,
  ApprovalStatus,
  EncryptedSecret,
  ProviderKeyRecord,
  ProviderKind,
  RunStatus,
  SessionRecord,
  TokenUsage,
  UserRecord,
} from '../../domain.ts';
import type {
  ProviderKeyRepository,
  RunPatch,
  RunStore,
  SessionRepository,
  UserRepository,
} from '../../ports.ts';

// SQLite adapter implementing user/session/provider-key repositories.
// node:sqlite is built into Node >= 22.5 — no native dependency needed.
// SQL stays inside this adapter; services see only the port interfaces.

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_hash TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
CREATE TABLE IF NOT EXISTS provider_keys (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  hint TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  nonce TEXT NOT NULL,
  tag TEXT NOT NULL,
  wrapped_dek TEXT NOT NULL,
  dek_nonce TEXT NOT NULL,
  dek_tag TEXT NOT NULL,
  kek_version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_provider_keys_owner
  ON provider_keys(owner_id, provider, revoked_at);
CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_runs_owner ON agent_runs(owner_id, created_at);
CREATE TABLE IF NOT EXISTS agent_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES agent_runs(id),
  type TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_events_run ON agent_events(run_id, seq);
CREATE TABLE IF NOT EXISTS agent_approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(id),
  tool_call_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_approvals_run ON agent_approvals(run_id, status);
`;

interface UserRow {
  id: string;
  username: string;
  password_hash: string;
  created_at: string;
}

interface SessionRow {
  id: string;
  user_id: string;
  token_hash: string;
  csrf_hash: string | null;
  created_at: string;
  expires_at: string;
}

interface KeyRow {
  id: string;
  owner_id: string;
  provider: string;
  hint: string;
  ciphertext: string;
  nonce: string;
  tag: string;
  wrapped_dek: string;
  dek_nonce: string;
  dek_tag: string;
  kek_version: number;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

const WIPE = `ciphertext = '', nonce = '', tag = '', wrapped_dek = '',
              dek_nonce = '', dek_tag = ''`;

function toUser(row: UserRow): UserRecord {
  return {
    id: row.id,
    username: row.username,
    passwordHash: row.password_hash,
    createdAt: row.created_at,
  };
}

function toSession(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    tokenHash: row.token_hash,
    csrfTokenHash: row.csrf_hash,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

function toKey(row: KeyRow): ProviderKeyRecord {
  const secret: EncryptedSecret = {
    ciphertext: row.ciphertext,
    nonce: row.nonce,
    tag: row.tag,
    wrappedDek: row.wrapped_dek,
    dekNonce: row.dek_nonce,
    dekTag: row.dek_tag,
    kekVersion: row.kek_version,
  };
  return {
    id: row.id,
    ownerId: row.owner_id,
    provider: row.provider as ProviderKind,
    hint: row.hint,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    secret,
  };
}

export class SqliteRepositories
  implements UserRepository, SessionRepository, ProviderKeyRepository, RunStore
{
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  // ---- users ----

  async getByUsername(username: string): Promise<UserRecord | null> {
    const row = this.db
      .prepare('SELECT * FROM users WHERE username = ?')
      .get(username) as UserRow | undefined;
    return row ? toUser(row) : null;
  }

  async getById(id: string): Promise<UserRecord | null> {
    const row = this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(id) as UserRow | undefined;
    return row ? toUser(row) : null;
  }

  async createUser(record: UserRecord): Promise<UserRecord> {
    this.db
      .prepare(
        'INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(record.id, record.username, record.passwordHash, record.createdAt);
    return record;
  }

  // ---- sessions ----

  async createSession(record: SessionRecord): Promise<SessionRecord> {
    this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, token_hash, csrf_hash, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.userId,
        record.tokenHash,
        record.csrfTokenHash,
        record.createdAt,
        record.expiresAt,
      );
    return record;
  }

  async getByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    const row = this.db
      .prepare('SELECT * FROM sessions WHERE token_hash = ?')
      .get(tokenHash) as SessionRow | undefined;
    return row ? toSession(row) : null;
  }

  async updateCsrfTokenHash(sessionId: string, csrfTokenHash: string): Promise<void> {
    this.db
      .prepare('UPDATE sessions SET csrf_hash = ? WHERE id = ?')
      .run(csrfTokenHash, sessionId);
  }

  async deleteById(id: string): Promise<void> {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  }

  async deleteExpired(nowIso: string): Promise<void> {
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
  }

  // ---- provider keys ----

  async createKey(record: ProviderKeyRecord): Promise<ProviderKeyRecord> {
    this.db
      .prepare(
        `INSERT INTO provider_keys (
           id, owner_id, provider, hint, ciphertext, nonce, tag,
           wrapped_dek, dek_nonce, dek_tag, kek_version,
           created_at, updated_at, last_used_at, revoked_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.ownerId,
        record.provider,
        record.hint,
        record.secret.ciphertext,
        record.secret.nonce,
        record.secret.tag,
        record.secret.wrappedDek,
        record.secret.dekNonce,
        record.secret.dekTag,
        record.secret.kekVersion,
        record.createdAt,
        record.updatedAt,
        record.lastUsedAt,
        record.revokedAt,
      );
    return record;
  }

  async getKeyById(id: string): Promise<ProviderKeyRecord | null> {
    const row = this.db
      .prepare('SELECT * FROM provider_keys WHERE id = ?')
      .get(id) as KeyRow | undefined;
    return row ? toKey(row) : null;
  }

  async getActiveByOwnerProvider(
    ownerId: string,
    provider: ProviderKind,
  ): Promise<ProviderKeyRecord | null> {
    const row = this.db
      .prepare(
        `SELECT * FROM provider_keys
         WHERE owner_id = ? AND provider = ? AND revoked_at IS NULL
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(ownerId, provider) as KeyRow | undefined;
    return row ? toKey(row) : null;
  }

  async listActiveByOwner(ownerId: string): Promise<ProviderKeyRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM provider_keys
         WHERE owner_id = ? AND revoked_at IS NULL
         ORDER BY provider ASC, created_at DESC`,
      )
      .all(ownerId) as unknown as KeyRow[];
    return rows.map(toKey);
  }

  async revokeActiveByOwnerProvider(
    ownerId: string,
    provider: ProviderKind,
    atIso: string,
  ): Promise<void> {
    this.db
      .prepare(
        `UPDATE provider_keys SET revoked_at = ?, updated_at = ?, ${WIPE}
         WHERE owner_id = ? AND provider = ? AND revoked_at IS NULL`,
      )
      .run(atIso, atIso, ownerId, provider);
  }

  async revokeById(ownerId: string, id: string, atIso: string): Promise<boolean> {
    const existing = await this.getKeyById(id);
    if (!existing || existing.ownerId !== ownerId || existing.revokedAt !== null) {
      return false;
    }
    this.db
      .prepare(
        `UPDATE provider_keys SET revoked_at = ?, updated_at = ?, ${WIPE}
         WHERE id = ? AND owner_id = ?`,
      )
      .run(atIso, atIso, id, ownerId);
    return true;
  }

  async touchLastUsed(id: string, atIso: string): Promise<void> {
    this.db
      .prepare('UPDATE provider_keys SET last_used_at = ? WHERE id = ?')
      .run(atIso, id);
  }

  // ---- agent runs (RunStore) ----

  async createRun(record: AgentRunRecord): Promise<AgentRunRecord> {
    this.db
      .prepare(
        `INSERT INTO agent_runs (
           id, owner_id, provider, model, workspace_id, prompt, status, error,
           prompt_tokens, completion_tokens, created_at, updated_at, finished_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.ownerId,
        record.provider,
        record.model,
        record.workspaceId,
        record.prompt,
        record.status,
        record.error,
        record.usage.promptTokens,
        record.usage.completionTokens,
        record.createdAt,
        record.updatedAt,
        record.finishedAt,
      );
    return record;
  }

  async getRun(id: string): Promise<AgentRunRecord | null> {
    const row = this.db
      .prepare('SELECT * FROM agent_runs WHERE id = ?')
      .get(id) as RunRow | undefined;
    return row ? toRun(row) : null;
  }

  async updateRun(id: string, patch: RunPatch, atIso: string): Promise<void> {
    const sets: string[] = ['updated_at = ?'];
    const values: unknown[] = [atIso];
    if (patch.status !== undefined) {
      sets.push('status = ?');
      values.push(patch.status);
    }
    if (patch.error !== undefined) {
      sets.push('error = ?');
      values.push(patch.error);
    }
    if (patch.usage !== undefined) {
      sets.push('prompt_tokens = ?', 'completion_tokens = ?');
      values.push(patch.usage.promptTokens, patch.usage.completionTokens);
    }
    if (patch.finishedAt !== undefined) {
      sets.push('finished_at = ?');
      values.push(patch.finishedAt);
    }
    values.push(id);
    this.db
      .prepare(`UPDATE agent_runs SET ${sets.join(', ')} WHERE id = ?`)
      .run(...(values as never[]));
  }

  async appendEvent(
    runId: string,
    type: string,
    data: unknown,
    createdAtIso: string,
  ): Promise<AgentEventRecord> {
    const info = this.db
      .prepare(
        'INSERT INTO agent_events (run_id, type, data, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(runId, type, JSON.stringify(data), createdAtIso);
    return {
      seq: Number(info.lastInsertRowid),
      runId,
      type,
      data,
      createdAt: createdAtIso,
    };
  }

  async listEventsAfter(
    runId: string,
    afterSeq: number,
    limit = 500,
  ): Promise<AgentEventRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM agent_events WHERE run_id = ? AND seq > ?
         ORDER BY seq ASC LIMIT ?`,
      )
      .all(runId, afterSeq, limit) as unknown as EventRow[];
    return rows.map(toEvent);
  }

  async createApproval(
    record: AgentApprovalRecord,
  ): Promise<AgentApprovalRecord> {
    this.db
      .prepare(
        `INSERT INTO agent_approvals (
           id, run_id, tool_call_id, tool_name, summary, status, created_at, decided_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.runId,
        record.toolCallId,
        record.toolName,
        record.summary,
        record.status,
        record.createdAt,
        record.decidedAt,
      );
    return record;
  }

  async getApproval(id: string): Promise<AgentApprovalRecord | null> {
    const row = this.db
      .prepare('SELECT * FROM agent_approvals WHERE id = ?')
      .get(id) as ApprovalRow | undefined;
    return row ? toApproval(row) : null;
  }

  async decideApproval(
    id: string,
    status: ApprovalStatus,
    atIso: string,
  ): Promise<boolean> {
    const info = this.db
      .prepare(
        `UPDATE agent_approvals SET status = ?, decided_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(status, atIso, id);
    return Number(info.changes) > 0;
  }

  async listPendingApprovals(runId: string): Promise<AgentApprovalRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM agent_approvals
         WHERE run_id = ? AND status = 'pending' ORDER BY created_at ASC`,
      )
      .all(runId) as unknown as ApprovalRow[];
    return rows.map(toApproval);
  }
}

interface RunRow {
  id: string;
  owner_id: string;
  provider: string;
  model: string;
  workspace_id: string;
  prompt: string;
  status: string;
  error: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

interface EventRow {
  seq: number;
  run_id: string;
  type: string;
  data: string;
  created_at: string;
}

interface ApprovalRow {
  id: string;
  run_id: string;
  tool_call_id: string;
  tool_name: string;
  summary: string;
  status: string;
  created_at: string;
  decided_at: string | null;
}

function toRun(row: RunRow): AgentRunRecord {
  const usage: TokenUsage = {
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
  };
  return {
    id: row.id,
    ownerId: row.owner_id,
    provider: row.provider as ProviderKind,
    model: row.model,
    workspaceId: row.workspace_id,
    prompt: row.prompt,
    status: row.status as RunStatus,
    error: row.error,
    usage,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  };
}

function toEvent(row: EventRow): AgentEventRecord {
  let data: unknown = null;
  try {
    data = JSON.parse(row.data);
  } catch {
    data = null;
  }
  return { seq: row.seq, runId: row.run_id, type: row.type, data, createdAt: row.created_at };
}

function toApproval(row: ApprovalRow): AgentApprovalRecord {
  return {
    id: row.id,
    runId: row.run_id,
    toolCallId: row.tool_call_id,
    toolName: row.tool_name,
    summary: row.summary,
    status: row.status as ApprovalStatus,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
  };
}
