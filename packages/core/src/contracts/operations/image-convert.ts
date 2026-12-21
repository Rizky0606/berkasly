import { z } from 'zod';

export const imageConvertOptionsSchema = z.object({
  format: z.enum(['jpeg', 'png', 'webp']).default('webp'),
  quality: z.int().min(1).max(100).optional()
}).strict();

export type ImageConvertOptions = z.infer<typeof imageConvertOptionsSchema>;
