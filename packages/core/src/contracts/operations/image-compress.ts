import { z } from 'zod';

export const imageCompressOptionsSchema = z.object({
  format: z.enum(['jpeg', 'png', 'webp']).default('webp'),
  quality: z.int().min(1).max(100).optional(),
  pngMode: z.enum(['palette', 'lossless']).default('lossless')
}).strict();

export type ImageCompressOptions = z.infer<typeof imageCompressOptionsSchema>;
