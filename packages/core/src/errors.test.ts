import { describe, expect, it } from 'vitest';

import { ACTIONABLE_ERROR_GUIDANCE, AppError, ERROR_MESSAGES, ErrorCode, normalizeErrorCode, toAppError, toErrorPayload } from './errors.js';

describe('error mapping', () => {
  it('defines an Indonesian message for every error code', () => {
    expect(Object.keys(ERROR_MESSAGES).sort()).toEqual([...Object.values(ErrorCode)].sort());
    for (const message of Object.values(ERROR_MESSAGES)) expect(message).toBeTruthy();
  });

  it('covers all actionable C2 failures and preserves retry-safety semantics', () => {
    expect(Object.keys(ACTIONABLE_ERROR_GUIDANCE).sort()).toEqual([
      'ENGINE_FAILED', 'ENGINE_TIMEOUT', 'FILE_TOO_LARGE', 'OUTPUT_INVALID',
      'RESOURCE_LIMIT', 'STORAGE_MISSING', 'TYPE_MISMATCH', 'UNSUPPORTED_FORMAT'
    ]);
    for (const guidance of Object.values(ACTIONABLE_ERROR_GUIDANCE)) {
      expect(guidance.message).toBeTruthy();
      expect(guidance.suggestedAction).toBeTruthy();
      expect(['safe', 'not_safe', 'conditional']).toContain(guidance.retrySafety);
      expect(guidance.retrySafetyMessage).toContain('file sumber');
    }
  });

  it('normalizes old and unknown stored error codes without interpreting message text', () => {
    expect(normalizeErrorCode('UNSUPPORTED_TYPE')).toBe(ErrorCode.UNSUPPORTED_FORMAT);
    expect(normalizeErrorCode('TIMEOUT')).toBe(ErrorCode.ENGINE_TIMEOUT);
    expect(normalizeErrorCode('ENGINE_UNAVAILABLE')).toBe(ErrorCode.ENGINE_UNAVAILABLE);
    expect(normalizeErrorCode('UNKNOWN_SECRET_CODE')).toBe(ErrorCode.INTERNAL);
  });

  it('includes actionable guidance in direct C2 error payloads without leaking custom engine messages', () => {
    expect(toErrorPayload(new AppError(ErrorCode.ENGINE_FAILED, 'secret stderr /private/tmp/secret'))).toMatchObject({
      error: {
        code: ErrorCode.ENGINE_FAILED,
        message: ERROR_MESSAGES.ENGINE_FAILED,
        suggestedAction: ACTIONABLE_ERROR_GUIDANCE.ENGINE_FAILED.suggestedAction,
        retrySafety: ACTIONABLE_ERROR_GUIDANCE.ENGINE_FAILED.retrySafety,
        retrySafetyMessage: ACTIONABLE_ERROR_GUIDANCE.ENGINE_FAILED.retrySafetyMessage
      }
    });
  });

  it('preserves an AppError and maps its safe payload', () => {
    const error = new AppError(ErrorCode.NOT_FOUND, 'File tidak ditemukan.', {
      details: { fileId: 'file-id' }
    });

    expect(toAppError(error)).toBe(error);
    expect(toErrorPayload(error)).toMatchObject({
      error: {
        code: ErrorCode.NOT_FOUND,
        message: 'File tidak ditemukan.',
        suggestedAction: expect.any(String),
        retrySafety: 'conditional',
        retrySafetyMessage: expect.any(String),
        details: { fileId: 'file-id' }
      }
    });
  });

  it('maps unknown errors to a safe internal error', () => {
    const payload = toErrorPayload(new Error('/private/path/secret.txt'));

    expect(payload).toMatchObject({
      error: {
        code: ErrorCode.INTERNAL,
        message: 'Terjadi kesalahan internal.',
        suggestedAction: expect.any(String),
        retrySafety: 'conditional',
        retrySafetyMessage: expect.any(String)
      }
    });
    expect(JSON.stringify(payload)).not.toContain('secret.txt');
    expect(payload.error.retrySafety).toBe('conditional');
  });
});
