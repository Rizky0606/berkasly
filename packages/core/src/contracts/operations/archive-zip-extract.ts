import { z } from 'zod';

export const archiveZipExtractOptionsSchema = z.object({}).strict();

export type ArchiveZipExtractOptions = z.infer<typeof archiveZipExtractOptionsSchema>;
