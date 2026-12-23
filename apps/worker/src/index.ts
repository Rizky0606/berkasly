import {
  createAdapterRegistry,
  createGotenbergDocToPdfAdapter,
  createJobQueues,
  createJobWorkers,
  createLogger,
  loadConfig,
  LocalStorageDriver,
  noopCopyAdapter,
  createSharpImageCompressAdapter,
  createSharpImageConvertAdapter,
  createSharpImageResizeAdapter,
  createSharpImageStripMetadataAdapter,
  createGhostscriptPdfCompressAdapter,
  createGhostscriptPdfTargetSizeAdapter,
  createQpdfPdfMergeAdapter,
  createQpdfPdfSplitAdapter,
  createQpdfPdfExtractPagesAdapter,
  createQpdfPdfRotateAdapter,
  createQpdfPdfReorderAdapter,
  createPopplerPdfToImagesAdapter,
  createPdfOcrAdapter,
  createPdfToDocxAdapter,
  createPdfToXlsxAdapter,
  createSharpTargetSizeAdapter,
  imageToPdfAdapter,
  archiveZipCreateAdapter,
  archiveZipExtractAdapter,
  type QueueJobData
} from '@berkasly/core';
import { createDbClient } from '@berkasly/db';

import { processJob, type ProcessorDependencies } from './processor.js';
import { queueConcurrency, reconcileDatabaseJobs } from './queues.js';
import { Semaphore } from './semaphore.js';
import { createRetentionCleanupScheduler } from './cleanup/scheduler.js';
import { createMetricsScheduler } from './metrics/scheduler.js';
import { configureSharpRuntime } from './sharp-config.js';

export const WORKER_PLACEHOLDER = 'worker';

const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM'] as const;

interface WorkerRuntime {
  close(): Promise<void>;
}

const waitForShutdown = (): Promise<void> =>
  new Promise((resolve) => {
    const keepAlive = setInterval(() => undefined, 60_000);
    const shutdown = (): void => {
      clearInterval(keepAlive);
      resolve();
    };

    for (const signal of SHUTDOWN_SIGNALS) process.once(signal, shutdown);
  });

export async function createWorkerRuntime(): Promise<WorkerRuntime> {
  const config = loadConfig();
  configureSharpRuntime(config);
  const database = createDbClient(config.DATABASE_URL);
  const queues = createJobQueues(config.REDIS_URL);
  const logger = createLogger(config);
  const registry = createAdapterRegistry([
    noopCopyAdapter,
    createGotenbergDocToPdfAdapter(config.GOTENBERG_URL),
    createSharpImageCompressAdapter(),
    createSharpImageConvertAdapter(),
    createSharpImageResizeAdapter(),
    createSharpImageStripMetadataAdapter(),
    createGhostscriptPdfCompressAdapter(),
    createGhostscriptPdfTargetSizeAdapter(),
    createQpdfPdfMergeAdapter(),
    createQpdfPdfSplitAdapter(),
    createQpdfPdfExtractPagesAdapter(),
    createQpdfPdfRotateAdapter(),
    createQpdfPdfReorderAdapter(),
    createPopplerPdfToImagesAdapter(),
    createPdfOcrAdapter(),
    createPdfToDocxAdapter(),
    createPdfToXlsxAdapter(),
    createSharpTargetSizeAdapter(),
    imageToPdfAdapter,
    archiveZipCreateAdapter,
    archiveZipExtractAdapter
  ]);
  const storage = new LocalStorageDriver(config.DATA_DIR);
  const heavySemaphore = new Semaphore(config.HEAVY_SLOTS);
  const dependencies: ProcessorDependencies = {
    database,
    storage,
    registry,
    heavySemaphore,
    logger,
    config
  };

  try {
    await reconcileDatabaseJobs(database, queues);
    const workers = createJobWorkers(
      config.REDIS_URL,
      (data: QueueJobData, signal) => processJob(data, dependencies, signal),
      queueConcurrency(config)
    );
    const cleanupScheduler = createRetentionCleanupScheduler({
      database,
      storage,
      workDir: config.WORK_DIR,
      failedArtifactTtlHours: config.FAILED_ARTIFACT_TTL_HOURS,
      logger
    }, config.CLEANUP_INTERVAL_MINUTES);
    const metricsScheduler = createMetricsScheduler({
      database,
      queues,
      dataDir: config.DATA_DIR,
      diskAlertPct: config.DISK_ALERT_PCT,
      alertConsecutiveFailures: config.ALERT_CONSECUTIVE_FAILURES,
      webhookUrl: config.ALERT_WEBHOOK_URL,
      webhookToken: config.ALERT_WEBHOOK_TOKEN,
      logger
    }, config.METRICS_INTERVAL_MINUTES);
    return {
      async close() {
        await workers.close();
        await cleanupScheduler.close();
        await metricsScheduler.close();
        await queues.close();
        await database.$disconnect();
      }
    };
  } catch (error) {
    await queues.close().catch(() => undefined);
    await database.$disconnect().catch(() => undefined);
    throw error;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  void (async () => {
    const logger = createLogger(loadConfig());
    try {
      const runtime = await createWorkerRuntime();
      await waitForShutdown();
      await runtime.close();
    } catch (error) {
      logger.error({ errorCode: 'INTERNAL' }, 'Worker bootstrap failed');
      process.exitCode = 1;
    }
  })();
}
