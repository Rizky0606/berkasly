import { NextResponse, type NextRequest } from 'next/server';

import { AppError, ErrorCode } from '@berkasly/core';
import { requireMutationProtection, requireSession } from '../../../lib/auth/request.js';
import { errorResponse } from '../../../lib/http.js';
import { getServerRuntime } from '../../../lib/server.js';
import { createOwnerJob, listOwnerJobs } from '../../../lib/jobs/service.js';

export const runtime = 'nodejs';

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await requireSession(request);
    const { database } = getServerRuntime();
    const result = await listOwnerJobs(database, session.user.id, request.nextUrl.searchParams);
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await requireSession(request);
    requireMutationProtection(request, session.token);
    const body: unknown = await request.json().catch(() => {
      throw new AppError(ErrorCode.VALIDATION_FAILED, 'Body JSON tidak valid.');
    });
    const { config, database } = getServerRuntime();
    const job = await createOwnerJob(config, database, session.user.id, body);
    return NextResponse.json(job, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
