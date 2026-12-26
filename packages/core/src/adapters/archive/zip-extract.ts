import { createWriteStream } from 'node:fs';
import { mkdir, open, rm, stat, type FileHandle } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';

import { archiveZipExtractOptionsSchema, type ArchiveZipExtractOptions } from '../../contracts/operations/archive-zip-extract.js';
import { AppError, ErrorCode } from '../../errors.js';
import type { Adapter, AdapterContext, AdapterResult, ProcessingLimits } from '../types.js';

const ZIP_MIME = 'application/zip';
const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const LOCAL_HEADER_BYTES = 30;
const CENTRAL_HEADER_BYTES = 46;
const END_RECORD_BYTES = 22;
const MAX_END_SCAN = 65_557;

interface Entry {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  method: number;
  flags: number;
  localOffset: number;
  externalAttributes: number;
}

function cancelled(): AppError {
  return new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
}

function safeName(name: string): string {
  const normalized = name.replaceAll('\\', '/');
  const unsafeName = 'ZIP memiliki nama entri tidak aman.';
  if (normalized.startsWith('/') || /^[A-Za-z]:\//u.test(normalized)
    || normalized.split('/').some((part) => part === '..' || part === '')) {
    throw new AppError(ErrorCode.CORRUPT_FILE, unsafeName);
  }
  const clean = basename(normalized).replace(/[\u0000-\u001f\u007f]/gu, '').trim();
  if (clean.length === 0 || clean === '.' || clean === '..') throw new AppError(ErrorCode.CORRUPT_FILE, unsafeName);
  return Array.from(clean).slice(0, 255).join('');
}

function mimeFor(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return 'application/octet-stream';
  switch (name.slice(dot).toLowerCase()) {
    case '.pdf': return 'application/pdf';
    case '.jpg':
    case '.jpeg': return 'image/jpeg';
    case '.png': return 'image/png';
    case '.webp': return 'image/webp';
    case '.txt': return 'text/plain; charset=utf-8';
    case '.zip': return ZIP_MIME;
    default: return 'application/octet-stream';
  }
}

function uniqueName(name: string, used: Set<string>): string {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  let result = name;
  let index = 2;
  while (used.has(result.toLowerCase())) {
    const suffix = ` (${index})`;
    result = `${stem.slice(0, Math.max(1, 255 - suffix.length - extension.length))}${suffix}${extension}`;
    index += 1;
  }
  used.add(result.toLowerCase());
  return result;
}

async function readExact(handle: FileHandle, target: Buffer, position: number): Promise<void> {
  let offset = 0;
  while (offset < target.length) {
    const { bytesRead } = await handle.read(target, offset, target.length - offset, position + offset);
    if (bytesRead === 0) throw new AppError(ErrorCode.CORRUPT_FILE, 'ZIP memiliki data terpotong.');
    offset += bytesRead;
  }
}

function directoryBounds(tail: Buffer, fileSize: number, maxEntries: number) {
  let end = tail.length - END_RECORD_BYTES;
  const firstPossibleEnd = Math.max(0, tail.length - MAX_END_SCAN);
  while (end >= firstPossibleEnd && tail.readUInt32LE(end) !== END_SIGNATURE) end -= 1;
  if (end < firstPossibleEnd || end + END_RECORD_BYTES + tail.readUInt16LE(end + 20) > tail.length) {
    throw new AppError(ErrorCode.CORRUPT_FILE, 'ZIP rusak atau tidak dapat dibaca.');
  }
  const count = tail.readUInt16LE(end + 10);
  const size = tail.readUInt32LE(end + 12);
  const offset = tail.readUInt32LE(end + 16);
  if (count > maxEntries) throw new AppError(ErrorCode.TOO_MANY_FILES, 'Jumlah entri ZIP melebihi batas.');
  if (count === 0xffff || offset + size > fileSize) {
    throw new AppError(ErrorCode.CORRUPT_FILE, 'ZIP memiliki central directory tidak valid.');
  }
  return { count, offset, end: offset + size };
}

async function readDirectory(path: string, maxEntries: number): Promise<{ entries: Entry[]; directoryOffset: number }> {
  const handle = await open(path, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size <= 0) throw new AppError(ErrorCode.CORRUPT_FILE, 'ZIP rusak atau kosong.');
    const tail = Buffer.alloc(Math.min(info.size, MAX_END_SCAN + END_RECORD_BYTES));
    await readExact(handle, tail, info.size - tail.length);
    const directory = directoryBounds(tail, info.size, maxEntries);
    const header = Buffer.alloc(CENTRAL_HEADER_BYTES);
    const entries: Entry[] = [];
    let offset = directory.offset;
    for (let index = 0; index < directory.count; index += 1) {
      const nameOffset = offset + CENTRAL_HEADER_BYTES;
      if (nameOffset > directory.end) throw new AppError(ErrorCode.CORRUPT_FILE, 'ZIP memiliki entri tidak lengkap.');
      await readExact(handle, header, offset);
      if (header.readUInt32LE(0) !== CENTRAL_SIGNATURE) throw new AppError(ErrorCode.CORRUPT_FILE, 'ZIP memiliki entri tidak valid.');
      const nameLength = header.readUInt16LE(28);
      offset = nameOffset + nameLength + header.readUInt16LE(30) + header.readUInt16LE(32);
      if (offset > directory.end) throw new AppError(ErrorCode.CORRUPT_FILE, 'ZIP memiliki data entri tidak valid.');
      const name = Buffer.alloc(nameLength);
      await readExact(handle, name, nameOffset);
      entries.push({
        name: name.toString('utf8'),
        compressedSize: header.readUInt32LE(20),
        uncompressedSize: header.readUInt32LE(24),
        method: header.readUInt16LE(10),
        flags: header.readUInt16LE(8),
        localOffset: header.readUInt32LE(42),
        externalAttributes: header.readUInt32LE(38)
      });
    }
    if (offset !== directory.end) throw new AppError(ErrorCode.CORRUPT_FILE, 'ZIP memiliki central directory tidak valid.');
    return { entries, directoryOffset: directory.offset };
  } finally {
    await handle.close();
  }
}

function assertSupported(entry: Entry): void {
  const encrypted = (entry.flags & 1) !== 0;
  const directory = (entry.externalAttributes & 0x10) !== 0;
  const symlink = (entry.externalAttributes >>> 28) === 0xa;
  if (encrypted || directory || symlink || (entry.method !== 0 && entry.method !== 8)) {
    throw new AppError(ErrorCode.CORRUPT_FILE, 'ZIP memiliki entri yang tidak didukung.');
  }
}

function checkedTotal(entry: Entry, total: number, limits: ProcessingLimits): number {
  const ratio = entry.compressedSize === 0
    ? (entry.uncompressedSize > 0 ? Infinity : 0)
    : entry.uncompressedSize / entry.compressedSize;
  if (ratio > limits.zipMaxRatio) {
    throw new AppError(ErrorCode.FILE_TOO_LARGE, 'Rasio kompresi ZIP melebihi batas.');
  }
  const nextTotal = total + entry.uncompressedSize;
  if (nextTotal > limits.zipMaxTotalBytes) throw new AppError(ErrorCode.FILE_TOO_LARGE, 'Ukuran hasil ekstraksi melebihi batas.');
  return nextTotal;
}

async function extractEntry(path: string, destination: string, entry: Entry, directoryOffset: number, signal: AbortSignal): Promise<void> {
  const handle = await open(path, 'r');
  try {
    const local = Buffer.alloc(LOCAL_HEADER_BYTES);
    await readExact(handle, local, entry.localOffset);
    if (local.readUInt32LE(0) !== LOCAL_SIGNATURE) throw new AppError(ErrorCode.CORRUPT_FILE, 'ZIP memiliki header entri tidak valid.');
    const start = entry.localOffset + LOCAL_HEADER_BYTES + local.readUInt16LE(26) + local.readUInt16LE(28);
    if (start + entry.compressedSize > directoryOffset) {
      throw new AppError(ErrorCode.CORRUPT_FILE, 'ZIP memiliki data entri di luar file.');
    }
    const source = entry.compressedSize === 0
      ? Readable.from([])
      : handle.createReadStream({ start, end: start + entry.compressedSize - 1 });
    const output = createWriteStream(destination, { mode: 0o600 });
    if (entry.method === 0) await pipeline(source, output, { signal });
    else await pipeline(source, createInflateRaw(), output, { signal });
  } finally {
    await handle.close();
  }
}

export const archiveZipExtractAdapter: Adapter<ArchiveZipExtractOptions> = {
  id: 'archive.zip-extract',
  operation: 'archive.zip_extract',
  resourceClass: 'light',
  optionsSchema: archiveZipExtractOptionsSchema,
  canHandle: (inputs) => inputs.length === 1 && inputs[0]?.mime === ZIP_MIME,
  async run(context: AdapterContext<ArchiveZipExtractOptions>): Promise<AdapterResult> {
    archiveZipExtractOptionsSchema.parse(context.options);
    if (context.signal.aborted) throw cancelled();
    const input = context.inputs[0];
    if (input === undefined || input.mime !== ZIP_MIME) {
      throw new AppError(ErrorCode.TYPE_MISMATCH, 'Format file tidak cocok dengan operasi yang dipilih.');
    }

    const outputs: AdapterResult['outputs'] = [];
    try {
      await mkdir(context.workDir, { recursive: true });
      const { entries, directoryOffset } = await readDirectory(input.path, context.limits.zipMaxEntries);
      const used = new Set<string>();
      let total = 0;
      for (const entry of entries) {
        if (context.signal.aborted) throw cancelled();
        assertSupported(entry);
        const name = uniqueName(safeName(entry.name), used);
        total = checkedTotal(entry, total, context.limits);
        const outputPath = join(context.workDir, `extract-${outputs.length}-${name}`);
        await context.progress('processing', `Mengekstrak ${name}.`);
        await extractEntry(input.path, outputPath, entry, directoryOffset, context.signal);
        const output = await stat(outputPath);
        if (!output.isFile() || output.size !== entry.uncompressedSize) {
          throw new AppError(ErrorCode.OUTPUT_INVALID, 'Hasil ekstraksi tidak valid.');
        }
        outputs.push({ path: outputPath, mime: mimeFor(name), suggestedName: name, role: 'OUTPUT' });
      }
      return { outputs, warnings: [], metrics: { entryCount: entries.length, extractedBytes: total } };
    } catch (cause) {
      await Promise.all(outputs.map(({ path }) => rm(path, { force: true })));
      if (context.signal.aborted || (cause instanceof Error && cause.name === 'AbortError')) throw cancelled();
      if (cause instanceof AppError) throw cause;
      throw new AppError(ErrorCode.CORRUPT_FILE, 'ZIP rusak atau tidak dapat dibaca.');
    }
  }
};
