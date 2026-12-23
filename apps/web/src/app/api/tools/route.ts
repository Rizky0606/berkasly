import { NextResponse, type NextRequest } from 'next/server';

import { listTools } from '@berkasly/core';
import { requireSession } from '../../../lib/auth/request.js';
import { getCatalogCapabilities } from '../../../lib/server.js';
import { errorResponse } from '../../../lib/http.js';

export const runtime = 'nodejs';

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    await requireSession(request);
    return NextResponse.json({ tools: listTools(await getCatalogCapabilities()) });
  } catch (error) {
    return errorResponse(error);
  }
}
