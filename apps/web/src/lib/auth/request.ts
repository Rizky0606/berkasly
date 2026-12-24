import type { NextRequest } from 'next/server';

import { AppError, ErrorCode, csrfTokenForSession } from '@berkasly/core';

import { authenticateSession, assertMutationProtection } from './service.js';
import { getServerRuntime } from '../server.js';
import { SESSION_COOKIE } from './constants.js';

export { SESSION_COOKIE } from './constants.js';

export function requestContext(request: NextRequest): { ip: string | null; userAgent: string | null } {
  const forwarded = request.headers.get('x-forwarded-for');
  return {
    ip: forwarded?.split(',')[0]?.trim() || request.headers.get('x-real-ip'),
    userAgent: request.headers.get('user-agent')
  };
}

export async function requireSession(request: NextRequest) {
  const { database } = getServerRuntime();
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const session = await authenticateSession(database, token);
  if (session === null || token === undefined) {
    throw new AppError(ErrorCode.UNAUTHORIZED, 'Sesi tidak valid atau sudah berakhir.');
  }
  return { ...session, token };
}

export function requireMutationProtection(
  request: NextRequest,
  sessionToken: string
): void {
  const { config } = getServerRuntime();
  assertMutationProtection(
    request.headers.get('origin'),
    config.APP_DOMAIN,
    csrfTokenForSession(sessionToken, config.SESSION_SECRET),
    request.headers.get('x-csrf-token'),
    config.APP_ADDITIONAL_ORIGINS
  );
}

export function sessionCsrfToken(token: string): string {
  const { config } = getServerRuntime();
  return csrfTokenForSession(token, config.SESSION_SECRET);
}
