import { createDbClient, type PrismaClient } from '@berkasly/db';
import { createLogger, loadConfig, type BerkaslyConfig, type CatalogCapabilities, type Logger } from '@berkasly/core';
import { jobQueueBroker } from './jobs/service.js';

let runtime: { config: BerkaslyConfig; database: PrismaClient; logger: Logger } | undefined;

export async function getCatalogCapabilities(): Promise<CatalogCapabilities> {
  const { config } = getServerRuntime();
  let avifEnabled: boolean;
  try {
    avifEnabled = await jobQueueBroker(config).getAvifCapability();
  } catch {
    avifEnabled = false;
  }
  return { heifEnabled: config.HEIF_ENABLED, avifEnabled };
}

export function getServerRuntime(): { config: BerkaslyConfig; database: PrismaClient; logger: Logger } {
  runtime ??= (() => {
    const config = loadConfig();
    return { config, database: createDbClient(config.DATABASE_URL), logger: createLogger(config) };
  })();
  return runtime;
}
