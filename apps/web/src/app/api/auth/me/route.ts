import { NextResponse, type NextRequest } from 'next/server';

import { errorResponse } from '../../../../lib/http.js';
import { requireSession, sessionCsrfToken } from '../../../../lib/auth/request.js';

export const runtime = 'nodejs';

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await requireSession(request);
    return NextResponse.json({
      user: session.user,
      csrfToken: sessionCsrfToken(session.token)
    });
  } catch (error) {
    return errorResponse(error);
  }
}
