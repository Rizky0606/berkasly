import { z } from 'zod';

export const archiveZipCreateOptionsSchema = z.object({
  level: z.coerce.number().int().min(0).max(9).optional()
}).strict();

export type ArchiveZipCreateOptions = z.infer<typeof archiveZipCreateOptionsSchema>;
