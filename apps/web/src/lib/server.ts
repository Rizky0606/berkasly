import { createDbClient, type PrismaClient } from '@berkasly/db';
import { createLogger, loadConfig, type BerkaslyConfig, type Logger } from '@berkasly/core';

let runtime: { config: BerkaslyConfig; database: PrismaClient; logger: Logger } | undefined;

export function getServerRuntime(): { config: BerkaslyConfig; database: PrismaClient; logger: Logger } {
  runtime ??= (() => {
    const config = loadConfig();
    return { config, database: createDbClient(config.DATABASE_URL), logger: createLogger(config) };
  })();
  return runtime;
}
