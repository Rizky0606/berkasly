import { describe, expect, it } from 'vitest';

import { WORKER_PLACEHOLDER } from './index.js';

describe('worker workspace', () => {
  it('exports its bootstrap marker', () => {
    expect(WORKER_PLACEHOLDER).toBe('worker');
  });
});
