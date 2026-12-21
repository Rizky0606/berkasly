import { AppError, ErrorCode, csrfTokenForSession } from '@berkasly/core';
import { authenticateSession, assertMutationProtection } from './service.js';
import { getServerRuntime } from '../server.js';
import { SESSION_COOKIE } from './constants.js';
export { SESSION_COOKIE } from './constants.js';
export function requestContext(request) {
    const forwarded = request.headers.get('x-forwarded-for');
    return {
        ip: forwarded?.split(',')[0]?.trim() || request.headers.get('x-real-ip'),
        userAgent: request.headers.get('user-agent')
    };
}
export async function requireSession(request) {
    const { database } = getServerRuntime();
    const token = request.cookies.get(SESSION_COOKIE)?.value;
    const session = await authenticateSession(database, token);
    if (session === null || token === undefined) {
        throw new AppError(ErrorCode.UNAUTHORIZED, 'Sesi tidak valid atau sudah berakhir.');
    }
    return { ...session, token };
}
export function requireMutationProtection(request, sessionToken) {
    const { config } = getServerRuntime();
    assertMutationProtection(request.headers.get('origin'), config.APP_DOMAIN, csrfTokenForSession(sessionToken, config.SESSION_SECRET), request.headers.get('x-csrf-token'));
}
export function sessionCsrfToken(token) {
    const { config } = getServerRuntime();
    return csrfTokenForSession(token, config.SESSION_SECRET);
}
