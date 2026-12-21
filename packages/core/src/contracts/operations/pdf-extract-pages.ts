import { z } from 'zod';

export const pdfExtractPagesOptionsSchema = z.object({
  ranges: z.string().min(1)
}).strict();

export type PdfExtractPagesOptions = z.infer<typeof pdfExtractPagesOptionsSchema>;
