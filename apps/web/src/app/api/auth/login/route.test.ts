import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { login } = vi.hoisted(() => ({
  login: vi.fn(async () => ({
    token: 'session-token',
    csrfToken: 'csrf-token',
    user: { id: 'owner', email: 'owner@example.com' },
    expiresAt: new Date('2026-12-22T00:00:00Z')
  }))
}));

vi.mock('../../../../lib/auth/service.js', () => ({ login }));
vi.mock('../../../../lib/server.js', () => ({
  getServerRuntime: vi.fn(() => ({
    config: {
      APP_DOMAIN: 'berkasly.example.test',
      SESSION_SECRET: '12345678901234567890123456789012',
      SESSION_TTL_DAYS: 30
    },
    database: {},
    logger: {}
  }))
}));

import { POST } from './route.js';

describe('POST /api/auth/login', () => {
  it('sets HttpOnly, Secure, and SameSite cookie flags on a successful login', async () => {
    const request = new NextRequest('https://berkasly.example.test/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com', password: 'correct horse battery staple' })
    });

    const response = await POST(request);
    const cookie = response.headers.get('set-cookie');

    expect(response.status).toBe(200);
    expect(login).toHaveBeenCalledOnce();
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toMatch(/SameSite=lax/i);
  });
});
