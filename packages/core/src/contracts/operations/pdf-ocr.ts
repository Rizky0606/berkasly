import { z } from 'zod';

export const pdfOcrOptionsSchema = z.object({
  language: z.enum(['ind', 'eng', 'ind+eng']).default('ind+eng')
}).strict();

export type PdfOcrOptions = z.infer<typeof pdfOcrOptionsSchema>;
