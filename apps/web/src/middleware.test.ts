import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';

import { middleware } from './middleware.js';

function request(path: string, cookie?: string): NextRequest {
  const headers = cookie === undefined ? undefined : { cookie };
  return new NextRequest(`https://berkasly.example.test${path}`, { headers });
}

describe('web auth middleware', () => {
  it('redirects anonymous page requests to login', () => {
    const response = middleware(request('/'));
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('https://berkasly.example.test/login');
  });

  it('returns an API 401 for anonymous protected requests', async () => {
    const response = middleware(request('/api/files'));
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'UNAUTHORIZED' } });
  });

  it('allows login and requests carrying a session cookie', () => {
    expect(middleware(request('/api/auth/login')).status).toBe(200);
    expect(middleware(request('/api/files', 'berkasly_session=session-token')).status).toBe(200);
  });

  it('allows lightweight health and protects deep health at the middleware boundary', () => {
    expect(middleware(request('/api/health')).status).toBe(200);
    expect(middleware(request('/api/health/deep')).status).toBe(401);
  });
});
