import { Readable } from 'node:stream';

import type { NextRequest } from 'next/server';

import { createStorageDriver, getOwnedFileForStream } from './service.js';
import { assertNotSvgMime, assertPreviewMime, parseRangeHeader, streamHeaders } from './file-stream.js';
import { requireSession } from '../auth/request.js';
import { errorResponse } from '../http.js';
import { getServerRuntime } from '../server.js';
import type { StorageRange } from '@berkasly/core';

export async function streamOwnedFile(
  request: NextRequest,
  fileId: string,
  disposition: 'attachment' | 'inline'
): Promise<Response> {
  try {
    const session = await requireSession(request);
    const { config, database } = getServerRuntime();
    const file = await getOwnedFileForStream(database, session.user.id, fileId);
    assertNotSvgMime(file.mime);
    if (disposition === 'inline') assertPreviewMime(file.mime);

    const parsedRange = parseRangeHeader(request.headers.get('range'), file.sizeBytes);
    if (parsedRange.kind === 'malformed' || parsedRange.kind === 'unsatisfiable') {
      return new Response(null, {
        status: 416,
        headers: {
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes */${file.sizeBytes}`,
          'Content-Length': '0',
          'X-Content-Type-Options': 'nosniff'
        }
      });
    }

    const range: StorageRange | undefined = parsedRange.kind === 'valid' ? parsedRange.range : undefined;
    const stream = await createStorageDriver(config).getStream(file.storageKey, range);
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      status: range === undefined ? 200 : 206,
      headers: streamHeaders(file.mime, disposition, file.originalName, file.sizeBytes, range)
    });
  } catch (error) {
    return errorResponse(error);
  }
}
