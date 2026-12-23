import { z } from 'zod';

export const pdfProtectOptionsSchema = z.object({
  allowPrinting: z.boolean().default(true),
  allowModifications: z.boolean().default(true),
  allowCopying: z.boolean().default(true)
}).strict();

export const pdfUnlockOptionsSchema = z.object({}).strict();

export const pdfUserPasswordSchema = z.string().min(1).max(127).refine(
  (value) => !/[\r\n\u0000]/u.test(value),
  'Kata sandi tidak valid.'
);

export type PdfProtectOptions = z.infer<typeof pdfProtectOptionsSchema>;
export type PdfUnlockOptions = z.infer<typeof pdfUnlockOptionsSchema>;
