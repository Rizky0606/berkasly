import { NextResponse, type NextRequest } from 'next/server';

import { errorResponse } from '../../../../lib/http.js';
import { requireSession } from '../../../../lib/auth/request.js';
import { getServerRuntime } from '../../../../lib/server.js';
import { jobQueueBroker } from '../../../../lib/jobs/service.js';
import { getOperationalDashboard } from '../../../../lib/ops/dashboard.js';

export const runtime = 'nodejs';

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await requireSession(request);
    const { config, database } = getServerRuntime();
    const dashboard = await getOperationalDashboard(database, jobQueueBroker(config), session.user.id, config.DATA_DIR);
    return NextResponse.json(dashboard, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return errorResponse(error);
  }
}
