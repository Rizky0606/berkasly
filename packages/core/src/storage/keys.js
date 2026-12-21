import { randomUUID } from 'node:crypto';
export function createStorageKey(role, date = new Date(), id = randomUUID()) {
    const year = date.getUTCFullYear().toString().padStart(4, '0');
    const month = (date.getUTCMonth() + 1).toString().padStart(2, '0');
    return `${role}/${year}/${month}/${id}`;
}
