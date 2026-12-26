import { NextResponse } from 'next/server';

import { ErrorCode, isAppError, toErrorPayload } from '@berkasly/core';

const STATUS_BY_CODE: Partial<Record<string, number>> = {
  [ErrorCode.VALIDATION_FAILED]: 400,
  [ErrorCode.TYPE_MISMATCH]: 400,
  [ErrorCode.UNSUPPORTED_FORMAT]: 400,
  [ErrorCode.UNSUPPORTED_OPERATION]: 400,
  [ErrorCode.CORRUPT_FILE]: 400,
  [ErrorCode.PASSWORD_PROTECTED]: 400,
  [ErrorCode.INVALID_PASSWORD]: 400,
  [ErrorCode.SECRET_UNAVAILABLE]: 409,
  [ErrorCode.RESOURCE_LIMIT]: 413,
  [ErrorCode.FILE_TOO_LARGE]: 413,
  [ErrorCode.TOO_MANY_FILES]: 413,
  [ErrorCode.STORAGE_MISSING]: 410,
  [ErrorCode.INSUFFICIENT_STORAGE]: 507,
  [ErrorCode.ENGINE_UNAVAILABLE]: 503,
  [ErrorCode.ENGINE_TIMEOUT]: 504,
  [ErrorCode.ENGINE_FAILED]: 422,
  [ErrorCode.OUTPUT_INVALID]: 422,
  [ErrorCode.CANCELLED]: 409,
  [ErrorCode.UNAUTHORIZED]: 401,
  [ErrorCode.FORBIDDEN]: 403,
  [ErrorCode.NOT_FOUND]: 404,
  [ErrorCode.CONFLICT]: 409,
  [ErrorCode.RATE_LIMITED]: 429,
};

export function errorResponse(error: unknown): NextResponse {
  const payload = toErrorPayload(error);
  const status = isAppError(error) ? (STATUS_BY_CODE[error.code] ?? 500) : 500;
  const response = NextResponse.json(payload, { status });
  if (isAppError(error) && error.code === ErrorCode.RATE_LIMITED) {
    response.headers.set('Retry-After', '900');
  }
  return response;
}
