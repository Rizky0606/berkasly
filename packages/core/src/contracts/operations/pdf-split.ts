import { z } from 'zod';

const commonMode = z.object({ mode: z.literal('each_page') }).strict();

export const pdfSplitOptionsSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('ranges'),
    ranges: z.string().min(1),
    n: z.never().optional()
  }).strict(),
  z.object({
    mode: z.literal('every_n'),
    n: z.number().int().positive(),
    ranges: z.never().optional()
  }).strict(),
  commonMode
]);

export type PdfSplitOptions = z.infer<typeof pdfSplitOptionsSchema>;
