import { NextResponse, type NextRequest } from 'next/server';

import { requireMutationProtection, requireSession } from '../../../../../lib/auth/request.js';
import { errorResponse } from '../../../../../lib/http.js';
import { getServerRuntime } from '../../../../../lib/server.js';
import { retryOwnerJob } from '../../../../../lib/jobs/service.js';

export const runtime = 'nodejs';

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  try {
    const session = await requireSession(request);
    requireMutationProtection(request, session.token);
    const { config, database } = getServerRuntime();
    const job = await retryOwnerJob(config, database, session.user.id, (await context.params).id);
    return NextResponse.json(job, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
