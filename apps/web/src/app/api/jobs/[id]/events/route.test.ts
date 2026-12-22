import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const requireSession = vi.fn(async () => ({ user: { id: 'owner' }, token: 'session' }));
const getOwnerJob = vi.fn();
const errorResponse = vi.fn((error: unknown) => new Response(JSON.stringify({ error: error }), { status: 500 }));

vi.mock('../../../../../lib/auth/request.js', () => ({ requireSession }));
vi.mock('../../../../../lib/http.js', () => ({ errorResponse }));
vi.mock('../../../../../lib/server.js', () => ({ getServerRuntime: vi.fn(() => ({ database: {} })) }));
vi.mock('../../../../../lib/jobs/service.js', () => ({ getOwnerJob }));

const runningJob = { id: '33333333-3333-4333-8333-333333333333', status: 'RUNNING' };
const doneJob = { id: '33333333-3333-4333-8333-333333333333', status: 'COMPLETED' };

function readEvents(response: Response, signals: Array<Promise<void>>): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const chunks: string[] = [];
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    void (async () => {
      try {
        for (;;) {
          const race = await Promise.race([reader.read(), ...signals.map((signal) => signal.then(() => 'stop' as const))]);
          if (race === 'stop' || race.done) break;
          chunks.push(decoder.decode(race.value, { stream: true }));
        }
        resolve(chunks.join(''));
      } catch (error) {
        reject(error);
      }
    })();
  });
}

describe('GET /api/jobs/:id/events', () => {
  it('streams job payloads and ends on terminal status', { timeout: 20_000 }, async () => {
    getOwnerJob.mockResolvedValueOnce(runningJob).mockResolvedValueOnce(doneJob);
    const { GET } = await import('./route.js');
    const request = new NextRequest('https://berkasly.example.test/api/jobs/33333333-3333-4333-8333-333333333333/events');
    const removeAbortListener = vi.spyOn(request.signal, 'removeEventListener');
    const response = await GET(request, { params: Promise.resolve({ id: '33333333-3333-4333-8333-333333333333' }) });

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('text/event-stream');
    expect(response.headers.get('Cache-Control')).toContain('no-store');

    const settled = Promise.withResolvers<void>();
    const body = await readEvents(response, [settled.promise]);
    settled.resolve();

    expect(getOwnerJob).toHaveBeenCalledWith(expect.anything(), 'owner', '33333333-3333-4333-8333-333333333333');
    expect(body).toContain('event: open');
    expect(body).toContain(`event: job\ndata: ${JSON.stringify(runningJob)}\n`);
    expect(body).toContain(`event: job\ndata: ${JSON.stringify(doneJob)}\n`);
    expect(body).toContain('event: end');
    expect(removeAbortListener).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('does not reveal a foreign job', { timeout: 20_000 }, async () => {
    getOwnerJob.mockRejectedValue(new Error('not found'));
    const { GET } = await import('./route.js');
    const response = await GET(
      new NextRequest('https://berkasly.example.test/api/jobs/33333333-3333-4333-8333-333333333333/events'),
      { params: Promise.resolve({ id: '33333333-3333-4333-8333-333333333333' }) }
    );

    const settled = Promise.withResolvers<void>();
    const body = await readEvents(response, [settled.promise]);
    settled.resolve();

    expect(body).toContain('event: end');
    expect(body).toContain('"status":"GONE"');
    expect(body).not.toContain('event: job');
  });

  it('requires a session', async () => {
    requireSession.mockRejectedValueOnce(new Error('unauthorized'));
    const { GET } = await import('./route.js');
    const response = await GET(
      new NextRequest('https://berkasly.example.test/api/jobs/33333333-3333-4333-8333-333333333333/events'),
      { params: Promise.resolve({ id: '33333333-3333-4333-8333-333333333333' }) }
    );
    expect(response.status).toBe(500);
    expect(errorResponse).toHaveBeenCalled();
  });
});
