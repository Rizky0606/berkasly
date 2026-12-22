import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { hash } from '@node-rs/argon2';

// Seed the single-owner user for the E2E stack (berkasly_test).
// Usage: node e2e/seed.mjs  (env: E2E_DATABASE_URL, E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD)

function requireEnv(name) {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`Missing env ${name}`);
  return value;
}

// Mirrors hashOwnerPassword in apps/web/src/lib/auth/service.ts (argon2id, RFC 9106 recommended profile).
async function hashPassword(password) {
  return hash(password, { algorithm: 2, memoryCost: 65_536, timeCost: 3, parallelism: 4 });
}

const email = requireEnv('E2E_OWNER_EMAIL').trim().toLowerCase();
const passwordHash = await hashPassword(requireEnv('E2E_OWNER_PASSWORD'));
const client = new Client({ connectionString: requireEnv('E2E_DATABASE_URL') });

await client.connect();
try {
  await client.query(
    'INSERT INTO "User" ("id", "email", "passwordHash", "createdAt") VALUES ($1, $2, $3, now()) ON CONFLICT ("email") DO UPDATE SET "passwordHash" = EXCLUDED."passwordHash", "totpSecret" = NULL, "totpEnabled" = false, "totpRecoveryHashes" = NULL',
    [randomUUID(), email, passwordHash]
  );
  const count = await client.query('SELECT count(*)::int AS n FROM "User"');
  console.log(`Seeded owner ${email}; users=${count.rows[0].n}`);
} finally {
  await client.end();
}
