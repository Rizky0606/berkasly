import { randomUUID } from 'node:crypto';

import {
  createAdapterRegistry,
  createGotenbergDocToPdfAdapter,
  createGotenbergHtmlToPdfAdapter,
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
  createPdfWatermarkAdapter,
  createQpdfPdfReorderAdapter,
  pdfProtectAdapter,
  pdfUnlockAdapter,
  createPopplerPdfToImagesAdapter,
  createPopplerPdfToTextAdapter,
  createPdfOcrAdapter,
  createPdfToDocxAdapter,
  createPdfToXlsxAdapter,
  createSharpTargetSizeAdapter,
  imageToPdfAdapter,
  svgToRasterAdapter,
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
import { createWorkerHeartbeatScheduler, type WorkerHeartbeatScheduler } from './metrics/heartbeat.js';
import { configureSharpRuntime, probeAvifCapability, startAvifCapabilityHeartbeat } from './sharp-config.js';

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
  const avifEnabled = await probeAvifCapability(config.AVIF_ENABLED, process.arch);
  let database: ReturnType<typeof createDbClient> | undefined;
  let queues: ReturnType<typeof createJobQueues> | undefined;
  let avifHeartbeat: ReturnType<typeof startAvifCapabilityHeartbeat> | undefined;
  let startedWorkers: ReturnType<typeof createJobWorkers> | undefined;
  let cleanupScheduler: ReturnType<typeof createRetentionCleanupScheduler> | undefined;
  let metricsScheduler: ReturnType<typeof createMetricsScheduler> | undefined;
  let workerHeartbeat: WorkerHeartbeatScheduler | undefined;
  try {
    database = createDbClient(config.DATABASE_URL);
    queues = createJobQueues(config.REDIS_URL);
    const logger = createLogger(config);
    const activeDatabase = database;
    const activeQueues = queues;
    await activeQueues.setAvifCapability(avifEnabled);
    workerHeartbeat = createWorkerHeartbeatScheduler({
      instanceId: randomUUID(),
      publish: (instanceId, timestamp) => activeQueues.setWorkerHeartbeat(instanceId, timestamp),
      clear: (instanceId) => activeQueues.clearWorkerHeartbeat(instanceId),
      logger
    });
    const heartbeat = startAvifCapabilityHeartbeat(
      (enabled) => activeQueues.setAvifCapability(enabled),
      avifEnabled,
      (error) => logger.warn({ error }, 'Failed to refresh worker AVIF capability')
    );
    avifHeartbeat = heartbeat;
    const registry = createAdapterRegistry([
      noopCopyAdapter,
      createGotenbergDocToPdfAdapter(config.GOTENBERG_URL),
      createGotenbergHtmlToPdfAdapter(config.GOTENBERG_URL),
      createSharpImageCompressAdapter(),
      createSharpImageConvertAdapter(undefined, { avifEnabled }),
      createSharpImageResizeAdapter(),
      createSharpImageStripMetadataAdapter(),
      createGhostscriptPdfCompressAdapter(),
      createGhostscriptPdfTargetSizeAdapter(),
      createQpdfPdfMergeAdapter(),
      createQpdfPdfSplitAdapter(),
      createQpdfPdfExtractPagesAdapter(),
      createQpdfPdfRotateAdapter(),
      createPdfWatermarkAdapter(),
      createQpdfPdfReorderAdapter(),
      pdfProtectAdapter,
      pdfUnlockAdapter,
      createPopplerPdfToImagesAdapter(),
      createPopplerPdfToTextAdapter(),
      createPdfOcrAdapter(),
      createPdfToDocxAdapter(),
      createPdfToXlsxAdapter(),
      createSharpTargetSizeAdapter(),
      imageToPdfAdapter,
      svgToRasterAdapter,
      archiveZipCreateAdapter,
      archiveZipExtractAdapter
    ]);
    const storage = new LocalStorageDriver(config.DATA_DIR);
    const heavySemaphore = new Semaphore(config.HEAVY_SLOTS);
    const dependencies: ProcessorDependencies = {
      database: activeDatabase,
      storage,
      registry,
      heavySemaphore,
      logger,
      getSecret: activeQueues.getSecret,
      config
    };

    await reconcileDatabaseJobs(activeDatabase, activeQueues);
    const workers = createJobWorkers(
      config.REDIS_URL,
      (data: QueueJobData, signal) => processJob(data, dependencies, signal),
      queueConcurrency(config)
    );
    startedWorkers = workers;
    const cleanup = createRetentionCleanupScheduler({
      database: activeDatabase,
      storage,
      workDir: config.WORK_DIR,
      failedArtifactTtlHours: config.FAILED_ARTIFACT_TTL_HOURS,
      logger
    }, config.CLEANUP_INTERVAL_MINUTES);
    cleanupScheduler = cleanup;
    const metrics = createMetricsScheduler({
      database: activeDatabase,
      queues: activeQueues,
      dataDir: config.DATA_DIR,
      diskAlertPct: config.DISK_ALERT_PCT,
      alertConsecutiveFailures: config.ALERT_CONSECUTIVE_FAILURES,
      webhookUrl: config.ALERT_WEBHOOK_URL,
      webhookToken: config.ALERT_WEBHOOK_TOKEN,
      logger
    }, config.METRICS_INTERVAL_MINUTES);
    metricsScheduler = metrics;
    return {
      async close() {
        heartbeat.close();
        await workers.close();
        await cleanup.close();
        await metrics.close();
        await workerHeartbeat?.close();
        await activeQueues.close();
        await activeDatabase.$disconnect();
      }
    };
  } catch (error) {
    avifHeartbeat?.close();
    await startedWorkers?.close().catch(() => undefined);
    await workerHeartbeat?.close();
    await cleanupScheduler?.close().catch(() => undefined);
    await metricsScheduler?.close().catch(() => undefined);
    await queues?.close().catch(() => undefined);
    await database?.$disconnect().catch(() => undefined);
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
