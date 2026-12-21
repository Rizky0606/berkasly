import { NextResponse } from 'next/server';
import { parseLoginInput } from '@berkasly/core';
import { errorResponse } from '../../../../lib/http.js';
import { getServerRuntime } from '../../../../lib/server.js';
import { login } from '../../../../lib/auth/service.js';
import { requestContext, SESSION_COOKIE } from '../../../../lib/auth/request.js';
export const runtime = 'nodejs';
export async function POST(request) {
    try {
        const body = await request.json().catch(() => null);
        const input = parseLoginInput(body);
        const { config, database } = getServerRuntime();
        const session = await login(database, input, requestContext(request), config);
        const response = NextResponse.json({ user: session.user, csrfToken: session.csrfToken }, { status: 200 });
        response.cookies.set({
            name: SESSION_COOKIE,
            value: session.token,
            httpOnly: true,
            secure: true,
            sameSite: 'lax',
            path: '/',
            expires: session.expiresAt
        });
        return response;
    }
    catch (error) {
        return errorResponse(error);
    }
}
