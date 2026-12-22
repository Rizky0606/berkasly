import { beforeEach, describe, expect, it, vi } from 'vitest';

import { generateRecoveryCodes, generateTotpSecret, hashRecoveryCode, totpCodeFor } from '@berkasly/core';

import {
  changePassword,
  consumeRecoveryCode,
  disableTotp,
  enableTotp,
  getSettings,
  listSessions,
  revokeAllSessions,
  startTotpEnrollment,
  updateRetention
} from './settings-service.js';
import { hashOwnerPassword } from './service.js';

const context = { ip: '127.0.0.1', userAgent: 'vitest' };

function databaseFor(user: Record<string, unknown> | null) {
  let stored = user;
  const userApi = {
    findUnique: vi.fn().mockImplementation(async () => stored),
    update: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      stored = { ...stored, ...data };
      return stored;
    }),
    updateMany: vi.fn().mockImplementation(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      if (stored === null || Object.entries(where).some(([key, value]) => {
        if (key === 'totpRecoveryHashes' && typeof value === 'object' && value !== null && 'equals' in value) {
          return JSON.stringify(stored?.[key]) !== JSON.stringify((value as { equals: unknown }).equals);
        }
        return stored?.[key] !== value;
      })) return { count: 0 };
      stored = { ...stored, ...data };
      return { count: 1 };
    })
  };
  return {
    user: userApi,
    session: {
      findMany: vi.fn().mockImplementation(async ({ where }: { where: { expiresAt: { gt: Date } } }) => [
        { id: 's-current', userAgent: 'agent', ip: '10.0.0.1', expiresAt: new Date('2027-01-01T00:00:00Z'), createdAt: new Date('2026-12-20T00:00:00Z') },
        { id: 's-old', userAgent: 'old', ip: '10.0.0.2', expiresAt: new Date('2027-01-01T00:00:00Z'), createdAt: new Date('2026-12-19T00:00:00Z') },
        { id: 's-expired', userAgent: 'expired', ip: null, expiresAt: new Date('2026-01-01T00:00:00Z'), createdAt: new Date('2025-12-20T00:00:00Z') }
      ].filter((session) => session.expiresAt > where.expiresAt.gt)),
      deleteMany: vi.fn()
    },
    auditEvent: { create: vi.fn() }
  };
}

const ownerUser = { id: 'owner-id', email: 'owner@example.com', passwordHash: '', retentionUploadHours: null, retentionOutputHours: null, totpSecret: null, totpEnabled: false, totpRecoveryHashes: null };

describe('settings service', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns owner settings without secrets', async () => {
    const database = databaseFor({ ...ownerUser, totpSecret: 'hidden' });
    const settings = await getSettings(database, 'owner-id');
    expect(settings).toEqual({ email: 'owner@example.com', retentionUploadHours: null, retentionOutputHours: null, totpEnabled: false });
    expect(JSON.stringify(settings)).not.toContain('hidden');
  });

  it('accepts retention within 1-168 and rejects outside', async () => {
    const database = databaseFor(ownerUser);
    const saved = await updateRetention(database, 'owner-id', { retentionUploadHours: 48, retentionOutputHours: null }, context);
    expect(saved.retentionUploadHours).toBe(48);
    expect(database.user.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'owner-id' } }));
    expect(database.auditEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: 'settings_retention_changed' }) }));
    await expect(updateRetention(database, 'owner-id', { retentionUploadHours: 500, retentionOutputHours: null }, context))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(database.user.update).toHaveBeenCalledTimes(1);
  });

  it('lists sessions and revokes all except the current one', async () => {
    const database = databaseFor(ownerUser);
    const now = new Date('2026-12-21T00:00:00Z');
    const sessions = await listSessions(database, 'owner-id', 's-old', now);
    expect(sessions).toHaveLength(2);
    expect(sessions.find((session) => session.id === 's-old')?.current).toBe(true);
    expect(sessions.find((session) => session.id === 's-current')?.current).toBe(false);
    expect(sessions.map((session) => session.id)).not.toContain('s-expired');
    expect(database.session.findMany).toHaveBeenCalledWith({ where: { userId: 'owner-id', expiresAt: { gt: now } }, orderBy: { createdAt: 'desc' } });
    await revokeAllSessions(database, 'owner-id', 's-current', context);
    expect(database.session.deleteMany).toHaveBeenCalledWith({ where: { userId: 'owner-id', NOT: { id: 's-current' } } });
    expect(database.auditEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: 'sessions_revoked' }) }));
  });

  it('changes password only with the correct current password and revokes other sessions', async () => {
    const database = databaseFor({ ...ownerUser, passwordHash: await hashOwnerPassword('correct horse battery staple') });
    await changePassword(database, 'owner-id', 's-current', { currentPassword: 'correct horse battery staple', newPassword: 'a much longer new password' }, context);
    expect(database.user.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ passwordHash: expect.stringMatching(/^\$argon2id\$/) }) }));
    expect(database.session.deleteMany).toHaveBeenCalledWith({ where: { userId: 'owner-id', NOT: { id: 's-current' } } });
    await expect(changePassword(database, 'owner-id', 's-current', { currentPassword: 'wrong password entirely', newPassword: 'a much longer new password' }, context))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('enrolls, enables with a valid code, and disables 2FA', async () => {
    const database = databaseFor(ownerUser);
    const enrollment = await startTotpEnrollment(database, 'owner-id', 'owner@example.com', context);
    expect(enrollment.otpauthUrl).toContain('otpauth://totp/');

    database.user.findUnique.mockResolvedValue({ ...ownerUser, totpSecret: enrollment.secret, totpEnabled: false, totpRecoveryHashes: null });
    const recoverySecret = 'test deployment secret';
    const result = await enableTotp(database as never, 'owner-id', { code: totpCodeFor(enrollment.secret, Date.now()) }, context, recoverySecret);
    expect(result.recoveryCodes).toHaveLength(8);
    expect(database.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'owner-id', totpEnabled: false, totpSecret: enrollment.secret },
      data: expect.objectContaining({ totpEnabled: true })
    }));

    await expect(enableTotp(database as never, 'owner-id', { code: '000000' }, context, recoverySecret)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    database.user.findUnique.mockResolvedValue({ ...ownerUser, totpSecret: enrollment.secret, totpEnabled: true, totpRecoveryHashes: [] });
    await expect(startTotpEnrollment(database, 'owner-id', 'owner@example.com', context)).rejects.toMatchObject({ code: 'CONFLICT' });
    database.user.findUnique.mockResolvedValue({
      ...ownerUser,
      totpSecret: enrollment.secret,
      totpEnabled: true,
      totpRecoveryHashes: result.recoveryCodes.map((code) => hashRecoveryCode(code, recoverySecret))
    });

    await disableTotp(database as never, 'owner-id', { code: result.recoveryCodes[0] }, context, recoverySecret);
    expect(database.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'owner-id', totpEnabled: true, totpSecret: enrollment.secret,
        totpRecoveryHashes: { equals: expect.any(Array) }
      }),
      data: { totpEnabled: false, totpSecret: null, totpRecoveryHashes: null }
    }));
  });

  it('does not disable TOTP if a concurrent request changed the recovery hashes', async () => {
    const database = databaseFor(ownerUser);
    const enrollment = await startTotpEnrollment(database, 'owner-id', 'owner@example.com', context);
    const codes = generateRecoveryCodes('test recovery secret');
    database.user.findUnique.mockResolvedValue({
      ...ownerUser, totpSecret: enrollment.secret, totpEnabled: true,
      totpRecoveryHashes: codes.map((entry) => entry.hash)
    });
    database.user.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(disableTotp(database as never, 'owner-id', { code: codes[0]!.code }, context, 'test recovery secret'))
      .rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('rejects enrollment activation if another request changed the pending secret', async () => {
    const database = databaseFor(ownerUser);
    const enrollment = await startTotpEnrollment(database, 'owner-id', 'owner@example.com', context);
    database.user.findUnique.mockResolvedValue({ ...ownerUser, totpSecret: enrollment.secret, totpEnabled: false });
    database.user.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(enableTotp(database as never, 'owner-id', { code: totpCodeFor(enrollment.secret, Date.now()) }, context, 'test deployment secret'))
      .rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('consumes recovery code only if its hash snapshot still matches', async () => {
    const recoverySecret = 'test recovery secret';
    const codes = generateRecoveryCodes(recoverySecret);
    const database = databaseFor({
      ...ownerUser, totpEnabled: true, totpSecret: 'totp-secret',
      totpRecoveryHashes: codes.map((entry) => entry.hash)
    });

    expect(await consumeRecoveryCode(database as never, 'owner-id', codes[0]!.code, recoverySecret)).toBe(true);
    expect(database.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'owner-id', totpEnabled: true, totpRecoveryHashes: { equals: codes.map((entry) => entry.hash) } },
      data: { totpRecoveryHashes: codes.slice(1).map((entry) => entry.hash) }
    }));

    database.user.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await consumeRecoveryCode(database as never, 'owner-id', codes[1]!.code, recoverySecret)).toBe(false);
  });

  it('rejects disable when 2FA is off', async () => {
    const database = databaseFor(ownerUser);
    await expect(disableTotp(database as never, 'owner-id', { code: '123456' }, context, 'test recovery secret')).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
