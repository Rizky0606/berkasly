import { describe, expect, it } from 'vitest';

import { createDbClient, FileRole, JobStatus, seedOwner } from './index.js';

describe('db workspace', () => {
  it('exports the Prisma client factory, seed helper, and enums', () => {
    expect(createDbClient).toBeTypeOf('function');
    expect(seedOwner).toBeTypeOf('function');
    expect(FileRole.ORIGINAL).toBe('ORIGINAL');
    expect(JobStatus.QUEUED).toBe('QUEUED');
  });
});
