import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { AppError, ErrorCode } from '@berkasly/core';

const retryOwnerJob = vi.fn(async () => ({
  id: '44444444-4444-4444-8444-444444444444',
  operation: 'noop.copy',
  status: 'QUEUED',
  stage: null,
  options: {},
  inputs: [],
  outputs: [],
  previews: [],
  warnings: [],
  queuedAt: '2026-12-20T00:00:00.000Z'
}));
const requireMutationProtection = vi.fn();

vi.mock('../../../../../lib/auth/request.js', () => ({
  requireSession: vi.fn(async () => ({ user: { id: 'owner' }, token: 'session' })),
  requireMutationProtection
}));
vi.mock('../../../../../lib/server.js', () => ({
  getServerRuntime: vi.fn(() => ({ config: {}, database: {} }))
}));
vi.mock('../../../../../lib/jobs/service.js', () => ({ retryOwnerJob }));

describe('POST /api/jobs/:id/retry', () => {
  it('requires mutation protection and returns the new queued job', async () => {
    requireMutationProtection.mockImplementation(() => undefined);
    const { POST } = await import('./route.js');
    const response = await POST(
      new NextRequest('https://berkasly.example.test/api/jobs/33333333-3333-4333-8333-333333333333/retry', { method: 'POST' }),
      { params: Promise.resolve({ id: '33333333-3333-4333-8333-333333333333' }) }
    );

    expect(response.status).toBe(201);
    expect(requireMutationProtection).toHaveBeenCalledWith(expect.any(NextRequest), 'session');
    expect(retryOwnerJob).toHaveBeenCalledWith({}, {}, 'owner', '33333333-3333-4333-8333-333333333333');
  });

  it('returns 403 when CSRF and Origin protection fail', async () => {
    retryOwnerJob.mockClear();
    requireMutationProtection.mockImplementationOnce(() => {
      throw new AppError(ErrorCode.FORBIDDEN, 'Permintaan tidak valid.');
    });
    const { POST } = await import('./route.js');
    const response = await POST(
      new NextRequest('https://berkasly.example.test/api/jobs/33333333-3333-4333-8333-333333333333/retry', { method: 'POST' }),
      { params: Promise.resolve({ id: '33333333-3333-4333-8333-333333333333' }) }
    );

    expect(response.status).toBe(403);
    expect(retryOwnerJob).not.toHaveBeenCalled();
  });
});
