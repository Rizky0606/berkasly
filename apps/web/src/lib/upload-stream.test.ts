import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { LocalStorageDriver } from '@berkasly/core';

import { parseUploadStream } from './upload-stream.js';

function largeOdtArchive(paddingSize = 2 * 1024 * 1024): Buffer {
  const mimeType = Buffer.from('application/vnd.oasis.opendocument.text');
  const name = Buffer.from('mimetype');
  const local = Buffer.alloc(30 + name.byteLength + mimeType.byteLength);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(mimeType.byteLength, 18);
  local.writeUInt32LE(mimeType.byteLength, 22);
  local.writeUInt16LE(name.byteLength, 26);
  name.copy(local, 30);
  mimeType.copy(local, 30 + name.byteLength);

  const padding = Buffer.alloc(paddingSize);
  const paddingName = Buffer.from('content.xml');
  const paddingLocal = Buffer.alloc(30 + paddingName.byteLength + padding.byteLength);
  paddingLocal.writeUInt32LE(0x04034b50, 0);
  paddingLocal.writeUInt16LE(20, 4);
  paddingLocal.writeUInt32LE(padding.byteLength, 18);
  paddingLocal.writeUInt32LE(padding.byteLength, 22);
  paddingLocal.writeUInt16LE(paddingName.byteLength, 26);
  paddingName.copy(paddingLocal, 30);
  padding.copy(paddingLocal, 30 + paddingName.byteLength);

  const entry = Buffer.alloc(46 + name.byteLength);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(20, 4);
  entry.writeUInt16LE(20, 6);
  entry.writeUInt32LE(mimeType.byteLength, 20);
  entry.writeUInt32LE(mimeType.byteLength, 24);
  entry.writeUInt16LE(name.byteLength, 28);
  name.copy(entry, 46);
  const paddingEntry = Buffer.alloc(46 + paddingName.byteLength);
  paddingEntry.writeUInt32LE(0x02014b50, 0);
  paddingEntry.writeUInt16LE(20, 4);
  paddingEntry.writeUInt16LE(20, 6);
  paddingEntry.writeUInt32LE(padding.byteLength, 20);
  paddingEntry.writeUInt32LE(padding.byteLength, 24);
  paddingEntry.writeUInt16LE(paddingName.byteLength, 28);
  paddingEntry.writeUInt32LE(local.byteLength, 42);
  paddingName.copy(paddingEntry, 46);

  const central = Buffer.concat([entry, paddingEntry]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(2, 8);
  end.writeUInt16LE(2, 10);
  end.writeUInt32LE(central.byteLength, 12);
  end.writeUInt32LE(local.byteLength + paddingLocal.byteLength, 16);
  return Buffer.concat([local, paddingLocal, central, end]);
}
function multipart(parts: Array<{ name: string; filename: string; body: Buffer }>): Request {
  const boundary = `----berkasly-${Math.random().toString(16).slice(2)}`;
  const chunks: Buffer[] = [];
  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`));
    chunks.push(part.body, Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return new Request('https://berkasly.example.test/api/files', {
    method: 'POST',
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat(chunks)
  });
}

describe('parseUploadStream', () => {
  it('detects ODT when its ZIP directory is beyond the magic prefix limit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-upload-'));
    try {
      const [part] = await parseUploadStream(multipart([{ name: 'files', filename: 'laporan.odt', body: largeOdtArchive() }]), {
        maxBytes: 3 * 1024 * 1024,
        maxFiles: 1,
        storage: new LocalStorageDriver(root)
      });
      expect(part?.mime).toBe('application/vnd.oasis.opendocument.text');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('detects ODT when its central directory straddles the magic prefix limit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-upload-'));
    const localHeadersSize = 30 + Buffer.byteLength('mimetype') + Buffer.byteLength('application/vnd.oasis.opendocument.text')
      + 30 + Buffer.byteLength('content.xml');
    try {
      const [part] = await parseUploadStream(multipart([{
        name: 'files', filename: 'laporan.odt',
        body: largeOdtArchive(2 * 1024 * 1024 - localHeadersSize - 1)
      }]), {
        maxBytes: 3 * 1024 * 1024,
        maxFiles: 1,
        storage: new LocalStorageDriver(root)
      });
      expect(part?.mime).toBe('application/vnd.oasis.opendocument.text');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('detects content and keeps a Unicode 300-character name as metadata', async () => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-upload-'));
    try {
      const storage = new LocalStorageDriver(root);
      const originalName = `${'é'.repeat(296)}.pdf`;
      const [part] = await parseUploadStream(multipart([{ name: 'files', filename: originalName, body: Buffer.from('%PDF-1.7\n') }]), {
        maxBytes: 100,
        maxFiles: 2,
        storage
      });
      expect(part?.originalName).toBe(originalName);
      expect(part?.mime).toBe('application/pdf');
      expect(part?.storageKey).toMatch(/^inputs\/\d{4}\/\d{2}\/[0-9a-f-]+$/u);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects executable bytes uploaded with a PDF extension before retaining storage', async () => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-upload-'));
    try {
      await expect(parseUploadStream(multipart([{ name: 'files', filename: 'evil.pdf', body: Buffer.from('MZ\\x90\\x00not a PDF', 'latin1') }]), {
        maxBytes: 100,
        maxFiles: 1,
        storage: new LocalStorageDriver(root)
      })).rejects.toMatchObject({ code: 'UNSUPPORTED_TYPE' });
      expect(await readdir(root, { recursive: true })).not.toContain('evil.pdf');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects a zero-byte upload and removes its temporary storage', async () => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-upload-'));
    try {
      await expect(parseUploadStream(multipart([{ name: 'files', filename: 'empty.pdf', body: Buffer.alloc(0) }]), {
        maxBytes: 100,
        maxFiles: 1,
        storage: new LocalStorageDriver(root)
      })).rejects.toMatchObject({ code: 'CORRUPT_FILE' });
      const entries = await readdir(root, { recursive: true, withFileTypes: true });
      expect(entries.some((entry) => entry.isFile())).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('removes a partial file after a streaming size failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-upload-'));
    try {
      const storage = new LocalStorageDriver(root);
      await expect(parseUploadStream(multipart([{ name: 'files', filename: 'large.pdf', body: Buffer.from('%PDF-1.7\n12345') }]), {
        maxBytes: 5,
        maxFiles: 1,
        storage
      })).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
      expect(await readdir(root, { recursive: true })).not.toContain('large.pdf');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects a request over the batch file limit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-upload-'));
    try {
      await expect(parseUploadStream(multipart([
        { name: 'files', filename: 'a.pdf', body: Buffer.from('%PDF-a') },
        { name: 'files', filename: 'b.pdf', body: Buffer.from('%PDF-b') }
      ]), { maxBytes: 100, maxFiles: 1, storage: new LocalStorageDriver(root) })).rejects.toMatchObject({ code: 'TOO_MANY_FILES' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
