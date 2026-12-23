import { z } from 'zod';

export const pdfToDocxOptionsSchema = z.object({}).strict();
export type PdfToDocxOptions = z.infer<typeof pdfToDocxOptionsSchema>;
