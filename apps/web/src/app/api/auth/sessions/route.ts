import { NextResponse, type NextRequest } from 'next/server';

import { requireMutationProtection, requireSession, requestContext } from '../../../../lib/auth/request.js';
import { errorResponse } from '../../../../lib/http.js';
import { getServerRuntime } from '../../../../lib/server.js';
import { listSessions, revokeAllSessions } from '../../../../lib/auth/settings-service.js';

export const runtime = 'nodejs';

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await requireSession(request);
    const { database } = getServerRuntime();
    return NextResponse.json({ sessions: await listSessions(database, session.user.id, session.sessionId) });
  } catch (error) {
    return errorResponse(error);
  }
}

/** Log out every other session; the current session stays signed in. */
export async function DELETE(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await requireSession(request);
    requireMutationProtection(request, session.token);
    const { database } = getServerRuntime();
    await revokeAllSessions(database, session.user.id, session.sessionId, requestContext(request));
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
