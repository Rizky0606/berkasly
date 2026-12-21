import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const database = {
  session: {
    findUnique: vi.fn(async () => ({
      id: 'session-id',
      expiresAt: new Date('2026-12-22T00:00:00Z'),
      user: { id: 'owner', email: 'owner@example.com' }
    })),
    deleteMany: vi.fn()
  },
  auditEvent: { create: vi.fn() }
};

vi.mock('../../../../lib/server.js', () => ({
  getServerRuntime: vi.fn(() => ({
    config: { APP_DOMAIN: 'berkasly.example.test', SESSION_SECRET: '12345678901234567890123456789012' },
    database
  }))
}));

import { POST } from './route.js';

describe('POST /api/auth/logout', () => {
  it('returns 403 without a valid CSRF token or Origin', async () => {
    const request = new NextRequest('https://berkasly.example.test/api/auth/logout', { method: 'POST' });
    request.cookies.set('berkasly_session', 'session-token');

    const response = await POST(request);

    expect(response.status).toBe(403);
    expect(database.session.deleteMany).not.toHaveBeenCalled();
  });
});
