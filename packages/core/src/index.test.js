import { describe, expect, it } from 'vitest';
import { AppError, ErrorCode, loadConfig } from './index.js';
describe('core workspace', () => {
    it('exports the M0-02 domain modules', () => {
        expect(AppError).toBeTypeOf('function');
        expect(ErrorCode.INTERNAL).toBe('INTERNAL');
        expect(loadConfig).toBeTypeOf('function');
    });
});
