import { createDbClient } from '@berkasly/db';
import { createLogger, loadConfig } from '@berkasly/core';
let runtime;
export function getServerRuntime() {
    runtime ??= (() => {
        const config = loadConfig();
        return { config, database: createDbClient(config.DATABASE_URL), logger: createLogger(config) };
    })();
    return runtime;
}
