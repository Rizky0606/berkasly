import { AppError, ErrorCode, ERROR_MESSAGES } from '@berkasly/core';
import { describe, expect, it } from 'vitest';

import { errorResponse } from './http.js';

describe('errorResponse', () => {
  it.each([
    [ErrorCode.PASSWORD_PROTECTED, 400],
    [ErrorCode.INVALID_PASSWORD, 400],
    [ErrorCode.SECRET_UNAVAILABLE, 409],
    [ErrorCode.RESOURCE_LIMIT, 413],
    [ErrorCode.UNSUPPORTED_OPERATION, 400],
    [ErrorCode.STORAGE_MISSING, 410],
    [ErrorCode.ENGINE_UNAVAILABLE, 503],
    [ErrorCode.ENGINE_TIMEOUT, 504],
    [ErrorCode.ENGINE_FAILED, 422],
    [ErrorCode.OUTPUT_INVALID, 422],
    [ErrorCode.CANCELLED, 409]
  ] as const)('maps %s to HTTP %d', async (code, status) => {
    const response = errorResponse(new AppError(code, 'pesan internal'));
    expect(response.status).toBe(status);
    const payload = await response.json();
    expect(payload.error).toMatchObject({
      code,
      message: [ErrorCode.RESOURCE_LIMIT, ErrorCode.ENGINE_UNAVAILABLE, ErrorCode.ENGINE_TIMEOUT, ErrorCode.ENGINE_FAILED, ErrorCode.OUTPUT_INVALID, ErrorCode.STORAGE_MISSING].includes(code)
        ? ERROR_MESSAGES[code]
        : 'pesan internal',
      suggestedAction: expect.any(String),
      retrySafety: expect.stringMatching(/^(safe|not_safe|conditional)$/u),
      retrySafetyMessage: expect.any(String)
    });
  });
});
