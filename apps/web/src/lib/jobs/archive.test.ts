import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import { createArchiveStream, archiveEntryName } from './archive.js';

async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

describe('createArchiveStream', () => {
  it('sanitizes basenames and adds case-insensitive collision suffixes', () => {
    const used = new Set<string>();
    expect(archiveEntryName('../report.pdf', used)).toBe('report.pdf');
    expect(archiveEntryName('nested/REPORT.pdf', used)).toBe('REPORT (2).pdf');
    expect(archiveEntryName('', used)).toBe('file');
  });

  it('streams stored files and writes data descriptors and central directory', async () => {
    const getStream = vi.fn(async (key: string) => Readable.from([Buffer.from(key === 'a' ? 'hello' : 'bye')]));
    const archive = await collect(createArchiveStream(
      [
        { originalName: 'a.txt', storageKey: 'a', sizeBytes: 5 },
        { originalName: 'b.txt', storageKey: 'b', sizeBytes: 3 }
      ],
      { getStream },
      { ZIP_MAX_ENTRIES: 10, ZIP_MAX_TOTAL_MB: 1 }
    ));

    expect(getStream).toHaveBeenNthCalledWith(1, 'a');
    expect(getStream).toHaveBeenNthCalledWith(2, 'b');
    expect(archive.readUInt32LE(0)).toBe(0x04034b50);
    expect(archive.readUInt16LE(6)).toBe(0x0808);
    expect(archive.includes(Buffer.from([0x50, 0x4b, 0x07, 0x08]))).toBe(true);
    expect(archive.readUInt32LE(archive.length - 22)).toBe(0x06054b50);
  });
});
