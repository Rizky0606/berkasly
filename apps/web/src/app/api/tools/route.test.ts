import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { listTools } from '@berkasly/core';

vi.mock('../../../lib/auth/request.js', () => ({
  requireSession: vi.fn(async () => ({ user: { id: 'owner' }, token: 'session' }))
}));

vi.mock('../../../lib/server.js', () => ({
  getServerRuntime: () => ({ config: { HEIF_ENABLED: false } }),
  getCatalogCapabilities: async () => ({ heifEnabled: false, avifEnabled: true })
}));

describe('GET /api/tools', () => {
  it('returns the serializable catalog envelope', async () => {
    const { GET } = await import('./route.js');
    const response = await GET(new NextRequest('https://berkasly.example.test/api/tools'));
    const payload: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toEqual({ tools: listTools({ heifEnabled: false, avifEnabled: true }) });
  });
});
