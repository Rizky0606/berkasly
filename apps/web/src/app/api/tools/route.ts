import { NextResponse, type NextRequest } from 'next/server';

import { listTools } from '@berkasly/core';
import { requireSession } from '../../../lib/auth/request.js';
import { getServerRuntime } from '../../../lib/server.js';
import { errorResponse } from '../../../lib/http.js';

export const runtime = 'nodejs';

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    await requireSession(request);
    return NextResponse.json({ tools: listTools({ heifEnabled: getServerRuntime().config.HEIF_ENABLED }) });
  } catch (error) {
    return errorResponse(error);
  }
}
