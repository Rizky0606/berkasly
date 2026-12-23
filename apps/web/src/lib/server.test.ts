import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getAvifCapability: vi.fn<() => Promise<boolean>>(async () => false) }));

vi.mock('@berkasly/db', () => ({ createDbClient: vi.fn(() => ({})) }));
vi.mock('@berkasly/core', () => ({
  createLogger: vi.fn(() => ({})),
  loadConfig: vi.fn(() => ({ HEIF_ENABLED: true, REDIS_URL: 'redis://localhost:6379', DATABASE_URL: 'postgresql://localhost/test' }))
}));
vi.mock('./jobs/service.js', () => ({ jobQueueBroker: vi.fn(() => ({ getAvifCapability: mocks.getAvifCapability })) }));

import { getCatalogCapabilities } from './server.js';

beforeEach(() => {
  mocks.getAvifCapability.mockReset();
  mocks.getAvifCapability.mockResolvedValue(false);
});

describe('catalog capabilities', () => {
  it('uses worker AVIF capability and fails closed when Redis is unavailable', async () => {
    mocks.getAvifCapability.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('redis unavailable'));
    await expect(getCatalogCapabilities()).resolves.toEqual({ heifEnabled: true, avifEnabled: true });
    await expect(getCatalogCapabilities()).resolves.toEqual({ heifEnabled: true, avifEnabled: false });
  });
});
