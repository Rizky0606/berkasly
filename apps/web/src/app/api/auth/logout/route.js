import { NextResponse } from 'next/server';
import { errorResponse } from '../../../../lib/http.js';
import { logout } from '../../../../lib/auth/service.js';
import { requireMutationProtection, requireSession, requestContext, SESSION_COOKIE } from '../../../../lib/auth/request.js';
import { getServerRuntime } from '../../../../lib/server.js';
export const runtime = 'nodejs';
export async function POST(request) {
    try {
        const session = await requireSession(request);
        requireMutationProtection(request, session.token);
        const { database } = getServerRuntime();
        await logout(database, session.sessionId, session.user.id, requestContext(request));
        const response = new NextResponse(null, { status: 204 });
        response.cookies.set({
            name: SESSION_COOKIE,
            value: '',
            httpOnly: true,
            secure: true,
            sameSite: 'lax',
            path: '/',
            maxAge: 0
        });
        return response;
    }
    catch (error) {
        return errorResponse(error);
    }
}
