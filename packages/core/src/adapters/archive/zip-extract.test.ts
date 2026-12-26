import { deflateRawSync } from 'node:zlib';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../logger.js';
import { ErrorCode } from '../../errors.js';
import { archiveZipExtractAdapter } from './zip-extract.js';

const limits = { maxUploadBytes: 100, maxBatchFiles: 10, maxPdfPages: 10, maxImagePixels: 100, zipMaxEntries: 10, zipMaxRatio: 10, zipMaxTotalBytes: 1000 };
const contextFor = (input: string, workDir: string, sizeBytes: number) => ({ jobId: 'job', workDir, inputs: [{ id: '1', path: input, mime: 'application/zip', sizeBytes, originalName: 'bad.zip' }], options: {}, signal: new AbortController().signal, limits, logger: createLogger({ LOG_LEVEL: 'silent' } as never), progress: async () => undefined });
function zipWithEntry(name: string, data: Buffer, method: 0 | 8, externalAttributes = 0): Buffer {
  const compressed = method === 8 ? deflateRawSync(data) : data;
  const nameBytes = Buffer.from(name);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(method, 10); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(externalAttributes, 38);
  const directory = Buffer.concat([central, nameBytes]); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(local.length + nameBytes.length + compressed.length, 16);
  return Buffer.concat([local, nameBytes, compressed, directory, end]);
}

describe('archive zip extract adapter', () => {
  it('rejects traversal names before writing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-zip-extract-'));
    try {
      const workDir = join(root, 'work'); await mkdir(workDir); const input = join(root, 'bad.zip');
      const zip = zipWithEntry('../escape.txt', Buffer.from('x'), 0);
      await writeFile(input, zip);
      await expect(archiveZipExtractAdapter.run(contextFor(input, workDir, zip.length))).rejects.toMatchObject({ code: ErrorCode.CORRUPT_FILE });
      expect((await readdir(root)).sort()).toEqual(['bad.zip', 'work']);
      await expect(readdir(workDir)).resolves.toEqual([]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('streams a deflated nested file into a flattened output with the original contents', async () => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-zip-extract-'));
    try {
      const contents = Buffer.from('Isi dokumen arsip.');
      const zip = zipWithEntry('folder/catatan.TXT', contents, 8);
      const input = join(root, 'archive.zip');
      await writeFile(input, zip);

      const result = await archiveZipExtractAdapter.run(contextFor(input, join(root, 'work'), zip.length));
      const [output] = result.outputs;
      expect(output).toMatchObject({ suggestedName: 'catatan.TXT', mime: 'text/plain; charset=utf-8' });
      await expect(readFile(output!.path)).resolves.toEqual(contents);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects symlink entries without writing an output', async () => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-zip-extract-'));
    try {
      const workDir = join(root, 'work'); await mkdir(workDir); const input = join(root, 'symlink.zip'); const zip = zipWithEntry('link.txt', Buffer.from('target'), 0, 0xa0000000); await writeFile(input, zip);
      await expect(archiveZipExtractAdapter.run(contextFor(input, workDir, zip.length))).rejects.toMatchObject({ code: ErrorCode.CORRUPT_FILE });
      await expect(readdir(workDir)).resolves.toEqual([]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('rejects entries whose compression ratio exceeds the limit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-zip-extract-'));
    try {
      const workDir = join(root, 'work'); await mkdir(workDir); const input = join(root, 'ratio.zip'); const zip = zipWithEntry('large.txt', Buffer.alloc(1000, 0x61), 8); await writeFile(input, zip);
      await expect(archiveZipExtractAdapter.run(contextFor(input, workDir, zip.length))).rejects.toMatchObject({ code: ErrorCode.FILE_TOO_LARGE });
      await expect(readdir(workDir)).resolves.toEqual([]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
