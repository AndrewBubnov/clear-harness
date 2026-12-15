import {
  isProviderKind,
  type ProviderKeyMetadata,
  type ProviderKeyRecord,
  type ProviderKind,
} from '../domain.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import type {
  AuditSink,
  Clock,
  IdGenerator,
  KeyEncryptionPort,
  ProviderKeyRepository,
  VaultServicePort,
} from '../ports.ts';

const MAX_KEY_LENGTH = 512;

export interface VaultServiceDeps {
  keys: ProviderKeyRepository;
  cipher: KeyEncryptionPort;
  clock: Clock;
  ids: IdGenerator;
  audit?: AuditSink;
}

/**
 * Encrypted BYOK key vault. Plaintext exists in memory only between the
 * enrollment request and encryption, or inside the `use` callback of
 * withProviderKey. Metadata returned to the client never includes secrets.
 * AAD binds each ciphertext to (owner, provider, recordId).
 */
export class VaultService implements VaultServicePort {
  private readonly keys: ProviderKeyRepository;
  private readonly cipher: KeyEncryptionPort;
  private readonly clock: Clock;
  private readonly ids: IdGenerator;
  private readonly audit?: AuditSink;

  constructor(deps: VaultServiceDeps) {
    this.keys = deps.keys;
    this.cipher = deps.cipher;
    this.clock = deps.clock;
    this.ids = deps.ids;
    this.audit = deps.audit;
  }

  async putKey(
    ownerId: string,
    provider: ProviderKind,
    apiKey: string,
  ): Promise<ProviderKeyMetadata> {
    if (!isProviderKind(provider)) {
      throw new ValidationError(`unknown provider '${String(provider)}'`);
    }
    const secret = apiKey.trim();
    if (!secret) throw new ValidationError('apiKey must not be empty');
    if (secret.length > MAX_KEY_LENGTH) {
      throw new ValidationError('apiKey is too long');
    }

    const id = this.ids.newId();
    const now = this.clock.now().toISOString();
    const encrypted = await this.cipher.encryptSecret(secret, aad(ownerId, provider, id));

    // One active key per (owner, provider): storing a new one revokes the old.
    await this.keys.revokeActiveByOwnerProvider(ownerId, provider, now);
    const record: ProviderKeyRecord = {
      id,
      ownerId,
      provider,
      hint: secret.slice(-4),
      createdAt: now,
      updatedAt: now,
      lastUsedAt: null,
      revokedAt: null,
      secret: encrypted,
    };
    await this.keys.createKey(record);
    this.audit?.record({
      type: 'key.stored',
      principalId: ownerId,
      metadata: { provider, keyId: id },
    });
    return toMetadata(record);
  }

  async listMetadata(ownerId: string): Promise<ProviderKeyMetadata[]> {
    const records = await this.keys.listActiveByOwner(ownerId);
    return records.map(toMetadata);
  }

  async revoke(ownerId: string, keyId: string): Promise<void> {
    const at = this.clock.now().toISOString();
    const revoked = await this.keys.revokeById(ownerId, keyId, at);
    if (!revoked) throw new NotFoundError('key not found');
    this.audit?.record({
      type: 'key.revoked',
      principalId: ownerId,
      metadata: { keyId },
    });
  }

  async withProviderKey<T>(
    ownerId: string,
    provider: ProviderKind,
    use: (apiKey: string) => Promise<T>,
  ): Promise<T> {
    const record = await this.keys.getActiveByOwnerProvider(ownerId, provider);
    if (!record) {
      throw new NotFoundError(`no key stored for provider '${provider}'`);
    }
    const plaintext = await this.cipher.decryptSecret(
      record.secret,
      aad(ownerId, provider, record.id),
    );
    try {
      return await use(plaintext);
    } finally {
      await this.keys.touchLastUsed(record.id, this.clock.now().toISOString());
    }
  }

  async getKey(ownerId: string, provider: ProviderKind): Promise<string> {
    const record = await this.keys.getActiveByOwnerProvider(ownerId, provider);
    if (!record) {
      throw new NotFoundError(`no key stored for provider '${provider}'`);
    }
    const plaintext = await this.cipher.decryptSecret(
      record.secret,
      aad(ownerId, provider, record.id),
    );
    await this.keys.touchLastUsed(record.id, this.clock.now().toISOString());
    // Infra-adapter seam (documented on the port). The string itself cannot
    // be wiped in JS; callers must keep its lifetime to one provider call.
    return plaintext;
  }
}

function aad(ownerId: string, provider: ProviderKind, recordId: string): string {
  return `provider-key|${ownerId}|${provider}|${recordId}`;
}

function toMetadata(record: ProviderKeyRecord): ProviderKeyMetadata {
  return {
    id: record.id,
    ownerId: record.ownerId,
    provider: record.provider,
    hint: record.hint,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastUsedAt: record.lastUsedAt,
  };
}
