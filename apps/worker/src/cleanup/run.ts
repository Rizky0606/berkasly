import { createLogger, loadConfig, LocalStorageDriver } from '@berkasly/core';
import { createDbClient } from '@berkasly/db';

import { runRetentionCleanup } from './cleanup.js';

const config = loadConfig();
const logger = createLogger(config);
const database = createDbClient(config.DATABASE_URL);

try {
  await runRetentionCleanup({
    database,
    storage: new LocalStorageDriver(config.DATA_DIR),
    workDir: config.WORK_DIR,
    failedArtifactTtlHours: config.FAILED_ARTIFACT_TTL_HOURS,
    logger
  });
} catch (error) {
  logger.error({ errorCode: 'INTERNAL' }, 'Retention cleanup failed');
  process.exitCode = 1;
} finally {
  await database.$disconnect();
}
