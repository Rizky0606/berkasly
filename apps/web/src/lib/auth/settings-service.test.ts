import { beforeEach, describe, expect, it, vi } from 'vitest';

import { generateRecoveryCodes, generateTotpSecret, totpCodeFor } from '@berkasly/core';

import {
  changePassword,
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
    })
  };
  return {
    user: userApi,
    session: {
      findMany: vi.fn().mockResolvedValue([
        { id: 's-current', userAgent: 'agent', ip: '10.0.0.1', expiresAt: new Date('2027-01-01T00:00:00Z'), createdAt: new Date('2026-12-20T00:00:00Z') },
        { id: 's-old', userAgent: 'old', ip: '10.0.0.2', expiresAt: new Date('2027-01-01T00:00:00Z'), createdAt: new Date('2026-12-19T00:00:00Z') }
      ]),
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
    const sessions = await listSessions(database, 'owner-id');
    expect(sessions).toHaveLength(2);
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
    const result = await enableTotp(database as never, 'owner-id', { code: totpCodeFor(enrollment.secret, Date.now()) }, context);
    expect(result.recoveryCodes).toHaveLength(8);
    expect(database.user.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ totpEnabled: true }) }));

    await expect(enableTotp(database as never, 'owner-id', { code: '000000' }, context)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    const codes = generateRecoveryCodes();
    database.user.findUnique.mockResolvedValue({ ...ownerUser, totpSecret: enrollment.secret, totpEnabled: true, totpRecoveryHashes: codes.map((entry) => entry.hash) });
    await disableTotp(database as never, 'owner-id', { code: codes[0]!.code }, context);
    expect(database.user.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ totpEnabled: false, totpSecret: null }) }));
  });

  it('rejects disable when 2FA is off', async () => {
    const database = databaseFor(ownerUser);
    await expect(disableTotp(database as never, 'owner-id', { code: '123456' }, context)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
