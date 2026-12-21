import sharp from 'sharp';

export interface SharpRuntimeConfig {
  SHARP_CONCURRENCY: number;
  SHARP_CACHE_MEMORY_MB: number;
}

/** Configure libvips once per worker process to keep image batches within the 3 GB budget. */
export function configureSharpRuntime(config: SharpRuntimeConfig): void {
  sharp.concurrency(config.SHARP_CONCURRENCY);
  sharp.cache({ memory: config.SHARP_CACHE_MEMORY_MB });
}
