import { z } from 'zod';

export const pdfToXlsxOptionsSchema = z.object({}).strict();
export type PdfToXlsxOptions = z.infer<typeof pdfToXlsxOptionsSchema>;
