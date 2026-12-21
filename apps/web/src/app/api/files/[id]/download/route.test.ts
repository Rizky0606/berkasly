import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const streamOwnedFile = vi.fn(async () => new Response('download'));

vi.mock('../../../../../lib/files/stream-route.js', () => ({ streamOwnedFile }));

describe('GET /api/files/:id/download', () => {
  it('delegates to the authenticated attachment stream', async () => {
    const { GET } = await import('./route.js');
    const request = new NextRequest('https://berkasly.example.test/api/files/33333333-3333-4333-8333-333333333333/download');
    const response = await GET(request, { params: Promise.resolve({ id: '33333333-3333-4333-8333-333333333333' }) });

    expect(response.status).toBe(200);
    expect(streamOwnedFile).toHaveBeenCalledWith(request, '33333333-3333-4333-8333-333333333333', 'attachment');
  });
});
