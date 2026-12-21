import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { configureSharpRuntime } from './sharp-config.js';

const concurrency = vi.spyOn(sharp, 'concurrency');
const cache = vi.spyOn(sharp, 'cache');

afterEach(() => {
  vi.clearAllMocks();
});

describe('configureSharpRuntime', () => {
  it('applies the configured libvips concurrency and cache memory', () => {
    configureSharpRuntime({ SHARP_CONCURRENCY: 2, SHARP_CACHE_MEMORY_MB: 100 });

    expect(concurrency).toHaveBeenCalledWith(2);
    expect(cache).toHaveBeenCalledWith({ memory: 100 });
  });
});
