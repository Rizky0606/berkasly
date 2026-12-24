import { z } from 'zod';

export const MAX_SVG_INPUT_BYTES = 2 * 1024 * 1024;
export const MAX_SVG_RASTER_EDGE = 10_000;

export const svgToRasterOptionsSchema = z.object({
  format: z.enum(['png', 'webp']).default('png')
}).strict();

export type SvgToRasterOptions = z.infer<typeof svgToRasterOptionsSchema>;
