import { describe, expect, it } from 'vitest';

import { BACKOFF_POLL_DELAY_MS, INITIAL_POLL_DELAY_MS, isTerminal, pollDelay } from './job-state.js';

describe('JobWorkspace polling helpers', () => {
  it('starts at 1.5 seconds and backs off to a maximum of 5 seconds', () => {
    expect(pollDelay(0)).toBe(INITIAL_POLL_DELAY_MS);
    expect(pollDelay(1)).toBe(3000);
    expect(pollDelay(2)).toBe(BACKOFF_POLL_DELAY_MS);
    expect(pollDelay(10)).toBe(BACKOFF_POLL_DELAY_MS);
  });

  it('recognizes terminal statuses so polling can stop', () => {
    expect(isTerminal('COMPLETED')).toBe(true);
    expect(isTerminal('FAILED')).toBe(true);
    expect(isTerminal('CANCELLED')).toBe(true);
    expect(isTerminal('QUEUED')).toBe(false);
    expect(isTerminal('RUNNING')).toBe(false);
  });
});
