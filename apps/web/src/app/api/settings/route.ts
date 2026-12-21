import { NextResponse, type NextRequest } from 'next/server';

import { requireMutationProtection, requireSession, requestContext } from '../../../lib/auth/request.js';
import { errorResponse } from '../../../lib/http.js';
import { getServerRuntime } from '../../../lib/server.js';
import { getSettings, updateRetention } from '../../../lib/auth/settings-service.js';

export const runtime = 'nodejs';

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await requireSession(request);
    const { database } = getServerRuntime();
    return NextResponse.json(await getSettings(database, session.user.id));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await requireSession(request);
    requireMutationProtection(request, session.token);
    const { database } = getServerRuntime();
    const body: unknown = await request.json().catch(() => null);
    const settings = await updateRetention(database, session.user.id, body, requestContext(request));
    return NextResponse.json(settings);
  } catch (error) {
    return errorResponse(error);
  }
}
