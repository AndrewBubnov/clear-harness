import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { NodeEnvelopeCipher } from '../src/adapters/crypto/NodeEnvelopeCipher.ts';
import { SqliteRepositories } from '../src/adapters/persistence/SqliteRepositories.ts';
import { VaultService } from '../src/services/VaultService.ts';

const SECRET = 'sk-test-secret-1234';

function makeVault() {
  const repos = new SqliteRepositories(':memory:');
  const vault = new VaultService({
    keys: repos,
    cipher: new NodeEnvelopeCipher(randomBytes(32)),
    clock: { now: () => new Date() },
    ids: { newId: () => randomUUID() },
  });
  return { repos, vault };
}

describe('VaultService', () => {
  let repos: SqliteRepositories | undefined;
  afterEach(() => {
    repos?.close();
    repos = undefined;
  });

  it('stores a key and exposes only metadata', async () => {
    const made = makeVault();
    repos = made.repos;
    const meta = await made.vault.putKey('owner-1', 'gemini', SECRET);

    expect(meta.provider).toBe('gemini');
    expect(meta.hint).toBe(SECRET.slice(-4));
    expect(JSON.stringify(meta)).not.toContain(SECRET);

    const list = await made.vault.listMetadata('owner-1');
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(SECRET);
    expect(JSON.stringify(list)).not.toContain('ciphertext');
  });

  it('decrypts only inside withProviderKey and records lastUsedAt', async () => {
    const made = makeVault();
    repos = made.repos;
    await made.vault.putKey('owner-1', 'openai-compat', SECRET);

    const seen = await made.vault.withProviderKey('owner-1', 'openai-compat', async (key) => key);
    expect(seen).toBe(SECRET);

    const [meta] = await made.vault.listMetadata('owner-1');
    expect(meta.lastUsedAt).not.toBeNull();
  });

  it('replaces the active key for a provider', async () => {
    const made = makeVault();
    repos = made.repos;
    const first = await made.vault.putKey('owner-1', 'glm', 'sk-old-1111');
    await made.vault.putKey('owner-1', 'glm', 'sk-new-2222');

    const list = await made.vault.listMetadata('owner-1');
    expect(list).toHaveLength(1);
    expect(list[0].id).not.toBe(first.id);

    const current = await made.vault.withProviderKey('owner-1', 'glm', async (k) => k);
    expect(current).toBe('sk-new-2222');
  });

  it('revoked keys are gone (and secret material wiped)', async () => {
    const made = makeVault();
    repos = made.repos;
    const meta = await made.vault.putKey('owner-1', 'anthropic', SECRET);
    await made.vault.revoke('owner-1', meta.id);

    await expect(
      made.vault.withProviderKey('owner-1', 'anthropic', async (k) => k),
    ).rejects.toThrow(/no key stored/);

    const raw = await made.repos.getKeyById(meta.id);
    expect(raw?.secret.ciphertext).toBe('');
    expect(raw?.secret.wrappedDek).toBe('');
  });

  it('isolates owners and other providers', async () => {
    const made = makeVault();
    repos = made.repos;
    await made.vault.putKey('owner-1', 'gemini', SECRET);

    await expect(
      made.vault.withProviderKey('owner-2', 'gemini', async (k) => k),
    ).rejects.toThrow(/no key stored/);
    await expect(
      made.vault.withProviderKey('owner-1', 'glm', async (k) => k),
    ).rejects.toThrow(/no key stored/);
  });

  it('validates input', async () => {
    const made = makeVault();
    repos = made.repos;
    await expect(made.vault.putKey('owner-1', 'gemini', '   ')).rejects.toThrow(/empty/);
    await expect(
      made.vault.putKey('owner-1', 'bogus' as never, SECRET),
    ).rejects.toThrow(/unknown provider/);
  });
});
