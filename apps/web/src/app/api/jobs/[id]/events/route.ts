import type { NextRequest } from 'next/server';

import { requireSession } from '../../../../../lib/auth/request.js';
import { errorResponse } from '../../../../../lib/http.js';
import { getOwnerJob } from '../../../../../lib/jobs/service.js';
import { getServerRuntime } from '../../../../../lib/server.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// SSE keeps few connections (single owner); each stream polls its own job row on a
// short interval and only emits when the serialized DTO changes. Terminal status
// ends the stream, so no listener outlives the job.
const POLL_INTERVAL_MS = 1_500;
const HEARTBEAT_INTERVAL_MS = 15_000;

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const session = await requireSession(request);
    const { database } = getServerRuntime();
    const jobId = (await context.params).id;

    let lastPayload: string | null = null;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller): Promise<void> {
        let closed = false;
        let pollTimer: ReturnType<typeof setTimeout> | undefined;
        let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

        const close = (): void => {
          if (closed) return;
          closed = true;
          clearTimeout(pollTimer);
          clearInterval(heartbeatTimer);
          request.signal.removeEventListener('abort', close);
          try { controller.close(); } catch { /* already closed by the runtime */ }
        };

        const emit = (event: string, data: string): void => {
          if (closed) return;
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${data}\n\n`));
        };

        request.signal.addEventListener('abort', close);

        const poll = async (): Promise<void> => {
          if (closed) return;
          try {
            const job = await getOwnerJob(database, session.user.id, jobId);
            const payload = JSON.stringify(job);
            if (payload !== lastPayload) {
              lastPayload = payload;
              emit('job', payload);
            }
            if (job.status === 'COMPLETED' || job.status === 'FAILED' || job.status === 'CANCELLED') {
              emit('end', JSON.stringify({ status: job.status }));
              close();
              return;
            }
          } catch {
            // Job deleted mid-stream or transient DB error: end the stream; the
            // client falls back to polling which surfaces the proper error state.
            emit('end', JSON.stringify({ status: 'GONE' }));
            close();
            return;
          }
          if (!closed) pollTimer = setTimeout(() => void poll(), POLL_INTERVAL_MS);
        };

        heartbeatTimer = setInterval(() => {
          if (closed) return;
          try { controller.enqueue(encoder.encode(': ping\n\n')); } catch { close(); }
        }, HEARTBEAT_INTERVAL_MS);

        emit('open', JSON.stringify({ jobId }));
        await poll();
      }
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      }
    });
  } catch (error) {
    return errorResponse(error);
  }
}
