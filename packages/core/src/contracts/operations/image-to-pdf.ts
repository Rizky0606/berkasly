import { z } from 'zod';

export const imageToPdfOptionsSchema = z.object({
  pageSize: z.enum(['A4', 'Letter', 'image']).default('A4'),
  margin: z.int().min(0).max(1000).default(0)
}).strict();

export type ImageToPdfOptions = z.infer<typeof imageToPdfOptionsSchema>;
