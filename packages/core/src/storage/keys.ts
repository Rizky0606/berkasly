import { randomUUID } from 'node:crypto';

export type StorageFileRole = 'inputs' | 'outputs' | 'previews';

export function createStorageKey(role: StorageFileRole, date = new Date(), id = randomUUID()): string {
  const year = date.getUTCFullYear().toString().padStart(4, '0');
  const month = (date.getUTCMonth() + 1).toString().padStart(2, '0');
  return `${role}/${year}/${month}/${id}`;
}
