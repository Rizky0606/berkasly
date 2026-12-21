import { NextResponse } from 'next/server';
import { checkDeepHealth, checkGotenberg } from '../../../../lib/health.js';
import { requireSession } from '../../../../lib/auth/request.js';
import { getServerRuntime } from '../../../../lib/server.js';
import { jobQueueBroker } from '../../../../lib/jobs/service.js';
import { errorResponse } from '../../../../lib/http.js';
export const runtime = 'nodejs';
export async function GET(request) {
    try {
        await requireSession(request);
        const { config, database, logger } = getServerRuntime();
        const report = await checkDeepHealth({
            database: { query: () => database.$queryRawUnsafe('SELECT 1').then(() => undefined) },
            checkRedis: () => jobQueueBroker(config).ping(),
            checkGotenberg: () => checkGotenberg(config.GOTENBERG_URL),
            dataDir: config.DATA_DIR,
            minFreeDiskMb: config.MIN_FREE_DISK_MB,
            logger
        });
        return NextResponse.json(report, {
            status: report.status === 'ok' ? 200 : 503,
            headers: { 'Cache-Control': 'no-store' }
        });
    }
    catch (error) {
        return errorResponse(error);
    }
}
