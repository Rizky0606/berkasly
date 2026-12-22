import { verify } from '@node-rs/argon2';

import {
  AppError,
  ErrorCode,
  generateRecoveryCodes,
  generateTotpSecret,
  otpauthUrl,
  passwordChangeSchema,
  retentionSettingsSchema,
  removeRecoveryCode,
  totpCodeSchema,
  totpRecoveryCodeSchema,
  verifyRecoveryCode,
  verifyTotpCode
} from '@berkasly/core';

import { hashOwnerPassword } from './service.js';
import type { AuthRequestContext } from './service.js';

export interface SettingsDatabase {
  user: {
    findUnique(args: { where: { id: string } }): Promise<{
      id: string;
      email: string;
      passwordHash: string;
      retentionUploadHours: number | null;
      retentionOutputHours: number | null;
      totpSecret: string | null;
      totpEnabled: boolean;
      totpRecoveryHashes: unknown;
    } | null>;
    update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<unknown>;
    updateMany(args: { where: { id: string; totpEnabled: boolean; totpSecret?: string | null; totpRecoveryHashes?: { equals: string[] } }; data: Record<string, unknown> }): Promise<{ count: number }>;
  };
  session: {
    findMany(args: { where: { userId: string; expiresAt: { gt: Date } }; orderBy?: { createdAt: 'desc' } }): Promise<Array<{ id: string; userAgent: string | null; ip: string | null; expiresAt: Date; createdAt: Date }>>;
    deleteMany(args: { where: { userId: string; id?: string; NOT?: { id: string } } }): Promise<unknown>;
  };
  auditEvent: {
    create(args: { data: { userId?: string; type: string; ip: string | null; meta?: Record<string, string | number | boolean | null> } }): Promise<unknown>;
  };
}

export interface SettingsUser {
  email: string;
  retentionUploadHours: number | null;
  retentionOutputHours: number | null;
  totpEnabled: boolean;
}

export async function getSettings(database: Pick<SettingsDatabase, 'user'>, userId: string): Promise<SettingsUser> {
  const user = await database.user.findUnique({ where: { id: userId } });
  if (user === null) throw new AppError(ErrorCode.NOT_FOUND, 'Pengguna tidak ditemukan.');
  return {
    email: user.email,
    retentionUploadHours: user.retentionUploadHours,
    retentionOutputHours: user.retentionOutputHours,
    totpEnabled: user.totpEnabled
  };
}

export async function updateRetention(
  database: Pick<SettingsDatabase, 'user' | 'auditEvent'>,
  userId: string,
  input: unknown,
  context: AuthRequestContext
): Promise<SettingsUser> {
  const parsed = retentionSettingsSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, 'Nilai retensi tidak valid (1–168 jam).', { cause: parsed.error });
  }
  await database.user.update({
    where: { id: userId },
    data: { retentionUploadHours: parsed.data.retentionUploadHours, retentionOutputHours: parsed.data.retentionOutputHours }
  });
  await database.auditEvent.create({ data: { userId, type: 'settings_retention_changed', ip: context.ip, meta: { ...parsed.data } } });
  return getSettings(database, userId);
}

export async function listSessions(
  database: Pick<SettingsDatabase, 'session'>,
  userId: string,
  currentSessionId: string,
  now = new Date()
) {
  const sessions = await database.session.findMany({
    where: { userId, expiresAt: { gt: now } },
    orderBy: { createdAt: 'desc' }
  });
  return sessions.map((session) => ({
    id: session.id,
    userAgent: session.userAgent,
    ip: session.ip,
    createdAt: session.createdAt.toISOString(),
    expiresAt: session.expiresAt.toISOString(),
    current: session.id === currentSessionId
  }));
}

export async function revokeAllSessions(
  database: Pick<SettingsDatabase, 'session' | 'auditEvent'>,
  userId: string,
  currentSessionId: string,
  context: AuthRequestContext
): Promise<void> {
  await database.session.deleteMany({ where: { userId, NOT: { id: currentSessionId } } });
  await database.auditEvent.create({ data: { userId, type: 'sessions_revoked', ip: context.ip } });
}

export async function changePassword(
  database: Pick<SettingsDatabase, 'user' | 'session' | 'auditEvent'>,
  userId: string,
  currentSessionId: string,
  input: unknown,
  context: AuthRequestContext
): Promise<void> {
  const parsed = passwordChangeSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, 'Password baru minimal 12 karakter.', { cause: parsed.error });
  }
  const user = await database.user.findUnique({ where: { id: userId } });
  if (user === null) throw new AppError(ErrorCode.NOT_FOUND, 'Pengguna tidak ditemukan.');
  if (!(await verify(user.passwordHash, parsed.data.currentPassword))) {
    throw new AppError(ErrorCode.UNAUTHORIZED, 'Password saat ini salah.');
  }
  await database.user.update({ where: { id: userId }, data: { passwordHash: await hashOwnerPassword(parsed.data.newPassword) } });
  // Other sessions are revoked: a stolen session must not survive a password change.
  await database.session.deleteMany({ where: { userId, NOT: { id: currentSessionId } } });
  await database.auditEvent.create({ data: { userId, type: 'password_changed', ip: context.ip } });
}

export interface TotpEnrollment {
  secret: string;
  otpauthUrl: string;
}

export async function startTotpEnrollment(
  database: Pick<SettingsDatabase, 'user' | 'auditEvent'>,
  userId: string,
  email: string,
  context: AuthRequestContext
): Promise<TotpEnrollment> {
  const user = await database.user.findUnique({ where: { id: userId } });
  throwIfNoSecret(user);
  if (user.totpEnabled) throw new AppError(ErrorCode.CONFLICT, '2FA aktif; verifikasi faktor saat ini sebelum mengganti pendaftaran.');
  const secret = generateTotpSecret();
  const result = await database.user.updateMany({
    where: { id: userId, totpEnabled: false },
    data: { totpSecret: secret }
  });
  if (result.count === 0) throw new AppError(ErrorCode.CONFLICT, '2FA aktif; verifikasi faktor saat ini sebelum mengganti pendaftaran.');
  await database.auditEvent.create({ data: { userId, type: 'totp_enrollment_started', ip: context.ip } });
  return { secret, otpauthUrl: otpauthUrl(secret, email) };
}

export interface TotpEnableResult {
  recoveryCodes: string[];
}

function codeOf(input: unknown): unknown {
  if (typeof input === 'object' && input !== null && 'code' in input) return input.code;
  return undefined;
}

export async function enableTotp(
  database: SettingsDatabase,
  userId: string,
  input: unknown,
  context: AuthRequestContext,
  recoverySecret: string
): Promise<TotpEnableResult> {
  const parsed = totpCodeSchema.safeParse(codeOf(input));
  if (!parsed.success) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, 'Kode TOTP harus 6 digit.', { cause: parsed.error });
  }
  const user = await database.user.findUnique({ where: { id: userId } });
  throwIfNoSecret(user);
  if (user.totpSecret === null) throw new AppError(ErrorCode.CONFLICT, 'Mulai pendaftaran 2FA terlebih dahulu.');
  if (user.totpEnabled) throw new AppError(ErrorCode.CONFLICT, '2FA sudah aktif.');
  if (!verifyTotpCode(user.totpSecret, parsed.data, Date.now())) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, 'Kode TOTP salah.');
  }
  const codes = generateRecoveryCodes(recoverySecret);
  const result = await database.user.updateMany({
    where: { id: userId, totpEnabled: false, totpSecret: user.totpSecret },
    data: { totpEnabled: true, totpRecoveryHashes: codes.map((entry) => entry.hash) }
  });
  if (result.count === 0) throw new AppError(ErrorCode.CONFLICT, 'Pendaftaran 2FA berubah. Mulai kembali.');
  await database.auditEvent.create({ data: { userId, type: 'totp_enabled', ip: context.ip } });
  return { recoveryCodes: codes.map((entry) => entry.code) };
}

export async function disableTotp(
  database: SettingsDatabase,
  userId: string,
  input: unknown,
  context: AuthRequestContext,
  recoverySecret: string
): Promise<void> {
  const code = codeOf(input);
  const parsed = totpCodeSchema.safeParse(code);
  const user = await database.user.findUnique({ where: { id: userId } });
  throwIfNoSecret(user);
  if (!user.totpEnabled || user.totpSecret === null) {
    throw new AppError(ErrorCode.CONFLICT, '2FA belum aktif.');
  }
  // Disabling needs a valid code (or recovery code) so a hijacked session cannot do it.
  const totpCodeValid = parsed.success && verifyTotpCode(user.totpSecret, parsed.data, Date.now());
  const recoveryHashes = Array.isArray(user.totpRecoveryHashes)
    && user.totpRecoveryHashes.every((entry): entry is string => typeof entry === 'string')
    ? user.totpRecoveryHashes
    : null;
  const recoveryCode = typeof code === 'string' ? code.trim().toUpperCase() : '';
  const recoveryCodeValid = recoveryHashes !== null && verifyRecoveryCode(recoveryCode, recoveryHashes, recoverySecret);
  if (!totpCodeValid && !recoveryCodeValid) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, 'Kode tidak valid.');
  }
  const result = await database.user.updateMany({
    where: {
      id: userId,
      totpEnabled: true,
      totpSecret: user.totpSecret,
      ...(totpCodeValid ? {} : { totpRecoveryHashes: { equals: recoveryHashes! } })
    },
    data: { totpSecret: null, totpEnabled: false, totpRecoveryHashes: null }
  });
  if (result.count === 0) throw new AppError(ErrorCode.CONFLICT, 'Faktor 2FA berubah. Coba lagi.');
  await database.auditEvent.create({ data: { userId, type: 'totp_disabled', ip: context.ip } });
}

export async function consumeRecoveryCode(
  database: Pick<SettingsDatabase, 'user'>,
  userId: string,
  code: string,
  recoverySecret: string
): Promise<boolean> {
  const user = await database.user.findUnique({ where: { id: userId } });
  throwIfNoSecret(user);
  if (!user.totpEnabled) return false;
  const recoveryHashes = Array.isArray(user.totpRecoveryHashes)
    && user.totpRecoveryHashes.every((entry): entry is string => typeof entry === 'string')
    ? user.totpRecoveryHashes
    : null;
  const codeParsed = totpRecoveryCodeSchema.safeParse(code.trim().toUpperCase());
  if (recoveryHashes === null || !codeParsed.success || !verifyRecoveryCode(codeParsed.data, recoveryHashes, recoverySecret)) return false;
  const remaining = removeRecoveryCode(codeParsed.data, recoveryHashes, recoverySecret);
  const result = await database.user.updateMany({
    where: { id: userId, totpEnabled: true, totpRecoveryHashes: { equals: recoveryHashes } },
    data: { totpRecoveryHashes: remaining }
  });
  return result.count === 1;
}

function throwIfNoSecret(user: { totpSecret: string | null; totpEnabled: boolean } | null): asserts user is { totpSecret: string | null; totpEnabled: boolean; totpRecoveryHashes: unknown } {
  if (user === null) throw new AppError(ErrorCode.NOT_FOUND, 'Pengguna tidak ditemukan.');
}
