import { NextResponse, type NextRequest } from 'next/server';

import { maxUploadBytes } from '@berkasly/core';
import { parseUploadStream, deleteUploadedParts } from '../../../lib/upload-stream.js';
import { createOriginalFiles, createStorageDriver } from '../../../lib/files/service.js';
import { assertSufficientStorage, checkDisk } from '../../../lib/health.js';
import { requireMutationProtection, requireSession } from '../../../lib/auth/request.js';
import { getSettings } from '../../../lib/auth/settings-service.js';
import { errorResponse } from '../../../lib/http.js';
import { getServerRuntime } from '../../../lib/server.js';

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  let uploaded: Awaited<ReturnType<typeof parseUploadStream>> = [];
  try {
    const session = await requireSession(request);
    requireMutationProtection(request, session.token);
    const { config: baseConfig, database, logger } = getServerRuntime();
    // Owner retention defaults (M4-07) override env TTLs; null keeps the env value.
    const settings = await getSettings(database, session.user.id);
    const config = {
      ...baseConfig,
      UPLOAD_TTL_HOURS: settings.retentionUploadHours ?? baseConfig.UPLOAD_TTL_HOURS,
      OUTPUT_TTL_HOURS: settings.retentionOutputHours ?? baseConfig.OUTPUT_TTL_HOURS
    };
    const storage = createStorageDriver(config);
    const disk = await checkDisk(config.DATA_DIR, config.MIN_FREE_DISK_MB);
    if (disk.status !== 'ok') {
      logger.warn({ errorCode: 'INSUFFICIENT_STORAGE', freeBytes: disk.freeBytes, requiredBytes: disk.requiredBytes }, 'Upload rejected because disk space is below the configured threshold');
    }
    assertSufficientStorage(disk);
    uploaded = await parseUploadStream(request, {
      maxBytes: maxUploadBytes(config),
      maxFiles: config.MAX_BATCH_FILES,
      storage
    });
    const files = await createOriginalFiles(database, storage, session.user.id, uploaded, config);
    uploaded = [];
    return NextResponse.json({ files }, { status: 201 });
  } catch (error) {
    try {
      const { config } = getServerRuntime();
      if (uploaded.length > 0) {
        await deleteUploadedParts(createStorageDriver(config), uploaded);
      }
    } catch {
      // Cleanup is best effort; the original safe error is returned to the client.
    }
    return errorResponse(error);
  }
}
