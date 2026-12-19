import type { PrismaClient } from './generated/client/client.js';

export interface OwnerCredentials {
  email: string;
  passwordHash: string;
}

export async function seedOwner(
  database: Pick<PrismaClient, 'user'>,
  credentials: OwnerCredentials
): Promise<void> {
  await database.user.upsert({
    where: { email: credentials.email },
    create: {
      email: credentials.email,
      passwordHash: credentials.passwordHash
    },
    update: {
      passwordHash: credentials.passwordHash
    }
  });
}
