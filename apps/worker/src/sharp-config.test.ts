import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { configureSharpRuntime, probeAvifCapability, startAvifCapabilityHeartbeat } from './sharp-config.js';

const concurrency = vi.spyOn(sharp, 'concurrency');
const cache = vi.spyOn(sharp, 'cache');

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('configureSharpRuntime', () => {
  it('requires opt-in and ARM64 before probing AVIF codec support', async () => {
    const probe = vi.fn(async () => true);
    await expect(probeAvifCapability(false, 'arm64', probe)).resolves.toBe(false);
    await expect(probeAvifCapability(true, 'x64', probe)).resolves.toBe(false);
    expect(probe).not.toHaveBeenCalled();
    await expect(probeAvifCapability(true, 'arm64', probe)).resolves.toBe(true);
    expect(probe).toHaveBeenCalledOnce();
    await expect(probeAvifCapability(true, 'arm64', async () => { throw new Error('codec failed'); })).resolves.toBe(false);
  });

  it('publishes AVIF capability immediately and stops publishing on close', async () => {
    vi.useFakeTimers();
    const publish = vi.fn(async () => undefined);
    const heartbeat = startAvifCapabilityHeartbeat(publish, true, vi.fn(), 20_000);

    expect(publish).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(true);
    heartbeat.close();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(publish).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('stops timer and reports failed capability publications', async () => {
    vi.useFakeTimers();
    const error = new Error('redis unavailable');
    const onError = vi.fn();
    const publish = vi.fn(async () => { throw error; });
    const heartbeat = startAvifCapabilityHeartbeat(publish, false, onError, 20_000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(onError).toHaveBeenCalledWith(error);
    heartbeat.close();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(publish).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('applies the configured libvips concurrency and cache memory', () => {
    configureSharpRuntime({ SHARP_CONCURRENCY: 2, SHARP_CACHE_MEMORY_MB: 100 });

    expect(concurrency).toHaveBeenCalledWith(2);
    expect(cache).toHaveBeenCalledWith({ memory: 100 });
  });
});
