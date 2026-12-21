import { z } from 'zod';

export const targetSizeOptionsSchema = z.object({
  targetBytes: z.int().min(1),
  minQuality: z.int().min(1).max(85).default(40),

  maxAttempts: z.int().min(1).max(8).default(8)
}).strict();

export type TargetSizeOptions = z.infer<typeof targetSizeOptionsSchema>;
