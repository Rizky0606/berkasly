import { NextResponse, type NextRequest } from 'next/server';

import { AppError, ErrorCode } from '@berkasly/core';
import { deleteFile, pinFile, createStorageDriver } from '../../../../lib/files/service.js';
import { requireMutationProtection, requireSession } from '../../../../lib/auth/request.js';
import { getSettings } from '../../../../lib/auth/settings-service.js';
import { errorResponse } from '../../../../lib/http.js';
import { getServerRuntime } from '../../../../lib/server.js';

export const runtime = 'nodejs';

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const session = await requireSession(request);
    requireMutationProtection(request, session.token);
    const body: unknown = await request.json().catch(() => null);
    if (typeof body !== 'object' || body === null || !('pinned' in body) || typeof body.pinned !== 'boolean') {
      throw new AppError(ErrorCode.VALIDATION_FAILED, 'Data pin tidak valid.');
    }
    const { config, database } = getServerRuntime();
    const settings = await getSettings(database, session.user.id);
    // Owner retention defaults (M4-07) override env TTLs; null keeps the env value.
    const file = await pinFile(database, session.user.id, (await context.params).id, body.pinned, {
      ...config,
      UPLOAD_TTL_HOURS: settings.retentionUploadHours ?? config.UPLOAD_TTL_HOURS,
      OUTPUT_TTL_HOURS: settings.retentionOutputHours ?? config.OUTPUT_TTL_HOURS
    });
    return NextResponse.json(file);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const session = await requireSession(request);
    requireMutationProtection(request, session.token);
    const { config, database } = getServerRuntime();
    await deleteFile(database, createStorageDriver(config), session.user.id, (await context.params).id);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
