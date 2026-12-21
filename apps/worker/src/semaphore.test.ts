import { describe, expect, it } from 'vitest';

import { ErrorCode } from '@berkasly/core';

import { Semaphore } from './semaphore.js';

describe('Semaphore', () => {
  it('serializes permits and releases them', async () => {
    const semaphore = new Semaphore(1);
    const first = await semaphore.acquire();
    expect(semaphore.availableSlots()).toBe(0);
    let acquired = false;
    const waiting = semaphore.acquire().then((release) => {
      acquired = true;
      release();
    });
    await Promise.resolve();
    expect(acquired).toBe(false);
    first();
    await waiting;
    expect(acquired).toBe(true);
    expect(semaphore.availableSlots()).toBe(1);
  });

  it('cancels a waiter without leaking a permit', async () => {
    const semaphore = new Semaphore(1);
    const release = await semaphore.acquire();
    const controller = new AbortController();
    const waiting = semaphore.acquire(controller.signal);
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ code: ErrorCode.CANCELLED });
    release();
    expect(semaphore.availableSlots()).toBe(1);
  });
});
