import { copyFile } from 'node:fs/promises';
import { AppError, ErrorCode } from '../errors.js';
import { basename, join } from 'node:path';
import { z } from 'zod';
const optionsSchema = z.object({}).strict();
export const noopCopyAdapter = {
    id: 'noop.copy',
    operation: 'noop.copy',
    resourceClass: 'light',
    optionsSchema,
    canHandle: (inputs) => inputs.length > 0,
    async run(context) {
        const outputs = [];
        for (const input of context.inputs) {
            if (context.signal.aborted) {
                throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
            }
            const destination = join(context.workDir, `output-${input.id}-${basename(input.path)}`);
            await copyFile(input.path, destination);
            outputs.push({
                path: destination,
                mime: input.mime,
                suggestedName: `copy-${input.originalName}`,
                role: 'OUTPUT'
            });
        }
        return { outputs, warnings: [] };
    }
};
