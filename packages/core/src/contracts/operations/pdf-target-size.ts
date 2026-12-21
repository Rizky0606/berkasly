import { z } from 'zod';

export const pdfTargetSizeOptionsSchema = z.object({
  targetBytes: z.int().min(1),
  minQuality: z.int().min(1).max(85).optional(),
  maxAttempts: z.int().min(1).max(8).default(8)
}).strict();

export type PdfTargetSizeOptions = z.infer<typeof pdfTargetSizeOptionsSchema>;
