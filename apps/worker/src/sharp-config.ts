import sharp from 'sharp';

import { probeSharpAvifCodec } from '@berkasly/core';

export interface SharpRuntimeConfig {
  SHARP_CONCURRENCY: number;
  SHARP_CACHE_MEMORY_MB: number;
}

export async function probeAvifCapability(
  enabled: boolean,
  architecture: string,
  probe: () => Promise<boolean> = probeSharpAvifCodec
): Promise<boolean> {
  if (!enabled || architecture !== 'arm64') return false;
  try {
    return await probe();
  } catch {
    return false;
  }
}

export function startAvifCapabilityHeartbeat(
  publish: (enabled: boolean) => Promise<void>,
  enabled: boolean,
  onError: (error: unknown) => void,
  intervalMs = 20_000
): { close(): void } {
  const heartbeat = (): void => {
    void publish(enabled).catch(onError);
  };
  const timer = setInterval(heartbeat, intervalMs);
  timer.unref();
  return { close: () => clearInterval(timer) };
}

/** Configure libvips once per worker process to keep image batches within the 3 GB budget. */
export function configureSharpRuntime(config: SharpRuntimeConfig): void {
  sharp.concurrency(config.SHARP_CONCURRENCY);
  sharp.cache({ memory: config.SHARP_CACHE_MEMORY_MB });
}
