import { describe, expect, it } from 'vitest';
import { createLogger } from './logger.js';
describe('logger', () => {
    it('redacts sensitive fields from structured logs', () => {
        const lines = [];
        const logger = createLogger({ LOG_LEVEL: 'info' }, {
            write(message) {
                lines.push(message);
            }
        });
        logger.info({
            password: 'plain-password',
            cookie: 'session-cookie',
            authorization: 'Bearer secret-token',
            req: { headers: { cookie: 'nested-cookie', authorization: 'nested-token' } },
            jobId: 'job-id'
        }, 'login attempt');
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('[REDACTED]');
        expect(lines[0]).toContain('job-id');
        expect(lines[0]).not.toContain('plain-password');
        expect(lines[0]).not.toContain('session-cookie');
        expect(lines[0]).not.toContain('secret-token');
        expect(lines[0]).not.toContain('nested-cookie');
        expect(lines[0]).not.toContain('nested-token');
    });
});
