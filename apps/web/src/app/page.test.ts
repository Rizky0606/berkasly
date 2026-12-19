import { describe, expect, it } from 'vitest';

import nextConfig from '../../next.config';

describe('web workspace', () => {
  it('uses the standalone Next.js output for deployment', () => {
    expect(nextConfig.output).toBe('standalone');
  });
});
