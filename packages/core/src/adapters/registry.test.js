import { describe, expect, it } from 'vitest';
import { AppError, ErrorCode } from '../errors.js';
import { noopCopyAdapter } from './noop-copy.js';
import { AdapterRegistry } from './registry.js';
const input = [{ mime: 'text/plain; charset=utf-8', sizeBytes: 4 }];
describe('AdapterRegistry', () => {
    it('resolves a compatible adapter', () => {
        const registry = new AdapterRegistry();
        registry.register(noopCopyAdapter);
        expect(registry.resolve('noop.copy', input)).toBe(noopCopyAdapter);
    });
    it('rejects unsupported operations and ambiguous registrations', () => {
        const registry = new AdapterRegistry();
        registry.register(noopCopyAdapter);
        expect(() => registry.resolve('missing', input)).toThrowError(new AppError(ErrorCode.UNSUPPORTED_TYPE, 'Operasi atau format file tidak didukung.'));
        expect(() => registry.register(noopCopyAdapter)).toThrowError(new AppError(ErrorCode.CONFLICT, 'Adapter sudah terdaftar.'));
        expect(() => registry.resolve('noop.copy', [])).toThrowError(new AppError(ErrorCode.UNSUPPORTED_TYPE, 'Operasi atau format file tidak didukung.'));
    });
});
