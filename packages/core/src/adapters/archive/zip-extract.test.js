import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../logger.js';
import { ErrorCode } from '../../errors.js';
import { archiveZipExtractAdapter } from './zip-extract.js';
describe('archive zip extract adapter', () => {
    it('rejects traversal names before writing', async () => {
        const root = await mkdtemp(join(tmpdir(), 'berkasly-zip-extract-'));
        try {
            const workDir = join(root, 'work');
            await mkdir(workDir);
            const input = join(root, 'bad.zip');
            const name = Buffer.from('../escape.txt');
            const data = Buffer.from('x');
            const local = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.from([20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, name.length, 0, 0, 0]), name, data]);
            await writeFile(input, local);
            await expect(archiveZipExtractAdapter.run({ jobId: 'job', workDir, inputs: [{ id: '1', path: input, mime: 'application/zip', sizeBytes: local.length, originalName: 'bad.zip' }], options: {}, signal: new AbortController().signal, limits: { maxUploadBytes: 100, maxBatchFiles: 10, maxPdfPages: 10, maxImagePixels: 100, zipMaxEntries: 10, zipMaxRatio: 100, zipMaxTotalBytes: 1000 }, logger: createLogger({ LOG_LEVEL: 'silent' }), progress: async () => undefined })).rejects.toMatchObject({ code: ErrorCode.CORRUPT_FILE });
        }
        finally {
            await rm(root, { recursive: true, force: true });
        }
    });
});
