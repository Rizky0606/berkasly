import { NextResponse, type NextRequest } from 'next/server';

import { AppError, ErrorCode } from '@berkasly/core';
import { requireMutationProtection, requireSession } from '../../../../lib/auth/request.js';
import { errorResponse } from '../../../../lib/http.js';
import { createStorageDriver } from '../../../../lib/files/service.js';
import { deleteOwnerJobs, jobQueueBroker } from '../../../../lib/jobs/service.js';
import { getServerRuntime } from '../../../../lib/server.js';

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await requireSession(request);
    requireMutationProtection(request, session.token);
    const body: unknown = await request.json().catch(() => null);
    if (typeof body !== 'object' || body === null || !('jobIds' in body) || !Array.isArray(body.jobIds) || !body.jobIds.every((id) => typeof id === 'string')) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, 'Daftar job tidak valid.');
    }
    const { config, database } = getServerRuntime();
    await deleteOwnerJobs(database, createStorageDriver(config), session.user.id, body.jobIds, jobQueueBroker(config));
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
