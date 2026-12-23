import { z } from 'zod';

export const pdfWatermarkPositions = [
  'center', 'top-left', 'top-center', 'top-right', 'middle-left', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right'
] as const;

export const pdfWatermarkOptionsSchema = z.object({
  text: z.string().trim().min(1).max(200).refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), 'Teks watermark tidak valid.'),
  position: z.enum(pdfWatermarkPositions).default('center'),
  opacity: z.number().min(0).max(1).default(0.25),
  rotation: z.number().int().min(-180).max(180).default(0),
  ranges: z.string().min(1).default('all')
}).strict();

export type PdfWatermarkOptions = z.infer<typeof pdfWatermarkOptionsSchema>;
