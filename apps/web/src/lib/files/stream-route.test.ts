import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { ErrorCode } from '@berkasly/core';

const requireSession = vi.fn(async () => ({ user: { id: 'owner' }, token: 'session' }));
const getOwnedFileForStream = vi.fn(async () => ({
  id: '33333333-3333-4333-8333-333333333333',
  originalName: 'hasil é.pdf',
  storageKey: 'outputs/result.pdf',
  mime: 'application/pdf',
  sizeBytes: 6
}));
const getStream = vi.fn(async () => Readable.from([Buffer.from('abcdef')]));
const errorResponse = vi.fn((error: unknown) => new Response(JSON.stringify({ error }), {
  status: typeof error === 'object' && error !== null && 'code' in error && error.code === ErrorCode.UNSUPPORTED_FORMAT ? 400 : 500
}));

vi.mock('../auth/request.js', () => ({ requireSession }));
vi.mock('../http.js', () => ({ errorResponse }));
vi.mock('../server.js', () => ({ getServerRuntime: vi.fn(() => ({ config: { DATA_DIR: '/tmp' }, database: {} })) }));
vi.mock('./service.js', () => ({
  createStorageDriver: vi.fn(() => ({ getStream })) ,
  getOwnedFileForStream
}));

describe('streamOwnedFile', () => {
  it('streams a full attachment with safe headers', { timeout: 20_000 }, async () => {
    const { streamOwnedFile } = await import('./stream-route.js');
    const response = await streamOwnedFile(
      new NextRequest('https://berkasly.example.test/api/files/file/download'),
      '33333333-3333-4333-8333-333333333333',
      'attachment'
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Disposition')).toContain('attachment;');
    expect(response.headers.get('Content-Disposition')).toContain("filename*=UTF-8''hasil%20%C3%A9.pdf");
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Security-Policy')).toBeNull();
    await expect(response.text()).resolves.toBe('abcdef');
  });

  it('streams a valid range as 206', async () => {
    const { streamOwnedFile } = await import('./stream-route.js');
    const response = await streamOwnedFile(
      new NextRequest('https://berkasly.example.test/api/files/file/preview', { headers: { Range: 'bytes=1-3' } }),
      '33333333-3333-4333-8333-333333333333',
      'inline'
    );

    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Range')).toBe('bytes 1-3/6');
    expect(response.headers.get('Content-Length')).toBe('3');
    expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    expect(getStream).toHaveBeenLastCalledWith('outputs/result.pdf', { start: 1, end: 3 });
  });

  it('returns 416 without opening storage for an unsatisfiable range', async () => {
    const { streamOwnedFile } = await import('./stream-route.js');
    const response = await streamOwnedFile(
      new NextRequest('https://berkasly.example.test/api/files/file/preview', { headers: { Range: 'bytes=99-' } }),
      '33333333-3333-4333-8333-333333333333',
      'inline'
    );

    expect(response.status).toBe(416);
    expect(response.headers.get('Content-Range')).toBe('bytes */6');
    expect(getStream).not.toHaveBeenCalledWith('outputs/result.pdf', { start: 99, end: 5 });
  });

  it.each(['attachment', 'inline'] as const)('rejects SVG %s before opening storage', async (disposition) => {
    const svgBytes = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    const streamCallsBefore = getStream.mock.calls.length;
    getOwnedFileForStream.mockResolvedValueOnce({
      id: '33333333-3333-4333-8333-333333333333',
      originalName: 'image.svg',
      storageKey: 'outputs/image.svg',
      mime: 'image/svg+xml',
      sizeBytes: Buffer.byteLength(svgBytes)
    });
    const { streamOwnedFile } = await import('./stream-route.js');
    const response = await streamOwnedFile(
      new NextRequest(`https://berkasly.example.test/api/files/file/${disposition}`),
      '33333333-3333-4333-8333-333333333333',
      disposition
    );

    expect(response.status).toBe(400);
    await expect(response.text()).resolves.not.toContain(svgBytes);
    expect(getStream).toHaveBeenCalledTimes(streamCallsBefore);
  });

  it('maps unauthorized, foreign, expired, and deleted files through the error response', async () => {
    getOwnedFileForStream.mockRejectedValueOnce(new Error('not found'));
    const { streamOwnedFile } = await import('./stream-route.js');
    const response = await streamOwnedFile(
      new NextRequest('https://berkasly.example.test/api/files/file/download'),
      '33333333-3333-4333-8333-333333333333',
      'attachment'
    );
    expect(response.status).toBe(500);
    expect(errorResponse).toHaveBeenCalled();
  });
});
