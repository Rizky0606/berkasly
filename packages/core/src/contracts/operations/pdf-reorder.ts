import { z } from 'zod';

const pageRotationSchema = z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]);
const pageSchema = z.object({
  page: z.number().int().positive(),
  rotation: pageRotationSchema.default(0)
}).strict();

export const pdfReorderOptionsSchema = z.object({
  pages: z.array(pageSchema).min(1).max(100)
}).strict();

export type PdfReorderOptions = z.infer<typeof pdfReorderOptionsSchema>;
