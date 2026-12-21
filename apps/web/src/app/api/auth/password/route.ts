import { NextResponse, type NextRequest } from 'next/server';

import { requireMutationProtection, requireSession, requestContext } from '../../../../lib/auth/request.js';
import { errorResponse } from '../../../../lib/http.js';
import { getServerRuntime } from '../../../../lib/server.js';
import { changePassword } from '../../../../lib/auth/settings-service.js';

export const runtime = 'nodejs';

export async function PUT(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await requireSession(request);
    requireMutationProtection(request, session.token);
    const { database } = getServerRuntime();
    const body: unknown = await request.json().catch(() => null);
    await changePassword(database, session.user.id, session.sessionId, body, requestContext(request));
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
