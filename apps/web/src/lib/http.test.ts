import { AppError, ErrorCode } from '@berkasly/core';
import { describe, expect, it } from 'vitest';

import { errorResponse } from './http.js';

describe('errorResponse', () => {
  it.each([
    [ErrorCode.PASSWORD_PROTECTED, 400],
    [ErrorCode.INVALID_PASSWORD, 400],
    [ErrorCode.SECRET_UNAVAILABLE, 409],
    [ErrorCode.TOO_MANY_PAGES, 413],
    [ErrorCode.IMAGE_TOO_LARGE, 413],
    [ErrorCode.ENGINE_UNAVAILABLE, 503],
    [ErrorCode.TIMEOUT, 504],
    [ErrorCode.ENGINE_FAILED, 422],
    [ErrorCode.OUTPUT_INVALID, 422],
    [ErrorCode.CANCELLED, 409]
  ] as const)('maps %s to HTTP %d', async (code, status) => {
    const response = errorResponse(new AppError(code, 'pesan internal'));
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual({ error: { code, message: 'pesan internal' } });
  });
});
