import { hash, verify } from '@node-rs/argon2';
import { AppError, ErrorCode, createSessionToken, csrfTokenForSession, hashToken, tokensEqual } from '@berkasly/core';
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LIMIT = 5;
const DUMMY_PASSWORD_HASH = '$argon2id$v=19$m=19456,t=2,p=1$66YhhmM0vwstQwOmdJLVZA$2IREWNCeL65ND08WGGx9Qo/Jb55m+8kPWWhGjWCo+Wg';
const ipAttempts = new Map();
const accountAttempts = new Map();
function normalizeEmail(email) {
    return email.trim().toLowerCase();
}
function consumeAttempt(store, key, now) {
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
function clearAttempts(store, key) {
    store.delete(key);
}
function publicUser(user) {
    return { id: user.id, email: user.email };
}
export function resetLoginRateLimitForTests() {
    ipAttempts.clear();
    accountAttempts.clear();
}
export function isOriginAllowed(origin, appDomain) {
    if (origin === null) {
        return false;
    }
    try {
        const parsed = new URL(origin);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return false;
        }
        const configured = appDomain.includes('://') ? new URL(appDomain) : null;
        return configured === null
            ? parsed.host === appDomain || parsed.hostname === appDomain
            : parsed.origin === configured.origin;
    }
    catch {
        return false;
    }
}
export function assertMutationProtection(origin, appDomain, expectedCsrfToken, receivedCsrfToken) {
    if (receivedCsrfToken !== null && receivedCsrfToken !== undefined) {
        if (tokensEqual(receivedCsrfToken, expectedCsrfToken)) {
            return;
        }
        throw new AppError(ErrorCode.FORBIDDEN, 'Permintaan tidak valid.');
    }
    if (!isOriginAllowed(origin, appDomain)) {
        throw new AppError(ErrorCode.FORBIDDEN, 'Permintaan tidak valid.');
    }
}
export async function login(database, input, context, config, now = new Date()) {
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
    clearAttempts(ipAttempts, ipKey);
    clearAttempts(accountAttempts, accountKey);
    const token = createSessionToken();
    const expiresAt = new Date(nowMs + config.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
    const session = await database.session.create({
        data: {
            userId: user.id,
            tokenHash: hashToken(token),
            userAgent: context.userAgent,
            ip: context.ip,
            expiresAt
        }
    });
    await database.auditEvent.create({
        data: {
            userId: user.id,
            type: 'login_success',
            ip: context.ip,
            meta: { sessionId: session.id }
        }
    });
    return {
        token,
        csrfToken: csrfTokenForSession(token, config.SESSION_SECRET),
        user: publicUser(user),
        expiresAt
    };
}
export async function authenticateSession(database, token, now = new Date()) {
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
export async function logout(database, sessionId, userId, context) {
    await database.session.deleteMany({ where: { id: sessionId, userId } });
    await database.auditEvent.create({
        data: { userId, type: 'logout', ip: context.ip }
    });
}
export async function hashOwnerPassword(password) {
    return hash(password, {
        algorithm: 2,
        memoryCost: 65_536,
        timeCost: 3,
        parallelism: 4
    });
}
