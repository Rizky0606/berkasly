import { z } from 'zod';

export const pdfToTextOptionsSchema = z.object({ preserveLayout: z.boolean().default(false) }).strict();

export type PdfToTextOptions = z.infer<typeof pdfToTextOptionsSchema>;
