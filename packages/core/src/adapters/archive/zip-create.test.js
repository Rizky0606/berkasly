import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../logger.js';
import { archiveZipCreateAdapter } from './zip-create.js';
describe('archive zip create adapter', () => {
    it('sanitizes duplicate names and writes a zip output', async () => {
        const root = await mkdtemp(join(tmpdir(), 'berkasly-zip-create-'));
        try {
            const workDir = join(root, 'work');
            await mkdir(workDir);
            const first = join(root, 'first');
            const second = join(root, 'second');
            await writeFile(first, 'one');
            await writeFile(second, 'two');
            const result = await archiveZipCreateAdapter.run({ jobId: 'job', workDir, inputs: [{ id: '1', path: first, mime: 'text/plain', sizeBytes: 3, originalName: '../same.txt' }, { id: '2', path: second, mime: 'text/plain', sizeBytes: 3, originalName: 'same.txt' }], options: {}, signal: new AbortController().signal, limits: { maxUploadBytes: 100, maxBatchFiles: 10, maxPdfPages: 10, maxImagePixels: 100, zipMaxEntries: 10, zipMaxRatio: 100, zipMaxTotalBytes: 1000 }, logger: createLogger({ LOG_LEVEL: 'silent' }), progress: async () => undefined });
            expect(result.outputs).toHaveLength(1);
            const zip = await readFile(result.outputs[0]?.path ?? '');
            expect(zip.includes(Buffer.from('same.txt'))).toBe(true);
            expect(zip.includes(Buffer.from('same (2).txt'))).toBe(true);
        }
        finally {
            await rm(root, { recursive: true, force: true });
        }
    });
});
