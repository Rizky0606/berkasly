import { hash, verify } from '@node-rs/argon2';
import {
  AppError,
  ErrorCode,
  createSessionToken,
  csrfTokenForSession,
  hashToken,
  removeRecoveryCode,
  tokensEqual,
  verifyRecoveryCode,
  verifyTotpCode
} from '@berkasly/core';

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LIMIT = 5;
const DUMMY_PASSWORD_HASH = '$argon2id$v=19$m=19456,t=2,p=1$66YhhmM0vwstQwOmdJLVZA$2IREWNCeL65ND08WGGx9Qo/Jb55m+8kPWWhGjWCo+Wg';

interface AttemptBucket {
  count: number;
  resetAt: number;
}

export interface AuthRequestContext {
  ip: string | null;
  userAgent: string | null;
}

export interface AuthUser {
  id: string;
  email: string;
}

export interface AuthSession {
  token: string;
  csrfToken: string;
  user: AuthUser;
  expiresAt: Date;
}

export interface AuthDatabase {
  user: {
    findUnique(args: { where: { email: string } }): Promise<{
      id: string;
      email: string;
      passwordHash: string;
      totpSecret: string | null;
      totpEnabled: boolean;
      totpRecoveryHashes: unknown;
    } | null>;
    updateMany(args: { where: { id: string; totpEnabled: boolean; totpRecoveryHashes: { equals: string[] } }; data: { totpRecoveryHashes: string[] } }): Promise<{ count: number }>;
  };
  session: {
    create(args: { data: { userId: string; tokenHash: string; userAgent: string | null; ip: string | null; expiresAt: Date } }): Promise<{ id: string }>;
    findUnique(args: { where: { tokenHash: string }; include: { user: { select: { id: true; email: true } } } }): Promise<{ id: string; expiresAt: Date; user: AuthUser } | null>;
    deleteMany(args: { where: { id: string; userId: string } }): Promise<unknown>;
  };
  auditEvent: {
    create(args: { data: { userId?: string; type: string; ip: string | null; meta?: Record<string, string> } }): Promise<unknown>;
  };
  $transaction<T>(operation: (transaction: Pick<AuthDatabase, 'user' | 'session' | 'auditEvent'>) => Promise<T>): Promise<T>;
}

const ipAttempts = new Map<string, AttemptBucket>();
const accountAttempts = new Map<string, AttemptBucket>();

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function consumeAttempt(store: Map<string, AttemptBucket>, key: string, now: number): boolean {
  const current = store.get(key);
  if (current === undefined || current.resetAt <= now) {
    store.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return true;
  }
  if (current.count >= LOGIN_LIMIT) {
    return false;
  }
  current.count += 1;
  return true;
}

function clearAttempts(store: Map<string, AttemptBucket>, key: string): void {
  store.delete(key);
}

function publicUser(user: { id: string; email: string }): AuthUser {
  return { id: user.id, email: user.email };
}

export function resetLoginRateLimitForTests(): void {
  ipAttempts.clear();
  accountAttempts.clear();
}

function parseRequestOrigin(origin: string): URL | null {
  if (origin !== origin.trim()) {
    return null;
  }
  try {
    const parsed = new URL(origin);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.pathname !== '/' ||
      origin !== parsed.origin ||
      origin.includes('?') ||
      origin.includes('#')
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function isOriginAllowed(
  origin: string | null,
  appDomain: string,
  additionalOrigins: readonly string[] = []
): boolean {
  if (origin === null) {
    return false;
  }
  const parsed = parseRequestOrigin(origin);
  if (parsed === null) {
    return false;
  }
  const configured = appDomain.includes('://') ? parseRequestOrigin(appDomain) : null;
  if (configured !== null) {
    return parsed.origin === configured.origin || additionalOrigins.includes(parsed.origin);
  }
  return parsed.host === appDomain || parsed.hostname === appDomain || additionalOrigins.includes(parsed.origin);
}

export function assertMutationProtection(
  origin: string | null,
  appDomain: string,
  expectedCsrfToken: string,
  receivedCsrfToken: string | null | undefined,
  additionalOrigins: readonly string[] = []
): void {
  if (receivedCsrfToken !== null && receivedCsrfToken !== undefined) {
    if (tokensEqual(receivedCsrfToken, expectedCsrfToken)) {
      return;
    }
    throw new AppError(ErrorCode.FORBIDDEN, 'Permintaan tidak valid.');
  }
  if (!isOriginAllowed(origin, appDomain, additionalOrigins)) {
    throw new AppError(ErrorCode.FORBIDDEN, 'Permintaan tidak valid.');
  }
}

export async function login(
  database: AuthDatabase,
  input: { email: string; password: string; totpCode?: string },
  context: AuthRequestContext,
  config: { SESSION_SECRET: string; SESSION_TTL_DAYS: number; APP_DOMAIN: string },
  now = new Date()
): Promise<AuthSession> {
  const email = normalizeEmail(input.email);
  const accountKey = email || '<empty>';
  const nowMs = now.getTime();
  const ipKey = context.ip ?? '<unknown>';
  const ipAllowed = consumeAttempt(ipAttempts, ipKey, nowMs);
  const accountAllowed = consumeAttempt(accountAttempts, accountKey, nowMs);
  const user = await database.user.findUnique({ where: { email } });
  const passwordValid = user === null
    ? await verify(DUMMY_PASSWORD_HASH, input.password)
    : await verify(user.passwordHash, input.password);

  if (!ipAllowed || !accountAllowed || user === null || !passwordValid) {
    await database.auditEvent.create({
      data: {
        userId: user?.id,
        type: 'login_failed',
        ip: context.ip,
        meta: { reason: 'invalid_credentials_or_rate_limited' }
      }
    });
    if (!ipAllowed || !accountAllowed) {
      throw new AppError(ErrorCode.RATE_LIMITED, 'Terlalu banyak percobaan login. Coba lagi nanti.');
    }
    throw new AppError(ErrorCode.UNAUTHORIZED, 'Email atau password salah.');
  }

  // Second factor: password alone must not mint a session when 2FA is on.
  let recoveryCode: { code: string; hashes: string[] } | null = null;
  if (user.totpEnabled) {
    const code = typeof input.totpCode === 'string' ? input.totpCode.trim() : '';
    const codeOk = user.totpSecret !== null && /^\d{6}$/u.test(code) && verifyTotpCode(user.totpSecret, code, nowMs);
    if (!codeOk) {
      const recovery = typeof input.totpCode === 'string' ? input.totpCode.trim().toUpperCase() : '';
      const recoveryHashes = Array.isArray(user.totpRecoveryHashes)
        && user.totpRecoveryHashes.every((entry): entry is string => typeof entry === 'string')
        ? user.totpRecoveryHashes
        : null;
      if (!/^[A-F0-9]{8}-[A-F0-9]{8}$/u.test(recovery)
        || recoveryHashes === null
        || !verifyRecoveryCode(recovery, recoveryHashes, config.SESSION_SECRET)) {
        await database.auditEvent.create({ data: { userId: user.id, type: 'login_failed', ip: context.ip, meta: { reason: 'totp_required' } } });
        throw new AppError(ErrorCode.UNAUTHORIZED, 'Kode 2FA diperlukan atau salah.');
      }
      recoveryCode = { code: recovery, hashes: recoveryHashes };
    }
  }

  const token = createSessionToken();
  const expiresAt = new Date(nowMs + config.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
  const sessionData = {
    userId: user.id,
    tokenHash: hashToken(token),
    userAgent: context.userAgent,
    ip: context.ip,
    expiresAt
  };
  let session: { id: string };
  if (recoveryCode === null) {
    session = await database.session.create({ data: sessionData });
  } else {
    const recovery = recoveryCode;
    const consumedSession = await database.$transaction(async (transaction) => {
      const consumed = await transaction.user.updateMany({
        where: { id: user.id, totpEnabled: true, totpRecoveryHashes: { equals: recovery.hashes } },
        data: { totpRecoveryHashes: removeRecoveryCode(recovery.code, recovery.hashes, config.SESSION_SECRET) }
      });
      if (consumed.count === 0) return null;
      const createdSession = await transaction.session.create({ data: sessionData });
      await transaction.auditEvent.create({
        data: {
          userId: user.id,
          type: 'login_success',
          ip: context.ip,
          meta: { sessionId: createdSession.id }
        }
      });
      return createdSession;
    });
    if (consumedSession === null) {
      await database.auditEvent.create({ data: { userId: user.id, type: 'login_failed', ip: context.ip, meta: { reason: 'totp_required' } } });
      throw new AppError(ErrorCode.UNAUTHORIZED, 'Kode cadangan sudah digunakan. Coba lagi dengan faktor kedua.');
    }
    session = consumedSession;
  }
  if (recoveryCode === null) {
    await database.auditEvent.create({
      data: {
        userId: user.id,
        type: 'login_success',
        ip: context.ip,
        meta: { sessionId: session.id }
      }
    });
  }
  clearAttempts(ipAttempts, ipKey);
  clearAttempts(accountAttempts, accountKey);

  return {
    token,
    csrfToken: csrfTokenForSession(token, config.SESSION_SECRET),
    user: publicUser(user),
    expiresAt
  };
}

export async function authenticateSession(
  database: Pick<AuthDatabase, 'session'>,
  token: string | undefined,
  now = new Date()
): Promise<{ user: AuthUser; sessionId: string; expiresAt: Date } | null> {
  if (token === undefined || token.length === 0) {
    return null;
  }
  const session = await database.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: { select: { id: true, email: true } } }
  });
  if (session === null || session.expiresAt <= now) {
    return null;
  }
  return {
    user: session.user,
    sessionId: session.id,
    expiresAt: session.expiresAt
  };
}

export async function logout(
  database: Pick<AuthDatabase, 'session' | 'auditEvent'>,
  sessionId: string,
  userId: string,
  context: AuthRequestContext
): Promise<void> {
  await database.session.deleteMany({ where: { id: sessionId, userId } });
  await database.auditEvent.create({
    data: { userId, type: 'logout', ip: context.ip }
  });
}

export async function hashOwnerPassword(password: string): Promise<string> {
  return hash(password, {
    algorithm: 2,
    memoryCost: 65_536,
    timeCost: 3,
    parallelism: 4
  });
}
