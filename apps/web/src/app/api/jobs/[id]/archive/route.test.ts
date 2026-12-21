import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const requireSession = vi.fn(async () => ({ user: { id: 'owner' }, token: 'session' }));
const findFirst = vi.fn();
const createStorageDriver = vi.fn(() => ({ getStream: vi.fn() }));
const createArchiveStream = vi.fn(() => Readable.from([Buffer.from('zip')]));
const errorResponse = vi.fn((error: unknown) => {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : 'UNKNOWN';
  return new Response(JSON.stringify({ error: { code } }), { status: code === 'CONFLICT' ? 409 : 404 });
});

vi.mock('../../../../../lib/auth/request.js', () => ({ requireSession }));
vi.mock('../../../../../lib/http.js', () => ({ errorResponse }));
vi.mock('../../../../../lib/server.js', () => ({
  getServerRuntime: vi.fn(() => ({
    config: { DATA_DIR: '/private', ZIP_MAX_ENTRIES: 10, ZIP_MAX_TOTAL_MB: 10 },
    database: { job: { findFirst } }
  }))
}));
vi.mock('../../../../../lib/files/service.js', () => ({ createStorageDriver }));
vi.mock('../../../../../lib/jobs/archive.js', () => ({ createArchiveStream }));

describe('GET /api/jobs/:id/archive', () => {
  it('authenticates owner and streams active output files', { timeout: 20_000 }, async () => {
    findFirst.mockResolvedValue({
      status: 'COMPLETED',
      outputs: [{ originalName: 'hasil.txt', storageKey: 'outputs/hasil', sizeBytes: 3n }]
    });
    const { GET } = await import('./route.js');
    const request = new NextRequest('https://berkasly.example.test/api/jobs/33333333-3333-4333-8333-333333333333/archive');
    const response = await GET(request, { params: Promise.resolve({ id: '33333333-3333-4333-8333-333333333333' }) });

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/zip');
    expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="archive.zip"');
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: '33333333-3333-4333-8333-333333333333', userId: 'owner' } }));
    expect(createStorageDriver).toHaveBeenCalledWith({ DATA_DIR: '/private', ZIP_MAX_ENTRIES: 10, ZIP_MAX_TOTAL_MB: 10 });
    expect(createArchiveStream).toHaveBeenCalledWith(expect.any(Array), expect.any(Object), expect.objectContaining({ ZIP_MAX_ENTRIES: 10 }));
  });

  it('does not reveal a foreign job', async () => {
    findFirst.mockResolvedValue(null);
    const { GET } = await import('./route.js');
    const response = await GET(
      new NextRequest('https://berkasly.example.test/api/jobs/33333333-3333-4333-8333-333333333333/archive'),
      { params: Promise.resolve({ id: '33333333-3333-4333-8333-333333333333' }) }
    );

    expect(response.status).toBe(404);
    expect(errorResponse).toHaveBeenCalled();
  });

  it('rejects unfinished jobs and invalid IDs before streaming', async () => {
    findFirst.mockResolvedValue({ status: 'RUNNING', outputs: [] });
    const { GET } = await import('./route.js');
    const unfinished = await GET(
      new NextRequest('https://berkasly.example.test/api/jobs/33333333-3333-4333-8333-333333333333/archive'),
      { params: Promise.resolve({ id: '33333333-3333-4333-8333-333333333333' }) }
    );
    const invalid = await GET(
      new NextRequest('https://berkasly.example.test/api/jobs/not-a-uuid/archive'),
      { params: Promise.resolve({ id: 'not-a-uuid' }) }
    );

    expect(unfinished.status).toBe(409);
    expect(invalid.status).toBe(404);
    expect(createArchiveStream).not.toHaveBeenCalled();
  });
});
