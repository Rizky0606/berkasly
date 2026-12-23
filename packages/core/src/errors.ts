export const ErrorCode = {
  UNSUPPORTED_TYPE: 'UNSUPPORTED_TYPE',
  TYPE_MISMATCH: 'TYPE_MISMATCH',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  TOO_MANY_FILES: 'TOO_MANY_FILES',
  TOO_MANY_PAGES: 'TOO_MANY_PAGES',
  IMAGE_TOO_LARGE: 'IMAGE_TOO_LARGE',
  CORRUPT_FILE: 'CORRUPT_FILE',
  PASSWORD_PROTECTED: 'PASSWORD_PROTECTED',
  INVALID_PASSWORD: 'INVALID_PASSWORD',
  SECRET_UNAVAILABLE: 'SECRET_UNAVAILABLE',
  ENGINE_UNAVAILABLE: 'ENGINE_UNAVAILABLE',
  ENGINE_FAILED: 'ENGINE_FAILED',
  TIMEOUT: 'TIMEOUT',
  OUTPUT_INVALID: 'OUTPUT_INVALID',
  CANCELLED: 'CANCELLED',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  RATE_LIMITED: 'RATE_LIMITED',
  INSUFFICIENT_STORAGE: 'INSUFFICIENT_STORAGE',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  INTERNAL: 'INTERNAL'
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export interface AppErrorOptions {
  cause?: unknown;
  details?: Record<string, unknown>;
}

export interface ErrorPayload {
  error: {
    code: ErrorCode;
    message: string;
    details?: Record<string, unknown>;
  };
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, userMessage: string, options: AppErrorOptions = {}) {
    super(userMessage, { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.details = options.details;
  }
}

export function isAppError(error: unknown): error is AppError {
  if (error instanceof AppError) return true;
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; message?: unknown };
  return typeof candidate.message === 'string'
    && typeof candidate.code === 'string'
    && Object.values(ErrorCode).includes(candidate.code as ErrorCode);
}

export function toAppError(error: unknown): AppError {
  if (isAppError(error)) {
    return error;
  }

  return new AppError(ErrorCode.INTERNAL, 'Terjadi kesalahan internal.', { cause: error });
}

export function toErrorPayload(error: unknown): ErrorPayload {
  const appError = toAppError(error);
  const payload: ErrorPayload = {
    error: {
      code: appError.code,
      message: appError.message
    }
  };

  if (appError.details !== undefined) {
    payload.error.details = appError.details;
  }

  return payload;
}
