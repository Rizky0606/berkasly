import { describe, expect, it } from 'vitest';
import { createStorageKey } from './keys.js';
describe('createStorageKey', () => {
    it('creates a UTC role/year/month key', () => {
        expect(createStorageKey('outputs', new Date('2026-01-02T23:30:00-08:00'), '123e4567-e89b-12d3-a456-426614174000'))
            .toBe('outputs/2026/01/123e4567-e89b-12d3-a456-426614174000');
    });
});
