import { Readable } from 'node:stream';

import { AppError, ErrorCode, maxZipTotalBytes, type BerkaslyConfig, type StorageDriver } from '@berkasly/core';

type ArchiveFile = {
  originalName: string;
  storageKey: string;
  sizeBytes: bigint | number;
};

const UINT32_MAX = 0xffff_ffff;
const UINT16_MAX = 0xffff;
const CRC_TABLE = new Uint32Array(256);
for (let index = 0; index < CRC_TABLE.length; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = (value & 1) === 0 ? value >>> 1 : (value >>> 1) ^ 0xedb88320;
  CRC_TABLE[index] = value >>> 0;
}

function crc32(buffer: Buffer, previous: number): number {
  let crc = previous ^ UINT32_MAX;
  for (const byte of buffer) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ UINT32_MAX) >>> 0;
}

function dosDateTime(date = new Date()): { date: number; time: number } {
  const year = Math.max(1980, date.getFullYear());
  return {
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)
  };
}

export function archiveEntryName(originalName: string, used: Set<string>): string {
  const basename = originalName.replaceAll('\\', '/').split('/').at(-1) ?? '';
  const cleaned = basename.replace(/[\u0000-\u001f\u007f\u0080-\u009f]/gu, '').trim();
  const safe = cleaned.length > 0 && cleaned !== '.' && cleaned !== '..' ? cleaned : 'file';
  const extensionIndex = safe.lastIndexOf('.');
  const stem = extensionIndex > 0 ? safe.slice(0, extensionIndex) : safe;
  const extension = extensionIndex > 0 ? safe.slice(extensionIndex) : '';
  let candidate = safe;
  let suffix = 2;
  while (used.has(candidate.toLocaleLowerCase('en-US'))) candidate = `${stem} (${suffix++})${extension}`;
  used.add(candidate.toLocaleLowerCase('en-US'));
  return candidate;
}

function u32(value: number): Buffer {
  const buffer = Buffer.allocUnsafe(4);
  buffer.writeUInt32LE(value >>> 0, 0);
  return buffer;
}

function localHeader(name: Buffer, date: number, time: number): Buffer {
  const header = Buffer.alloc(30 + name.length);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0x0808, 6); // UTF-8 plus data descriptor; sizes follow after the entry.
  header.writeUInt16LE(0, 8);
  header.writeUInt16LE(time, 10);
  header.writeUInt16LE(date, 12);
  header.writeUInt32LE(0, 14);
  header.writeUInt32LE(0, 18);
  header.writeUInt32LE(0, 22);
  header.writeUInt16LE(name.length, 26);
  header.writeUInt16LE(0, 28);
  name.copy(header, 30);
  return header;
}

function centralHeader(name: Buffer, date: number, time: number, crc: number, size: number, offset: number): Buffer {
  const header = Buffer.alloc(46 + name.length);
  header.writeUInt32LE(0x02014b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(20, 6);
  header.writeUInt16LE(0x0800, 8);
  header.writeUInt16LE(0, 10);
  header.writeUInt16LE(time, 12);
  header.writeUInt16LE(date, 14);
  header.writeUInt32LE(crc, 16);
  header.writeUInt32LE(size, 20);
  header.writeUInt32LE(size, 24);
  header.writeUInt16LE(name.length, 28);
  header.writeUInt16LE(0, 30);
  header.writeUInt16LE(0, 32);
  header.writeUInt16LE(0, 34);
  header.writeUInt16LE(0, 36);
  header.writeUInt32LE(0, 38);
  header.writeUInt32LE(offset, 42);
  name.copy(header, 46);
  return header;
}

function dataDescriptor(crc: number, size: number): Buffer {
  return Buffer.concat([Buffer.from([0x50, 0x4b, 0x07, 0x08]), u32(crc), u32(size), u32(size)]);
}

export function createArchiveStream(
  files: readonly ArchiveFile[],
  storage: Pick<StorageDriver, 'getStream'>,
  config: Pick<BerkaslyConfig, 'ZIP_MAX_ENTRIES' | 'ZIP_MAX_TOTAL_MB'>
): Readable {
  if (files.length > Math.min(config.ZIP_MAX_ENTRIES, UINT16_MAX)) {
    throw new AppError(ErrorCode.TOO_MANY_FILES, 'Jumlah file dalam arsip melebihi batas.');
  }
  const maximum = Math.min(maxZipTotalBytes(config), UINT32_MAX);
  let total = 0;
  for (const file of files) {
    const size = typeof file.sizeBytes === 'bigint' ? Number(file.sizeBytes) : file.sizeBytes;
    if (!Number.isSafeInteger(size) || size < 0 || size > UINT32_MAX || total > maximum - size) {
      throw new AppError(ErrorCode.FILE_TOO_LARGE, 'Ukuran arsip melebihi batas.');
    }
    total += size;
  }

  async function* generate(): AsyncGenerator<Buffer> {
    const used = new Set<string>();
    const central: Buffer[] = [];
    let offset = 0;
    const { date, time } = dosDateTime();
    for (const file of files) {
      const name = archiveEntryName(file.originalName, used);
      const nameBytes = Buffer.from(name, 'utf8');
      if (nameBytes.length > UINT16_MAX) throw new AppError(ErrorCode.VALIDATION_FAILED, 'Nama file terlalu panjang.');
      yield localHeader(nameBytes, date, time);
      const entryOffset = offset;
      offset += 30 + nameBytes.length;
      let crc = 0;
      let size = 0;
      const source = await storage.getStream(file.storageKey);
      for await (const chunk of source) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > UINT32_MAX || offset > UINT32_MAX - buffer.length) throw new AppError(ErrorCode.FILE_TOO_LARGE, 'Ukuran arsip melebihi batas.');
        crc = crc32(buffer, crc);
        offset += buffer.length;
        yield buffer;
      }
      if (size !== Number(file.sizeBytes)) throw new AppError(ErrorCode.OUTPUT_INVALID, 'Ukuran file hasil tidak valid.');
      yield dataDescriptor(crc, size);
      offset += 16;
      central.push(centralHeader(nameBytes, date, time, crc, size, entryOffset));
    }
    const centralOffset = offset;
    if (centralOffset > UINT32_MAX) throw new AppError(ErrorCode.FILE_TOO_LARGE, 'Ukuran arsip melebihi batas.');
    for (const header of central) {
      if (offset > UINT32_MAX - header.length) throw new AppError(ErrorCode.FILE_TOO_LARGE, 'Ukuran arsip melebihi batas.');
      yield header;
      offset += header.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(offset - centralOffset, 12);
    end.writeUInt32LE(centralOffset, 16);
    end.writeUInt16LE(0, 20);
    yield end;
  }
  return Readable.from(generate());
}
