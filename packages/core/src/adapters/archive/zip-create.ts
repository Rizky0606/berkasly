import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform, Writable } from 'node:stream';
import { createDeflateRaw } from 'node:zlib';

import { archiveZipCreateOptionsSchema, type ArchiveZipCreateOptions } from '../../contracts/operations/archive-zip-create.js';
import { AppError, ErrorCode } from '../../errors.js';
import type { Adapter, AdapterContext, AdapterInputFile, AdapterResult } from '../types.js';

const ZIP_MIME = 'application/zip';
const MAX_NAME = 255;
const CRC_TABLE = (() => { const table = new Uint32Array(256); for (let i = 0; i < 256; i += 1) { let value = i; for (let j = 0; j < 8; j += 1) value = (value & 1) === 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1; table[i] = value >>> 0; } return table; })();
const u16 = (value: number): Buffer => { const result = Buffer.allocUnsafe(2); result.writeUInt16LE(value, 0); return result; };
const u32 = (value: number): Buffer => { const result = Buffer.allocUnsafe(4); result.writeUInt32LE(value >>> 0, 0); return result; };
const crcUpdate = (crc: number, chunk: Buffer): number => { let value = crc; for (const byte of chunk) value = (value >>> 8) ^ (CRC_TABLE[(value ^ byte) & 0xff] as number); return value; };
function cleanName(name: string): string { const clean = basename(name).replace(/[\u0000-\u001f\u007f]/gu, '').trim(); return Array.from(clean || 'file').slice(0, MAX_NAME).join(''); }
function uniqueNames(inputs: readonly AdapterInputFile[]): string[] { const used = new Set<string>(); return inputs.map((input) => { const clean = cleanName(input.originalName); const extension = extname(clean); const stem = clean.slice(0, Math.max(0, clean.length - extension.length)); let candidate = clean; let n = 2; while (used.has(candidate.toLowerCase())) { const suffix = ` (${n})`; candidate = `${Array.from(stem).slice(0, Math.max(1, MAX_NAME - suffix.length - extension.length)).join('')}${suffix}${extension}`; n += 1; } used.add(candidate.toLowerCase()); return candidate; }); }
async function writeChunk(stream: Writable, chunk: Buffer): Promise<void> { if (stream.write(chunk)) return; await new Promise<void>((resolve, reject) => { stream.once('drain', resolve); stream.once('error', reject); }); }
function cancelled(): AppError { return new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.'); }
function invalid(): AppError { return new AppError(ErrorCode.OUTPUT_INVALID, 'Output hasil proses tidak valid.'); }

export const archiveZipCreateAdapter: Adapter<ArchiveZipCreateOptions> = {
  id: 'archive.zip-create', operation: 'archive.zip_create', resourceClass: 'light', optionsSchema: archiveZipCreateOptionsSchema,
  canHandle: (inputs) => inputs.length > 0 && inputs.every((input) => input.sizeBytes >= 0),
  async run(context: AdapterContext<ArchiveZipCreateOptions>): Promise<AdapterResult> {
    archiveZipCreateOptionsSchema.parse(context.options);
    if (context.signal.aborted) throw cancelled();
    if (context.inputs.length === 0) throw new AppError(ErrorCode.TOO_MANY_FILES, 'Jumlah file input tidak valid.');
    const outputPath = join(context.workDir, 'archive.zip');
    const names = uniqueNames(context.inputs);
    const entries: Array<{ name: string; crc: number; compressed: number; size: number; offset: number; method: number }> = [];
    let stream: ReturnType<typeof createWriteStream> | undefined;
    try {
      await mkdir(context.workDir, { recursive: true });
      stream = createWriteStream(outputPath, { mode: 0o600 });
      await new Promise<void>((resolve, reject) => { stream?.once('open', () => resolve()); stream?.once('error', reject); });
      let offset = 0;
      for (let index = 0; index < context.inputs.length; index += 1) {
        const input = context.inputs[index]; const name = names[index] ?? 'file';
        if (input === undefined || context.signal.aborted) throw cancelled();
        await context.progress('processing', `Mengarsipkan ${name}.`);
        const nameBytes = Buffer.from(name, 'utf8'); const localOffset = offset;
        const local = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), u16(20), u16(0x08), u16((context.options.level ?? 6) === 0 ? 0 : 8), u16(0), u16(0), u32(0), u32(0), u32(0), u16(nameBytes.length), u16(0), nameBytes]);
        await writeChunk(stream, local); offset += local.length;
        let crc = 0xffffffff; let size = 0; let compressed = 0;
        const account = new Transform({ transform(chunk: Buffer, _encoding, callback) { crc = crcUpdate(crc, chunk); size += chunk.length; callback(null, chunk); } });
        const sink = new Writable({ write(chunk: Buffer, _encoding, callback) { compressed += chunk.length; offset += chunk.length; void writeChunk(stream as Writable, chunk).then(() => callback(), callback); } });
        const source = createReadStream(input.path);
        if ((context.options.level ?? 6) === 0) await pipeline(source, account, sink, { signal: context.signal });
        else await pipeline(source, account, createDeflateRaw({ level: context.options.level ?? 6 }), sink, { signal: context.signal });
        crc = (crc ^ 0xffffffff) >>> 0;
        const descriptor = Buffer.concat([Buffer.from([0x50, 0x4b, 0x07, 0x08]), u32(crc), u32(compressed), u32(size)]);
        await writeChunk(stream, descriptor); offset += descriptor.length;
        entries.push({ name, crc, compressed, size, offset: localOffset, method: (context.options.level ?? 6) === 0 ? 0 : 8 });
      }
      const centralOffset = offset;
      for (const entry of entries) { const nameBytes = Buffer.from(entry.name, 'utf8'); const central = Buffer.concat([Buffer.from([0x50, 0x4b, 0x01, 0x02]), u16(20), u16(20), u16(0x08), u16(entry.method), u16(0), u16(0), u32(entry.crc), u32(entry.compressed), u32(entry.size), u16(nameBytes.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(entry.offset), nameBytes]); await writeChunk(stream, central); offset += central.length; }
      const end = Buffer.concat([Buffer.from([0x50, 0x4b, 0x05, 0x06]), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(offset - centralOffset), u32(centralOffset), u16(0)]); await writeChunk(stream, end); offset += end.length;
      await new Promise<void>((resolve, reject) => { stream?.once('close', resolve); stream?.once('error', reject); stream?.end(); });
      const outputStat = await stat(outputPath); if (!outputStat.isFile() || outputStat.size <= 0) throw invalid();
      return { outputs: [{ path: outputPath, mime: ZIP_MIME, suggestedName: 'archive.zip', role: 'OUTPUT' }], warnings: [], metrics: { inputCount: entries.length, outputBytes: outputStat.size } };
    } catch (cause) {
      stream?.destroy(); await rm(outputPath, { force: true }).catch(() => undefined);
      if (context.signal.aborted || (cause instanceof Error && cause.name === 'AbortError')) throw cancelled();
      if (cause instanceof AppError) throw cause;
      throw new AppError(ErrorCode.OUTPUT_INVALID, 'ZIP tidak dapat dibuat.', { cause });
    }
  }
};
