import { NextResponse, type NextRequest } from 'next/server';

import { SESSION_COOKIE } from './lib/auth/constants';

const UNAUTHORIZED_PAYLOAD = {
  error: {
    code: 'UNAUTHORIZED',
    message: 'Sesi tidak valid atau sudah berakhir.'
  }
} as const;

export function middleware(request: NextRequest): NextResponse {
  const pathname = request.nextUrl.pathname;
  const isApi = pathname.startsWith('/api/');
  const isPublicApi = pathname === '/api/health' || pathname === '/api/auth/login';
  const hasSessionCookie = request.cookies.get(SESSION_COOKIE)?.value !== undefined;

  if (isApi) {
    if (isPublicApi || hasSessionCookie) {
      return NextResponse.next();
    }
    return NextResponse.json(UNAUTHORIZED_PAYLOAD, { status: 401 });
  }

  if (!hasSessionCookie) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon\\.svg|icon\\.png|apple-icon\\.png|manifest\\.webmanifest|login).*)']
};
