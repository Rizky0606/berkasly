import { z } from 'zod';

export const pdfMergeOptionsSchema = z.object({}).strict();

export type PdfMergeOptions = z.infer<typeof pdfMergeOptionsSchema>;
