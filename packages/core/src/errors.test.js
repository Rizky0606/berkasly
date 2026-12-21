import { describe, expect, it } from 'vitest';
import { AppError, ErrorCode, toAppError, toErrorPayload } from './errors.js';
describe('error mapping', () => {
    it('preserves an AppError and maps its safe payload', () => {
        const error = new AppError(ErrorCode.NOT_FOUND, 'File tidak ditemukan.', {
            details: { fileId: 'file-id' }
        });
        expect(toAppError(error)).toBe(error);
        expect(toErrorPayload(error)).toEqual({
            error: {
                code: ErrorCode.NOT_FOUND,
                message: 'File tidak ditemukan.',
                details: { fileId: 'file-id' }
            }
        });
    });
    it('maps unknown errors to a safe internal error', () => {
        const payload = toErrorPayload(new Error('/private/path/secret.txt'));
        expect(payload).toEqual({
            error: {
                code: ErrorCode.INTERNAL,
                message: 'Terjadi kesalahan internal.'
            }
        });
        expect(JSON.stringify(payload)).not.toContain('secret.txt');
    });
});
