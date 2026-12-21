import { z } from 'zod';

export const pdfCompressOptionsSchema = z.object({
  preset: z.enum(['extreme', 'recommended', 'high', 'custom']).default('recommended'),
  dpi: z.int().min(50).max(300).optional()
}).superRefine((value, context) => {
  if (value.preset === 'custom' && value.dpi === undefined) {
    context.addIssue({ code: 'custom', message: 'DPI wajib diisi untuk preset custom.', path: ['dpi'] });
  }
}).strict();

export type PdfCompressOptions = z.infer<typeof pdfCompressOptionsSchema>;
