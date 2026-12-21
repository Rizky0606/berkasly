import { z } from 'zod';

export const imageStripMetadataOptionsSchema = z.object({}).strict();
export type ImageStripMetadataOptions = z.infer<typeof imageStripMetadataOptionsSchema>;
