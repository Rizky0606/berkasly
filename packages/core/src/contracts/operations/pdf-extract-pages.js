import { z } from 'zod';
export const pdfExtractPagesOptionsSchema = z.object({
    ranges: z.string().min(1)
}).strict();
