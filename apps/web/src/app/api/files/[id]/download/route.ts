import type { NextRequest } from 'next/server';

import { streamOwnedFile } from '../../../../../lib/files/stream-route.js';

export const runtime = 'nodejs';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  const { id } = await context.params;
  return streamOwnedFile(request, id, 'attachment');
}
