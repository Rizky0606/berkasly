import { z } from 'zod';

export const pdfToImagesOptionsSchema = z.object({
  format: z.enum(['png', 'jpeg']),
  dpi: z.int().min(72).max(300).default(150),
  ranges: z.string().min(1).optional()
}).strict();

export type PdfToImagesOptions = z.infer<typeof pdfToImagesOptionsSchema>;
