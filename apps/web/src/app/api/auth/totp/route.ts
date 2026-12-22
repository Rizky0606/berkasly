import { NextResponse, type NextRequest } from 'next/server';

import { AppError, ErrorCode } from '@berkasly/core';

import { requireMutationProtection, requireSession, requestContext } from '../../../../lib/auth/request.js';
import { errorResponse } from '../../../../lib/http.js';
import { getServerRuntime } from '../../../../lib/server.js';
import { disableTotp, enableTotp, startTotpEnrollment } from '../../../../lib/auth/settings-service.js';

export const runtime = 'nodejs';

/**
 * POST { action: 'enroll' }        → { secret, otpauthUrl } (2FA belum aktif)
 * POST { action: 'enable', code }  → { recoveryCodes } (verifikasi kode pertama)
 * POST { action: 'disable', code } → 204 (kode TOTP atau kode cadangan)
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await requireSession(request);
    requireMutationProtection(request, session.token);
    const { config, database } = getServerRuntime();
    const body: unknown = await request.json().catch(() => null);
    const action = typeof body === 'object' && body !== null && 'action' in body ? body.action : undefined;
    const context = requestContext(request);
    if (action === 'enroll') {
      return NextResponse.json(await startTotpEnrollment(database, session.user.id, session.user.email, context));
    }
    if (action === 'enable') {
      return NextResponse.json(await enableTotp(database, session.user.id, body, context, config.SESSION_SECRET));
    }
    if (action === 'disable') {
      await disableTotp(database, session.user.id, body, context, config.SESSION_SECRET);
      return new NextResponse(null, { status: 204 });
    }
    return errorResponse(new AppError(ErrorCode.VALIDATION_FAILED, 'Aksi tidak dikenal.'));
  } catch (error) {
    return errorResponse(error);
  }
}
