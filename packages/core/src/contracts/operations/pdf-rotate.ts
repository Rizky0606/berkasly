import { z } from 'zod';

export const pdfRotateOptionsSchema = z.object({
  angle: z.union([z.literal(90), z.literal(180), z.literal(270)]),
  ranges: z.string().min(1).default('all')
}).strict();

export type PdfRotateOptions = z.infer<typeof pdfRotateOptionsSchema>;
