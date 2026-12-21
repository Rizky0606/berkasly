import { z } from 'zod';

const resizeBaseSchema = z.object({
  preserveAspectRatio: z.boolean().default(true),
  fit: z.enum(['inside', 'cover']).default('inside')
}).strict();

const dimensionsSchema = resizeBaseSchema.extend({
  mode: z.literal('dimensions'),
  width: z.int().min(1).optional(),
  height: z.int().min(1).optional()
}).superRefine((value, context) => {
  if (value.width === undefined && value.height === undefined) {
    context.addIssue({ code: 'custom', message: 'Minimal satu dimensi harus diisi.', path: ['width'] });
  }
  if (!value.preserveAspectRatio && (value.width === undefined || value.height === undefined)) {
    context.addIssue({ code: 'custom', message: 'Lebar dan tinggi wajib diisi saat rasio tidak dipertahankan.', path: ['width'] });
  }
});

const percentageSchema = resizeBaseSchema.extend({
  mode: z.literal('percentage'),
  percentage: z.number().min(1).max(1000)
});

export const imageResizeOptionsSchema = z.discriminatedUnion('mode', [dimensionsSchema, percentageSchema]);

export type ImageResizeOptions = z.infer<typeof imageResizeOptionsSchema>;

export interface ImageResizeDimensions {
  width: number;
  height: number;
  requestedWidth: number;
  requestedHeight: number;
  wasUpscale: boolean;
  limitedByPixelCap: boolean;
}

function roundedDimension(value: number): number {
  return Math.max(1, Math.round(value));
}

function capDimensions(width: number, height: number, maxPixels: number): { width: number; height: number; limited: boolean } {
  if (width * height <= maxPixels) return { width, height, limited: false };
  const scale = Math.sqrt(maxPixels / (width * height));
  let cappedWidth = Math.max(1, Math.floor(width * scale));
  let cappedHeight = Math.max(1, Math.floor(height * scale));
  while (cappedWidth * cappedHeight > maxPixels) {
    if (cappedWidth >= cappedHeight && cappedWidth > 1) cappedWidth -= 1;
    else if (cappedHeight > 1) cappedHeight -= 1;
    else break;
  }
  return { width: cappedWidth, height: cappedHeight, limited: true };
}

export function calculateImageResizeDimensions(
  options: ImageResizeOptions,
  sourceWidth: number,
  sourceHeight: number,
  maxPixels: number
): ImageResizeDimensions {
  let requestedWidth: number;
  let requestedHeight: number;

  if (options.mode === 'percentage') {
    const scale = options.percentage / 100;
    requestedWidth = roundedDimension(sourceWidth * scale);
    requestedHeight = roundedDimension(sourceHeight * scale);
  } else if (!options.preserveAspectRatio) {
    requestedWidth = options.width as number;
    requestedHeight = options.height as number;
  } else if (options.width !== undefined && options.height !== undefined) {
    if (options.fit === 'cover') {
      requestedWidth = options.width;
      requestedHeight = options.height;
    } else {
      const scale = Math.min(options.width / sourceWidth, options.height / sourceHeight);
      requestedWidth = roundedDimension(sourceWidth * scale);
      requestedHeight = roundedDimension(sourceHeight * scale);
    }
  } else if (options.width !== undefined) {
    requestedWidth = options.width;
    requestedHeight = roundedDimension(sourceHeight * options.width / sourceWidth);
  } else {
    requestedHeight = options.height as number;
    requestedWidth = roundedDimension(sourceWidth * requestedHeight / sourceHeight);
  }

  const capped = capDimensions(requestedWidth, requestedHeight, maxPixels);
  return {
    width: capped.width,
    height: capped.height,
    requestedWidth,
    requestedHeight,
    wasUpscale: requestedWidth > sourceWidth || requestedHeight > sourceHeight,
    limitedByPixelCap: capped.limited
  };
}
