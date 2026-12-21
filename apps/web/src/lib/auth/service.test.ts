import { beforeEach, describe, expect, it, vi } from 'vitest';

import { generateTotpSecret, hashToken, csrfTokenForSession, totpCodeFor } from '@berkasly/core';

import {
  authenticateSession,
  assertMutationProtection,
  hashOwnerPassword,
  login,
  logout,
  resetLoginRateLimitForTests
} from './service.js';

const config = {
  SESSION_SECRET: '12345678901234567890123456789012',
  SESSION_TTL_DAYS: 7,
  APP_DOMAIN: 'localhost'
};

function databaseFor(user: { id: string; email: string; passwordHash: string } | null, totp: { totpSecret: string | null; totpEnabled: boolean; totpRecoveryHashes: unknown } = { totpSecret: null, totpEnabled: false, totpRecoveryHashes: null }) {
  return {
    user: {
      findUnique: vi.fn().mockResolvedValue(user === null ? null : { ...user, ...totp }),
      update: vi.fn()
    },
    session: {
      create: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'session-id', ...data })),
      findUnique: vi.fn(),
      deleteMany: vi.fn()
    },
    auditEvent: { create: vi.fn() }
  };
}

describe('auth service', () => {
  beforeEach(() => resetLoginRateLimitForTests());

  it('hashes owner passwords as Argon2id and stores only a session hash', async () => {
    const passwordHash = await hashOwnerPassword('correct horse battery staple');
    expect(passwordHash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
    const database = databaseFor({ id: 'owner-id', email: 'owner@example.com', passwordHash });

    const session = await login(database, { email: 'OWNER@example.com', password: 'correct horse battery staple' }, { ip: '127.0.0.1', userAgent: 'test' }, config);

    expect(session.token).not.toBe(database.session.create.mock.calls[0]?.[0].data.tokenHash);
    expect(database.session.create.mock.calls[0]?.[0].data.tokenHash).toBe(hashToken(session.token));
    expect(session.csrfToken).toBe(csrfTokenForSession(session.token, config.SESSION_SECRET));
    expect(database.auditEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: 'login_success' }) }));
  });

  it('returns the same unauthorized error for an unknown account and wrong password', async () => {
    const unknown = databaseFor(null);
    const known = databaseFor({ id: 'owner-id', email: 'owner@example.com', passwordHash: await hashOwnerPassword('right') });
    const context = { ip: '127.0.0.2', userAgent: null };

    await expect(login(unknown, { email: 'missing@example.com', password: 'wrong' }, context, config)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(login(known, { email: 'owner@example.com', password: 'wrong' }, { ip: '127.0.0.3', userAgent: null }, config)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('limits failed attempts independently by account and IP', async () => {
    const database = databaseFor(null);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(login(database, { email: 'owner@example.com', password: 'wrong' }, { ip: `127.0.0.${attempt + 1}`, userAgent: null }, config)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    }
    await expect(login(database, { email: 'owner@example.com', password: 'wrong' }, { ip: '127.0.0.9', userAgent: null }, config)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(database.auditEvent.create).toHaveBeenCalledTimes(6);
  });

  it('rejects password-only login when 2FA is enabled and accepts a valid code', async () => {
    const secret = generateTotpSecret();
    const database = databaseFor(
      { id: 'owner-id', email: 'owner@example.com', passwordHash: await hashOwnerPassword('right') },
      { totpSecret: secret, totpEnabled: true, totpRecoveryHashes: [] }
    );
    const context = { ip: '127.0.0.4', userAgent: null };

    await expect(login(database, { email: 'owner@example.com', password: 'right' }, context, config))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(database.auditEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: 'login_failed', meta: { reason: 'totp_required' } }) }));

    const session = await login(database, { email: 'owner@example.com', password: 'right', totpCode: totpCodeFor(secret, Date.now()) }, context, config);
    expect(session.user.id).toBe('owner-id');
  });

  it('accepts a recovery code once and burns it', async () => {
    const { generateRecoveryCodes } = await import('@berkasly/core');
    const codes = generateRecoveryCodes();
    const secret = generateTotpSecret();
    const database = databaseFor(
      { id: 'owner-id', email: 'owner@example.com', passwordHash: await hashOwnerPassword('right') },
      { totpSecret: secret, totpEnabled: true, totpRecoveryHashes: codes.map((entry) => entry.hash) }
    );

    const session = await login(database, { email: 'owner@example.com', password: 'right', totpCode: codes[0]!.code }, { ip: '127.0.0.5', userAgent: null }, config);
    expect(session.user.id).toBe('owner-id');
    const updateCall = database.user.update.mock.calls[0]?.[0] as { data: { totpRecoveryHashes: string[] } } | undefined;
    expect(updateCall?.data.totpRecoveryHashes).toHaveLength(codes.length - 1);
  });

  it('records logout and deletes only the matching owner session', async () => {
    const database = databaseFor(null);
    await logout(database, 'session-id', 'owner-id', { ip: '127.0.0.1', userAgent: null });
    expect(database.session.deleteMany).toHaveBeenCalledWith({ where: { id: 'session-id', userId: 'owner-id' } });
    expect(database.auditEvent.create).toHaveBeenCalledWith({ data: { userId: 'owner-id', type: 'logout', ip: '127.0.0.1' } });
  });

  it('rejects expired sessions and accepts a live session', async () => {
    const database = databaseFor(null);
    database.session.findUnique.mockResolvedValue({ id: 'session-id', expiresAt: new Date('2026-12-20T00:00:00Z'), user: { id: 'owner-id', email: 'owner@example.com' } });
    const token = 'session-token';
    await expect(authenticateSession(database, token, new Date('2026-12-21T00:00:00Z'))).resolves.toBeNull();
    await expect(authenticateSession(database, token, new Date('2026-12-19T00:00:00Z'))).resolves.toMatchObject({ sessionId: 'session-id' });
    expect(database.session.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { tokenHash: hashToken(token) } }));
  });

  it('accepts CSRF token or matching origin and rejects invalid protection', () => {
    const token = 'csrf-token';
    expect(() => assertMutationProtection(null, 'localhost', token, token)).not.toThrow();
    expect(() => assertMutationProtection('http://localhost', 'localhost', token, null)).not.toThrow();
    expect(() => assertMutationProtection('https://attacker.example', 'localhost', token, null)).toThrow();
  });
});
