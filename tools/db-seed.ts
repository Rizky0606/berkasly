import { loadConfig } from '../packages/core/src/config.js';
import { createDbClient, seedOwner } from '../packages/db/src/index.js';

const config = loadConfig();
const database = createDbClient(config.DATABASE_URL);

try {
  await seedOwner(database, {
    email: config.OWNER_EMAIL,
    passwordHash: config.OWNER_PASSWORD_HASH
  });
} finally {
  await database.$disconnect();
}
