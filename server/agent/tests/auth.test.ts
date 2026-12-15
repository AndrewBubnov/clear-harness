import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { ScryptPasswordHasher } from '../src/adapters/crypto/ScryptPasswordHasher.ts';
import { SqliteRepositories } from '../src/adapters/persistence/SqliteRepositories.ts';
import { AuthService } from '../src/services/AuthService.ts';

const PASSWORD = 'correct horse battery staple';

function makeAuth(clockNow?: () => Date, sessionTtlMs?: number) {
  const repos = new SqliteRepositories(':memory:');
  const auth = new AuthService({
    users: repos,
    sessions: repos,
    hasher: new ScryptPasswordHasher(),
    clock: { now: clockNow ?? (() => new Date()) },
    ids: { newId: () => randomUUID() },
    sessionTtlMs,
  });
  return { repos, auth };
}

describe('AuthService', () => {
  let repos: SqliteRepositories | undefined;
  afterEach(() => {
    repos?.close();
    repos = undefined;
  });

  it('bootstraps the owner and logs in', async () => {
    const made = makeAuth();
    repos = made.repos;
    await made.auth.ensureOwner('owner', PASSWORD);

    // Re-bootstrap is a no-op (does not reset the password).
    await made.auth.ensureOwner('owner', 'something-else');

    const login = await made.auth.login('owner', PASSWORD);
    expect(login.principal.username).toBe('owner');
    expect(login.sessionToken.length).toBeGreaterThan(20);
    expect(login.csrfToken.length).toBeGreaterThan(20);

    const resolved = await made.auth.resolveSession(login.sessionToken);
    expect(resolved?.principal.username).toBe('owner');
    expect(made.auth.verifyCsrf(resolved!.session, login.csrfToken)).toBe(true);
    expect(made.auth.verifyCsrf(resolved!.session, 'wrong-token')).toBe(false);
    expect(made.auth.verifyCsrf(resolved!.session, undefined)).toBe(false);
  });

  it('rejects wrong passwords and unknown users identically', async () => {
    const made = makeAuth();
    repos = made.repos;
    await made.auth.ensureOwner('owner', PASSWORD);

    await expect(made.auth.login('owner', 'nope')).rejects.toThrow('Invalid credentials');
    await expect(made.auth.login('ghost', PASSWORD)).rejects.toThrow('Invalid credentials');
  });

  it('expires sessions after the TTL', async () => {
    let now = new Date('2026-01-01T00:00:00Z');
    const made = makeAuth(() => now, 1000);
    repos = made.repos;
    await made.auth.ensureOwner('owner', PASSWORD);
    const login = await made.auth.login('owner', PASSWORD);

    expect(await made.auth.resolveSession(login.sessionToken)).not.toBeNull();
    now = new Date(now.getTime() + 2000);
    expect(await made.auth.resolveSession(login.sessionToken)).toBeNull();
  });

  it('logout invalidates the session; CSRF rotation invalidates the old token', async () => {
    const made = makeAuth();
    repos = made.repos;
    await made.auth.ensureOwner('owner', PASSWORD);
    const login = await made.auth.login('owner', PASSWORD);
    const resolved = await made.auth.resolveSession(login.sessionToken);

    const rotated = await made.auth.rotateCsrf(resolved!.session.id);
    const refreshed = await made.auth.resolveSession(login.sessionToken);
    expect(made.auth.verifyCsrf(refreshed!.session, login.csrfToken)).toBe(false);
    expect(made.auth.verifyCsrf(refreshed!.session, rotated)).toBe(true);

    await made.auth.logout(resolved!.session.id);
    expect(await made.auth.resolveSession(login.sessionToken)).toBeNull();
  });
});
