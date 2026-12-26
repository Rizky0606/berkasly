import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { buffer as readBuffer } from 'node:stream/consumers';

import {
  AdapterRegistry,
  AppError,
  archiveZipExtractAdapter,
  createLogger,
  ERROR_MESSAGES,
  ErrorCode,
  LocalStorageDriver,
  MAX_MAGIC_SCAN_BYTES,
  svgToRasterAdapter,
  createGotenbergDocToPdfAdapter,
  createGhostscriptPdfTargetSizeAdapter,
  createQpdfPdfMergeAdapter,
  createQpdfPdfSplitAdapter,
  createQpdfPdfExtractPagesAdapter,
  createQpdfPdfRotateAdapter,
  createPdfWatermarkAdapter,
  createQpdfPdfReorderAdapter,
  createPopplerPdfToImagesAdapter,
  createPdfOcrAdapter,
  createSharpImageCompressAdapter,
  createSharpImageConvertAdapter,
  createSharpImageResizeAdapter,
  createSharpImageStripMetadataAdapter,
  createSharpTargetSizeAdapter,
  noopCopyAdapter,
  type Adapter,
  type AdapterContext,
  type AdapterResult,
  type ProcessingLimits,
  type SafeExecOptions,
  type SafeExecResult,
  imageToPdfAdapter,
  type ImageConvertExecutor,
  type PdfCompressExecutor
} from '@berkasly/core';
import { FileRole, JobStatus } from '@berkasly/db';
import sharp from 'sharp';
import { createPopplerPdfToTextAdapter } from '../../../packages/core/src/adapters/poppler/pdf-to-text.js';
import { describe, expect, it, vi } from 'vitest';

import { processJob, type ProcessorDependencies } from './processor.js';
import { Semaphore } from './semaphore.js';
import type { PdfExecutor } from './verify/pdf.js';
import { DOCX_MIME, XLSX_MIME } from './verify/ooxml.js';

function thumbnailExecutor(): PdfExecutor {
  return async (_command, args) => {
    const prefix = args?.at(-1);
    if (prefix === undefined) throw new Error('missing thumbnail prefix');
    await sharp({
      create: { width: 2, height: 2, channels: 4, background: { r: 220, g: 220, b: 220, alpha: 1 } }
    }).png().toFile(`${prefix}.png`);
    return { stdout: '', stderr: '', exitCode: 0, signal: null };
  };
}

interface TestState {
  job: Record<string, unknown>;
  outputs: Array<Record<string, unknown>>;
}

interface TestFixture {
  dependencies: ProcessorDependencies;
  storage: LocalStorageDriver;
  state: TestState;
  jobId: string;
  workDir: string;
  sourceKey: string;
  cleanup(): Promise<void>;
}

function createDatabase(state: TestState): ProcessorDependencies['database'] {
  return {
    user: {
      findUnique: async () => ({ retentionOutputHours: state.job.retentionOutputHours ?? null })
    },
    job: {
      findUnique: async (args: unknown) => {
        const query = args as { include?: unknown };
        return query.include === undefined ? { status: state.job.status } : state.job;
      },
      updateMany: async (args: unknown) => {
        const query = args as { where: Record<string, unknown>; data: Record<string, unknown> };
        for (const [key, value] of Object.entries(query.where)) {
          if (key !== 'id' && state.job[key] !== value) return { count: 0 };
        }
        for (const [key, value] of Object.entries(query.data)) {
          if (key === 'attempts' && typeof value === 'object' && value !== null && 'increment' in value) {
            state.job.attempts = Number(state.job.attempts ?? 0) + Number((value as { increment: number }).increment);
          } else {
            state.job[key] = value;
          }
        }
        return { count: 1 };
      }
    },
    storedFile: {
      create: async (args: unknown) => {
        const data = (args as { data: Record<string, unknown> }).data;
        state.outputs.push(data);
        return data;
      },
      delete: async (args: unknown) => {
        const id = (args as { where: { id: string } }).where.id;
        state.outputs = state.outputs.filter((output) => output.id !== id);
        return {};
      }
    }
  } as unknown as ProcessorDependencies['database'];
}

function makeAdapter(run: Adapter<Record<string, never>>['run'], operation = 'noop.copy', resourceClass: Adapter['resourceClass'] = 'light'): Adapter<Record<string, never>> {
  return {
    id: randomUUID(),
    operation,
    resourceClass,
    optionsSchema: noopCopyAdapter.optionsSchema,
    canHandle: (inputs) => inputs.length > 0,
    run
  };
}

async function makeFixture(
  adapter: Adapter = noopCopyAdapter,
  fixtureOptions: { operation?: string; fixtureName?: string; fixtureBytes?: Buffer; originalName?: string; mime?: string; timeoutImageSeconds?: number; storageMaxBytes?: number; maxUploadMb?: number } = {}
): Promise<{
  dependencies: ProcessorDependencies;
  storage: LocalStorageDriver;
  state: TestState;
  jobId: string;
  workDir: string;
  sourceKey: string;
  cleanup(): Promise<void>;
}> {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-worker-'));
  const storageRoot = join(root, 'storage');
  const workDir = join(root, 'work');
  const storage = new LocalStorageDriver(storageRoot);
  const jobId = randomUUID();
  const userId = randomUUID();
  const fileId = randomUUID();
  const sourceKey = `inputs/2026/01/${fileId}`;
  const fixtureBytes = fixtureOptions.fixtureBytes ?? await readFile(new URL(`../../../tests/fixtures/${fixtureOptions.fixtureName ?? 'noop-copy.txt'}`, import.meta.url));
  await storage.put(sourceKey, Readable.from([fixtureBytes]), { maxBytes: fixtureOptions.storageMaxBytes ?? 1_000_000 });
  const state: TestState = {
    job: {
      id: jobId,
      userId,
      operation: fixtureOptions.operation ?? 'noop.copy',
      status: JobStatus.QUEUED,
      options: {},
      inputs: [{
        fileId,
        position: 0,
        file: {
          id: fileId,
          userId,
          role: FileRole.ORIGINAL,
          originalName: fixtureOptions.originalName ?? 'fixture.txt',
          storageKey: sourceKey,
          mime: fixtureOptions.mime ?? 'text/plain; charset=utf-8',
          sizeBytes: BigInt(fixtureBytes.byteLength),
          expiresAt: null,
          deletedAt: null
        }
      }]
    },
    outputs: []
  };
  const config = {
    WORK_DIR: workDir,
    MAX_UPLOAD_MB: fixtureOptions.maxUploadMb ?? 1,
    MAX_BATCH_FILES: 10,
    MAX_PDF_PAGES: 10,
    MAX_IMAGE_MEGAPIXELS: 10,
    ZIP_MAX_ENTRIES: 10,
    ZIP_MAX_RATIO: 10,
    ZIP_MAX_TOTAL_MB: 10,
    OUTPUT_TTL_HOURS: 24,
    TIMEOUT_DOC_TO_PDF_S: 2,
    TIMEOUT_PDF_COMPRESS_S: 2,
    TIMEOUT_IMAGE_S: fixtureOptions.timeoutImageSeconds ?? 2,
    TIMEOUT_PDF_TO_IMAGES_S: 2,
    TIMEOUT_PDF_OCR_S: 600,
    TIMEOUT_PDF_TO_OFFICE_S: 600,
    TIMEOUT_TARGET_SIZE_S: 2
  } as ProcessorDependencies['config'];
  const dependencies: ProcessorDependencies = {
    database: createDatabase(state),
    storage,
    registry: new AdapterRegistry(),
    heavySemaphore: new Semaphore(1),
    logger: createLogger({ LOG_LEVEL: 'silent' }),
    config,
    previewExecutor: thumbnailExecutor(),
    getSecret: async () => null
  };
  dependencies.registry.register(adapter);
  return {
    dependencies,
    storage,
    state,
    jobId,
    workDir: join(workDir, jobId),
    sourceKey,
    cleanup: async () => {
      await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }).catch(() => undefined);
    }
  };
}

async function makeBatchFixture(
  adapter: Adapter,
  additionalInputs: readonly { fixtureName?: string; originalName: string; mime?: string }[]
): Promise<TestFixture> {
  const fixture = await makeFixture(adapter);
  const job = fixture.state.job as { inputs: Array<{ fileId: string; position: number; file: Record<string, unknown> }> };
  const userId = String(fixture.state.job.userId);
  for (let position = 1; position <= additionalInputs.length; position += 1) {
    const definition = additionalInputs[position - 1];
    if (definition === undefined) continue;
    const fileId = randomUUID();
    const sourceKey = `inputs/2026/01/${fileId}`;
    const bytes = await readFile(new URL(`../../../tests/fixtures/${definition.fixtureName ?? 'noop-copy.txt'}`, import.meta.url));
    await fixture.storage.put(sourceKey, Readable.from([bytes]), { maxBytes: 1_000_000 });
    job.inputs.push({
      fileId,
      position,
      file: {
        id: fileId,
        userId,
        role: FileRole.ORIGINAL,
        originalName: definition.originalName,
        storageKey: sourceKey,
        mime: definition.mime ?? 'text/plain; charset=utf-8',
        sizeBytes: BigInt(bytes.byteLength),
        expiresAt: null,
        deletedAt: null
      }
    });
  }
  return fixture;
}
async function isPresent(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zipPackage(entries: readonly { name: string; contents: string | Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let localOffset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const contents = typeof entry.contents === 'string' ? Buffer.from(entry.contents, 'utf8') : entry.contents;
    const crc = crc32(contents);
    const local = Buffer.alloc(30 + name.length + contents.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(contents.length, 18);
    local.writeUInt32LE(contents.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    contents.copy(local, 30 + name.length);
    locals.push(local);

    const record = Buffer.alloc(46 + name.length);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(contents.length, 20);
    record.writeUInt32LE(contents.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(localOffset, 42);
    name.copy(record, 46);
    central.push(record);
    localOffset += local.length;
  }
  const directory = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(directory.length, 12);
  eocd.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...locals, directory, eocd]);
}

function docxPackage(): Buffer {
  return zipPackage([
    { name: '[Content_Types].xml', contents: '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' },
    { name: 'word/document.xml', contents: '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl></w:tbl><w:tbl></w:tbl></w:body></w:document>' }
  ]);
}

function openDocumentPackage(mime: string, contentSize = 64): Buffer {
  return zipPackage([
    { name: 'mimetype', contents: mime },
    { name: 'content.xml', contents: 'x'.repeat(contentSize) }
  ]);
}

function largeOdtPackage(): Buffer {
  const mime = 'application/vnd.oasis.opendocument.text';
  const localHeadersSize = 30 + Buffer.byteLength('mimetype') + Buffer.byteLength(mime)
    + 30 + Buffer.byteLength('content.xml');
  return openDocumentPackage(mime, MAX_MAGIC_SCAN_BYTES - localHeadersSize - 1);
}

function xlsxPackage(): Buffer {
  return zipPackage([
    { name: '[Content_Types].xml', contents: '<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
    { name: 'xl/workbook.xml', contents: '<workbook><sheets><sheet name="Table1" sheetId="1"/><sheet name="Table2" sheetId="2"/></sheets></workbook>' },
    { name: 'xl/worksheets/sheet1.xml', contents: '<worksheet/>' },
    { name: 'xl/worksheets/sheet2.xml', contents: '<worksheet/>' }
  ]);
}

async function validPdfBytes(): Promise<Buffer> {
  return Buffer.from('%PDF-1.7\nprocessor fixture\n', 'ascii');
}


  it('fails closed when a password job has no Redis secret', async () => {
    const adapter = makeAdapter(vi.fn(async () => ({ outputs: [], warnings: [] })), 'pdf.protect');
    const fixture = await makeFixture(adapter, {
      operation: 'pdf.protect', fixtureBytes: await validPdfBytes(), originalName: 'sumber.pdf', mime: 'application/pdf'
    });
    const getSecret = vi.fn(async () => null);
    Object.assign(fixture.dependencies, { getSecret });
    try {
      await expect(processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'pdf.protect' }, fixture.dependencies))
        .rejects.toMatchObject({ code: ErrorCode.SECRET_UNAVAILABLE });
      expect(getSecret).toHaveBeenCalledWith(fixture.jobId);
      expect(adapter.run).not.toHaveBeenCalled();
      expect(fixture.state.job.status).toBe(JobStatus.FAILED);
      expect(fixture.state.outputs).toHaveLength(0);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('passes a consumed Redis secret to the adapter without storing it in job state', async () => {
    const password = 'secret password value';
    let receivedSecret: string | undefined;
    const adapter = makeAdapter(async (context) => {
      receivedSecret = (context as typeof context & { secret?: string }).secret;
      const path = join(context.workDir, 'protected.pdf');
      await writeFile(path, await validPdfBytes());
      return { outputs: [{ path, mime: 'application/pdf', suggestedName: 'protected.pdf', role: 'OUTPUT' }], warnings: [] };
    }, 'pdf.protect');
    const fixture = await makeFixture(adapter, {
      operation: 'pdf.protect', fixtureBytes: await validPdfBytes(), originalName: 'sumber.pdf', mime: 'application/pdf'
    });
    Object.assign(fixture.dependencies, { getSecret: vi.fn(async () => password) });
    fixture.dependencies.pdfExecutor = vi.fn<PdfExecutor>(async (_command, args = []) => {
      if (args.includes('--decrypt')) {
        const outputPath = args.at(-1);
        if (outputPath !== undefined) await writeFile(outputPath, await validPdfBytes());
      }
      return { stdout: args.includes('--show-npages') ? '1\n' : '', stderr: '', exitCode: 0, signal: null };
    });
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'pdf.protect' }, fixture.dependencies);
      expect(receivedSecret).toBe(password);
      expect(JSON.stringify(fixture.state.job.options)).not.toContain(password);
      expect(fixture.state.job).not.toHaveProperty('secret');
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.OUTPUT)).toHaveLength(1);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.PREVIEW)).toHaveLength(1);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('processes image.svg_to_raster, persists raster output/preview, skips raw SVG preview, and cleans workDir', async () => {
    const fixture = await makeFixture(svgToRasterAdapter, {
      operation: 'image.svg_to_raster',
      fixtureName: 'svg-to-raster-security.svg',
      originalName: 'secure.svg',
      mime: 'image/svg+xml'
    });
    fixture.state.job.options = { format: 'png' };
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'image.svg_to_raster' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      const outputs = fixture.state.outputs.filter((record) => record.role === FileRole.OUTPUT);
      expect(outputs).toHaveLength(1);
      expect(outputs[0]).toMatchObject({ mime: 'image/png', width: 8, height: 8 });
      const previews = fixture.state.outputs.filter((record) => record.role === FileRole.PREVIEW);
      expect(previews).toHaveLength(1);
      expect(previews[0]).toMatchObject({ mime: 'image/webp', width: 8, height: 8 });
      expect(await fixture.storage.exists(String(outputs[0]?.storageKey))).toBe(true);
      expect(await fixture.storage.exists(String(previews[0]?.storageKey))).toBe(true);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('processes image.convert through Sharp, verifies dimensions, persists metadata, and cleans workDir', async () => {
    const fixtureBytes = await sharp({
      create: { width: 3, height: 2, channels: 4, background: { r: 20, g: 80, b: 160, alpha: 0.5 } }
    }).png().toBuffer();
    const fixture = await makeFixture(createSharpImageConvertAdapter(), {
      operation: 'image.convert',
      fixtureBytes,
      originalName: 'gambar.png',
      mime: 'image/png'
    });
    fixture.state.job.options = { format: 'jpeg' };
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'image.convert' }, fixture.dependencies);

      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.OUTPUT)).toHaveLength(1);
      const output = fixture.state.outputs.find((file) => file.role === FileRole.OUTPUT);
      expect(output).toMatchObject({ role: FileRole.OUTPUT, mime: 'image/jpeg', width: 3, height: 2, sourceFileId: String((fixture.state.job.inputs as Array<{ file: { id: string } }>)[0]?.file.id) });
      const previews = fixture.state.outputs.filter((file) => file.role === FileRole.PREVIEW);
      expect(previews).toHaveLength(2);
      expect(previews).toEqual(expect.arrayContaining([
        expect.objectContaining({ mime: 'image/webp', sourceFileId: String((fixture.state.job.inputs as Array<{ file: { id: string } }>)[0]?.file.id), width: 3, height: 2 }),
        expect.objectContaining({ mime: 'image/webp', sourceFileId: output?.id, width: 3, height: 2 })
      ]));
      expect(await Promise.all(previews.map((preview) => fixture.storage.exists(String(preview.storageKey))))).toEqual([true, true]);
      expect(fixture.state.job.warnings).toEqual([expect.objectContaining({ code: 'TRANSPARENCY_FLATTENED' })]);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it.each(['jpeg', 'webp'] as const)('processes HEIC to %s through heif-convert, verifies output, preserves original, and cleans workDir', async (format) => {
    const heicBytes = await readFile(new URL('../../../tests/fixtures/image-heic-orientation-6.heic', import.meta.url));
    const calls: { command: string; args: readonly string[] }[] = [];
    const heifExecutor: ImageConvertExecutor = async (command, args) => {
      calls.push({ command, args });
      await sharp({ create: { width: 1200, height: 800, channels: 3, background: { r: 90, g: 120, b: 160 } } }).jpeg().toFile(args[1] as string);
      return { stdout: '', stderr: '', exitCode: 0, signal: null };
    };
    const fixture = await makeFixture(createSharpImageConvertAdapter(heifExecutor), {
      operation: 'image.convert', fixtureBytes: heicBytes, originalName: 'foto.heic', mime: 'image/heif'
    });
    fixture.state.job.options = { format };
    const original = Buffer.from(heicBytes);
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'image.convert' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      const output = fixture.state.outputs.find((file) => file.role === FileRole.OUTPUT);
      expect(output).toMatchObject({ mime: format === 'jpeg' ? 'image/jpeg' : 'image/webp', width: 1200, height: 800 });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ command: 'heif-convert', args: [expect.stringContaining('input-'), expect.stringContaining('-heif.jpg')] });
      expect(fixture.state.outputs.filter((file) => file.role === FileRole.PREVIEW)).toHaveLength(2);
      const sourceStream = await fixture.storage.getStream(fixture.sourceKey);
      const sourceChunks: Buffer[] = [];
      for await (const chunk of sourceStream) sourceChunks.push(Buffer.from(chunk));
      expect(Buffer.concat(sourceChunks)).toEqual(original);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('processes one or more images into one ordered PDF, verifies pages, previews, originals, and cleanup', async () => {
    const fixture = await makeBatchFixture(imageToPdfAdapter, [
      { fixtureName: 'image-transparent.png', originalName: 'kedua.png', mime: 'image/png' }
    ]);
    const job = fixture.state.job as { inputs: Array<{ file: Record<string, unknown> }> };
    const first = job.inputs[0];
    if (first === undefined) throw new Error('first input missing');
    first.file.originalName = 'pertama.webp';
    first.file.mime = 'image/webp';
    first.file.storageKey = fixture.sourceKey;
    fixture.state.job.operation = 'image.to_pdf';
    const firstBytes = await readFile(new URL('../../../tests/fixtures/image-sample.webp', import.meta.url));
    await fixture.storage.delete(fixture.sourceKey);
    await fixture.storage.put(fixture.sourceKey, Readable.from([firstBytes]), { maxBytes: 1_000_000 });
    first.file.sizeBytes = BigInt(firstBytes.byteLength);
    fixture.state.job.options = { pageSize: 'Letter', margin: 24 };
    const pdfExecutor = vi.fn(async (_command: string, args?: readonly string[]) => ({
      stdout: args?.[0] === '--show-npages' ? '2\n' : '', stderr: '', exitCode: 0, signal: null
    }));
    fixture.dependencies.pdfExecutor = pdfExecutor;
    fixture.dependencies.previewExecutor = vi.fn<PdfExecutor>(thumbnailExecutor());
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'image.to_pdf' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      const output = fixture.state.outputs.find((file) => file.role === FileRole.OUTPUT);
      expect(output).toMatchObject({ mime: 'application/pdf', pageCount: 2, sourceFileId: String((fixture.state.job.inputs as Array<{ file: { id: string } }>)[0]?.file.id) });
      expect(fixture.state.outputs.filter((file) => file.role === FileRole.PREVIEW)).toHaveLength(1);
      expect(pdfExecutor).toHaveBeenCalledWith('qpdf', ['--show-npages', expect.stringContaining('image-to-pdf.pdf')], expect.any(Object));
      expect(await fixture.storage.exists(String(output?.storageKey))).toBe(true);
      expect(await fixture.storage.exists(String(fixture.state.outputs.find((file) => file.role === FileRole.PREVIEW)?.storageKey))).toBe(true);
      const firstStream = await fixture.storage.getStream(fixture.sourceKey);
      const firstChunks: Buffer[] = [];
      for await (const chunk of firstStream) firstChunks.push(Buffer.from(chunk));
      expect(Buffer.concat(firstChunks)).toEqual(firstBytes);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('cancels aggregate image-to-PDF processing and cleans the work directory', async () => {
    const fixture = await makeBatchFixture(imageToPdfAdapter, []);
    fixture.state.job.operation = 'image.to_pdf';
    const controller = new AbortController();
    controller.abort();
    try {
      await expect(processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'image.to_pdf' }, fixture.dependencies, controller.signal))
        .rejects.toMatchObject({ code: ErrorCode.CANCELLED });
      expect(fixture.state.job.status).toBe(JobStatus.CANCELLED);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('processes image.compress through Sharp, persists size metrics, and cleans workDir', async () => {
    const fixture = await makeFixture(createSharpImageCompressAdapter(), {
      operation: 'image.compress',
      fixtureName: 'image-sample.webp',
      originalName: 'foto.webp',
      mime: 'image/webp'
    });
    fixture.state.job.options = { format: 'webp', quality: 40, pngMode: 'lossless' };
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'image.compress' }, fixture.dependencies);

      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.OUTPUT)).toHaveLength(1);
      const output = fixture.state.outputs.find((file) => file.role === FileRole.OUTPUT);
      expect(output).toMatchObject({ role: FileRole.OUTPUT, mime: 'image/webp', sourceFileId: String((fixture.state.job.inputs as Array<{ file: { id: string } }>)[0]?.file.id) });
      expect(fixture.state.outputs.filter((file) => file.role === FileRole.PREVIEW)).toHaveLength(2);
      expect(fixture.state.job.metrics).toMatchObject({ inputBytes: Number((fixture.state.job.inputs as Array<{ file: { sizeBytes: bigint } }>)[0]?.file.sizeBytes) });
      expect(Number((fixture.state.job.metrics as Record<string, unknown>).outputBytes)).toBeGreaterThan(0);
      expect(await fixture.storage.exists(String(fixture.state.outputs[0]?.storageKey))).toBe(true);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });
  it('processes compress.target_size through Sharp, persists search metrics, and cleans workDir', async () => {
    const fixture = await makeFixture(createSharpTargetSizeAdapter(), {
      operation: 'compress.target_size',
      fixtureName: 'image-exif-orientation-6.jpg',
      originalName: 'foto.jpg',
      mime: 'image/jpeg'
    });
    fixture.state.job.options = { targetBytes: 500, minQuality: 1, maxAttempts: 8 };
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'compress.target_size' }, fixture.dependencies);

      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      const output = fixture.state.outputs.find((file) => file.role === FileRole.OUTPUT);
      expect(output).toMatchObject({ role: FileRole.OUTPUT, mime: 'image/jpeg', sourceFileId: String((fixture.state.job.inputs as Array<{ file: { id: string } }>)[0]?.file.id) });
      const metrics = fixture.state.job.metrics as Record<string, unknown>;
      expect(metrics).toMatchObject({ strategy: 'jpeg-quality-search' });
      expect(Number(metrics.attempts)).toBeGreaterThan(0);
      expect(Number(metrics.finalBytes)).toBeGreaterThan(0);
      expect(Number(metrics.finalBytes)).toBeLessThanOrEqual(500);
      expect(await fixture.storage.exists(String(output?.storageKey))).toBe(true);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('completes compress.target_size with TARGET_NOT_REACHED when target is impossible, and cleans workDir', async () => {
    const fixture = await makeFixture(createSharpTargetSizeAdapter(), {
      operation: 'compress.target_size',
      fixtureName: 'image-exif-orientation-6.jpg',
      originalName: 'foto.jpg',
      mime: 'image/jpeg'
    });
    fixture.dependencies.config.TIMEOUT_TARGET_SIZE_S = 30;
    fixture.state.job.options = { targetBytes: 1, minQuality: 1, maxAttempts: 8 };
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'compress.target_size' }, fixture.dependencies);

      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.job.warnings).toEqual([expect.objectContaining({ code: 'TARGET_NOT_REACHED' })]);
      const output = fixture.state.outputs.find((file) => file.role === FileRole.OUTPUT);
      expect(output).toMatchObject({ role: FileRole.OUTPUT, mime: 'image/jpeg' });
      const metrics = fixture.state.job.metrics as Record<string, unknown>;
      expect(Number(metrics.attempts)).toBeGreaterThan(0);
      expect(Number(metrics.finalBytes)).toBeGreaterThan(1);
      expect(String(metrics.strategy)).toBe('jpeg-quality-dimensions-target-not-reached');
      expect(await fixture.storage.exists(String(output?.storageKey))).toBe(true);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('processes image.strip_metadata, verifies metadata removal and GPS absence, preserves originals, and cleans workDir', async () => {
    const fixtureBytes = await readFile(new URL('../../../tests/fixtures/image-exif-orientation-6.jpg', import.meta.url));
    const gpsFixture = await sharp(fixtureBytes).withExifMerge({
      IFD0: { Make: 'Berkasly test' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '1/1 2/1 3/1', GPSLongitudeRef: 'E', GPSLongitude: '4/1 5/1 6/1' }
    }).jpeg().toBuffer();
    const fixture = await makeFixture(createSharpImageStripMetadataAdapter(), {
      operation: 'image.strip_metadata',
      fixtureBytes: gpsFixture,
      originalName: 'foto.jpg',
      mime: 'image/jpeg'
    });
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'image.strip_metadata' }, fixture.dependencies);

      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      const output = fixture.state.outputs.find((file) => file.role === FileRole.OUTPUT);
      expect(output).toMatchObject({ role: FileRole.OUTPUT, mime: 'image/jpeg', width: 2, height: 3 });
      const outputBytes = await fixture.storage.getStream(String(output?.storageKey));
      const chunks: Buffer[] = [];
      for await (const chunk of outputBytes) chunks.push(Buffer.from(chunk));
      const metadata = await sharp(Buffer.concat(chunks)).metadata();
      expect(metadata).toMatchObject({ format: 'jpeg', width: 2, height: 3 });
      expect(metadata.exif).toBeUndefined();
      expect(metadata.iptc).toBeUndefined();
      expect(metadata.xmp).toBeUndefined();
      expect(fixture.state.outputs.filter((file) => file.role === FileRole.PREVIEW)).toHaveLength(2);
      expect(fixture.state.job.warnings).toEqual([]);
      const sourceStream = await fixture.storage.getStream(fixture.sourceKey);
      const sourceChunks: Buffer[] = [];
      for await (const chunk of sourceStream) sourceChunks.push(Buffer.from(chunk));
      expect(Buffer.concat(sourceChunks)).toEqual(gpsFixture);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('completes pass-through GIF jobs with METADATA_NOT_REMOVED and preserves animated bytes', async () => {
    const fixtureBytes = await readFile(new URL('../../../tests/fixtures/image-animated.gif', import.meta.url));
    const fixture = await makeFixture(createSharpImageStripMetadataAdapter(), {
      operation: 'image.strip_metadata',
      fixtureBytes,
      originalName: 'animasi.gif',
      mime: 'image/gif'
    });
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'image.strip_metadata' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.job.warnings).toEqual([expect.objectContaining({ code: 'METADATA_NOT_REMOVED' })]);
      const output = fixture.state.outputs.find((file) => file.role === FileRole.OUTPUT);
      expect(output).toMatchObject({ role: FileRole.OUTPUT, mime: 'image/gif' });
      const stream = await fixture.storage.getStream(String(output?.storageKey));
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      expect(Buffer.concat(chunks)).toEqual(fixtureBytes);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('processes image.resize through Sharp, persists resized dimensions and warnings, and cleans workDir', async () => {
    const fixture = await makeFixture(createSharpImageResizeAdapter(), {
      operation: 'image.resize',
      fixtureName: 'image-exif-orientation-6.jpg',
      originalName: 'foto.jpg',
      mime: 'image/jpeg'
    });
    fixture.state.job.options = { mode: 'dimensions', width: 10, height: 10, preserveAspectRatio: true, fit: 'inside' };
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'image.resize' }, fixture.dependencies);

      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.OUTPUT)).toHaveLength(1);
      const output = fixture.state.outputs.find((file) => file.role === FileRole.OUTPUT);
      expect(output).toMatchObject({ role: FileRole.OUTPUT, mime: 'image/jpeg', width: 7, height: 10, sourceFileId: String((fixture.state.job.inputs as Array<{ file: { id: string } }>)[0]?.file.id) });
      expect(fixture.state.outputs.filter((file) => file.role === FileRole.PREVIEW)).toHaveLength(2);
      expect(fixture.state.job.warnings).toEqual([expect.objectContaining({ code: 'UPSCALE_APPLIED' })]);
      expect(await fixture.storage.exists(String(fixture.state.outputs[0]?.storageKey))).toBe(true);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

describe('processJob', () => {
  it('accepts an ODT whose central directory lies beyond the magic prefix limit', async () => {
    const bytes = largeOdtPackage();
    const fixture = await makeFixture(noopCopyAdapter, {
      fixtureBytes: bytes,
      originalName: 'dokumen.odt',
      mime: 'application/vnd.oasis.opendocument.text',
      storageMaxBytes: bytes.byteLength,
      maxUploadMb: 4
    });
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'noop.copy' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.outputs[0]).toMatchObject({
        mime: 'application/vnd.oasis.opendocument.text',
        originalName: 'copy-dokumen.odt'
      });
    } finally {
      await fixture.cleanup();
    }
  });

  it.each([
    ['pdf.to_docx', 'report.docx', DOCX_MIME, docxPackage, 'docxTableCount'],
    ['pdf.to_xlsx', 'report.xlsx', XLSX_MIME, xlsxPackage, 'xlsxSheetCount']
  ] as const)('persists %s result and authenticated PDF preview with comparison metrics', async (operation, name, mime, packageBytes, resultCountMetric) => {
    const pdf = await validPdfBytes();
    const semaphoreSlots: number[] = [];
    let semaphore: Semaphore | undefined;
    const fixture = await makeFixture(makeAdapter(async (context) => {
      if (semaphore !== undefined) semaphoreSlots.push(semaphore.availableSlots());
      const outputPath = join(context.workDir, name);
      await writeFile(outputPath, packageBytes());
      return {
        outputs: [{ path: outputPath, mime, suggestedName: name, role: 'OUTPUT' }],
        warnings: [{ code: 'FIDELITY_MAY_DIFFER', message: 'Tata letak dan hasil konversi mungkin berbeda dari dokumen asli.' }],
        metrics: { sourcePageCount: 1, sourceRuledTableCount: 2, sourceSheetCount: 2 }
      };
    }, operation, 'heavy'), {
      operation, fixtureBytes: pdf, originalName: 'sumber.pdf', mime: 'application/pdf'
    });
    const renderedPdf = await validPdfBytes();
    const previewSlots: number[] = [];
    semaphore = fixture.dependencies.heavySemaphore;
    fixture.dependencies.officePreviewAdapter = makeAdapter(async (context) => {
      if (semaphore !== undefined) previewSlots.push(semaphore.availableSlots());
      const path = join(context.workDir, 'office-preview.pdf');
      await writeFile(path, renderedPdf);
      return { outputs: [{ path, mime: 'application/pdf', suggestedName: 'report-preview.pdf', role: 'OUTPUT' }], warnings: [] };
    });
    fixture.dependencies.pdfExecutor = vi.fn<PdfExecutor>(async (_command, args = []) => ({
      stdout: args[0] === '--show-npages' ? '1\n' : '', stderr: '', exitCode: 0, signal: null
    }));
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation }, fixture.dependencies);
      const output = fixture.state.outputs.find((file) => file.role === FileRole.OUTPUT);
      const preview = fixture.state.outputs.find((file) => file.role === FileRole.PREVIEW);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.job.warnings).toEqual([expect.objectContaining({ code: 'FIDELITY_MAY_DIFFER' })]);
      expect(fixture.state.job.metrics).toMatchObject({ sourcePageCount: 1, resultPageCount: 1, sourceRuledTableCount: 2, [resultCountMetric]: 2 });
      expect(output).toMatchObject({ mime, originalName: name });
      expect(preview).toMatchObject({ mime: 'application/pdf', sourceFileId: output?.id, pageCount: 1 });
      expect(await fixture.storage.exists(String(output?.storageKey))).toBe(true);
      expect(await fixture.storage.exists(String(preview?.storageKey))).toBe(true);
      expect(semaphoreSlots).toEqual([0]);
      expect(previewSlots).toEqual([0]);
      expect(fixture.dependencies.heavySemaphore.availableSlots()).toBe(1);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it.each([
    { pageCount: 1, invalidPdf: true, error: ErrorCode.OUTPUT_INVALID },
    { pageCount: 51, invalidPdf: false, error: ErrorCode.RESOURCE_LIMIT }
  ])('rolls back PDF→DOCX when its preview fails with $error', async ({ pageCount, invalidPdf, error }) => {
    const pdf = await validPdfBytes();
    const fixture = await makeFixture(makeAdapter(async (context) => {
      const path = join(context.workDir, 'report.docx');
      await writeFile(path, docxPackage());
      return { outputs: [{ path, mime: DOCX_MIME, suggestedName: 'report.docx', role: 'OUTPUT' }], warnings: [] };
    }, 'pdf.to_docx', 'heavy'), {
      operation: 'pdf.to_docx', fixtureBytes: pdf, originalName: 'sumber.pdf', mime: 'application/pdf'
    });
    fixture.dependencies.officePreviewAdapter = makeAdapter(async (context) => {
      const path = join(context.workDir, 'preview.pdf');
      await writeFile(path, await validPdfBytes());
      return { outputs: [{ path, mime: 'application/pdf', suggestedName: 'preview.pdf', role: 'OUTPUT' }], warnings: [] };
    });
    fixture.dependencies.config.MAX_PDF_PAGES = 100;
    fixture.dependencies.pdfExecutor = vi.fn<PdfExecutor>(async (_command, args = []) => ({
      stdout: args[0] === '--show-npages' ? `${pageCount}\n` : '', stderr: '',
      exitCode: invalidPdf && args[0] === '--check' && args[1]?.endsWith('preview.pdf') ? 2 : 0, signal: null
    }));
    try {
      await expect(processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'pdf.to_docx' }, fixture.dependencies))
        .rejects.toMatchObject({ code: error });
      expect(fixture.state.job.status).toBe(JobStatus.FAILED);
      expect(fixture.state.outputs).toHaveLength(0);
      expect(await isPresent(fixture.workDir)).toBe(false);
      expect(fixture.dependencies.heavySemaphore.availableSlots()).toBe(1);
    } finally {
      await fixture.cleanup();
    }
  });

  it('fails an animated GIF safely and cleans the job workDir', async () => {
    const fixture = await makeFixture(createSharpImageConvertAdapter(), {
      operation: 'image.convert',
      fixtureName: 'image-animated.gif',
      originalName: 'animasi.gif',
      mime: 'image/gif'
    });
    fixture.state.job.options = { format: 'webp' };
    try {
      await expect(processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'image.convert' }, fixture.dependencies))
        .rejects.toMatchObject({ code: ErrorCode.UNSUPPORTED_FORMAT });
      expect(fixture.state.job.status).toBe(JobStatus.FAILED);
      expect(fixture.state.outputs).toHaveLength(0);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('uses owner output retention and falls back to the worker default', async () => {
    const fixture = await makeFixture(imageToPdfAdapter, {
      operation: 'image.to_pdf', fixtureName: 'image-sample.webp', originalName: 'fixture.webp', mime: 'image/webp'
    });
    const configurePdf = (target: typeof fixture) => {
      target.state.job.options = { pageSize: 'Letter', margin: 24 };
      target.dependencies.pdfExecutor = vi.fn(async (_command: string, args?: readonly string[]) => ({
        stdout: args?.[0] === '--show-npages' ? '1\n' : '', stderr: '', exitCode: 0, signal: null
      }));
    };
    try {
      const createdAt = new Date('2026-12-21T12:00:00.000Z');
      configurePdf(fixture);
      fixture.dependencies.now = () => createdAt;
      fixture.state.job.retentionOutputHours = 3;
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'image.to_pdf' }, fixture.dependencies);
      expect(fixture.state.outputs.find((output) => output.role === FileRole.OUTPUT)?.expiresAt).toEqual(new Date(createdAt.getTime() + 3 * 60 * 60 * 1000));
      expect(fixture.state.outputs.find((output) => output.role === FileRole.PREVIEW)?.expiresAt).toEqual(new Date(createdAt.getTime() + 3 * 60 * 60 * 1000));

      const fallback = await makeFixture(imageToPdfAdapter, {
        operation: 'image.to_pdf', fixtureName: 'image-sample.webp', originalName: 'fixture.webp', mime: 'image/webp'
      });
      try {
        configurePdf(fallback);
        fallback.dependencies.now = () => createdAt;
        await processJob({ jobId: fallback.jobId, userId: String(fallback.state.job.userId), operation: 'image.to_pdf' }, fallback.dependencies);
        expect(fallback.state.outputs.find((output) => output.role === FileRole.OUTPUT)?.expiresAt).toEqual(new Date(createdAt.getTime() + 24 * 60 * 60 * 1000));
        expect(fallback.state.outputs.find((output) => output.role === FileRole.PREVIEW)?.expiresAt).toEqual(new Date(createdAt.getTime() + 24 * 60 * 60 * 1000));
      } finally {
        await fallback.cleanup();
      }
    } finally {
      await fixture.cleanup();
    }
  });

  it('processes two inputs sequentially and persists one output per input', async () => {
    const fixture = await makeBatchFixture(noopCopyAdapter, [{ originalName: 'kedua.txt' }]);
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'noop.copy' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.OUTPUT)).toHaveLength(2);
      expect(fixture.state.job.warnings).toEqual([]);
      expect(fixture.state.job.metrics).toMatchObject({ filesTotal: 2, filesCompleted: 2, currentFileIndex: 1, currentFileName: 'kedua.txt' });
      const progress = JSON.parse(String((fixture.state.job.metrics as Record<string, unknown>).fileProgress)) as Array<{ index: number; status: string }>;
      expect(progress).toEqual([
        { index: 0, fileId: expect.any(String), name: 'fixture.txt', status: 'completed' },
        { index: 1, fileId: expect.any(String), name: 'kedua.txt', status: 'completed' }
      ]);
    } finally {
      await fixture.cleanup();
    }
  });

  it('continues after one file failure and records a safe FILE_FAILED warning', async () => {
    let calls = 0;
    const adapter = makeAdapter(async (context: AdapterContext<unknown>): Promise<AdapterResult> => {
      calls += 1;
      if (calls === 1) throw new AppError(ErrorCode.CORRUPT_FILE, 'raw path C:\\\\private\\\\bad.txt');
      const input = context.inputs[0];
      if (input === undefined) throw new AppError(ErrorCode.INTERNAL, 'missing input');
      const outputPath = join(context.workDir, 'output.txt');
      await writeFile(outputPath, await readFile(input.path));
      return { outputs: [{ path: outputPath, mime: input.mime, suggestedName: `copy-${input.originalName}`, role: 'OUTPUT' }], warnings: [] };
    });
    const fixture = await makeBatchFixture(adapter, [{ originalName: 'second.txt' }]);
    const firstInput = (fixture.state.job.inputs as Array<{ file: { originalName: string } }>)[0];
    if (firstInput !== undefined) firstInput.file.originalName = '../private/fixture.txt';
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'noop.copy' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.OUTPUT)).toHaveLength(1);
      expect(fixture.state.job.warnings).toEqual([{
        code: 'FILE_FAILED',
        message: 'File tidak dapat dibaca. Pastikan file tidak rusak.',
        suggestedAction: 'Periksa file atau unggah salinan baru sebelum membuat pekerjaan lain.',
        retrySafety: 'safe',
        retrySafetyMessage: 'Aman untuk data: pekerjaan tidak mengubah file sumber. Kerusakan file yang sama dapat kembali menggagalkan proses; periksa atau unggah ulang file terlebih dahulu.',
        details: { fileId: String((fixture.state.job.inputs as Array<{ file: { id: string } }>)[0]?.file.id), fileName: 'fixture.txt', errorCode: 'CORRUPT_FILE' }
      }]);
      expect(JSON.stringify(fixture.state.job.warnings)).not.toContain('raw path');
      expect(calls).toBe(2);
    } finally {
      await fixture.cleanup();
    }
  });

  it('fails with no outputs when every input fails', async () => {
    const fixture = await makeBatchFixture(makeAdapter(async () => {
      throw new AppError(ErrorCode.TYPE_MISMATCH, 'raw details');
    }), [{ originalName: 'second.txt' }]);
    try {
      await expect(processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'noop.copy' }, fixture.dependencies))
        .rejects.toMatchObject({ code: ErrorCode.TYPE_MISMATCH });
      expect(fixture.state.job.status).toBe(JobStatus.FAILED);
      expect(fixture.state.outputs).toHaveLength(0);
      expect(fixture.state.job.warnings).toHaveLength(2);
    } finally {
      await fixture.cleanup();
    }
  });

  it('rejects a zero-byte input, marks the job failed, and removes the work directory', async () => {
    const fixture = await makeFixture(noopCopyAdapter, { fixtureBytes: Buffer.alloc(0), originalName: '../fixture.txt' });
    try {
      await expect(processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'noop.copy' }, fixture.dependencies))
        .rejects.toMatchObject({ code: ErrorCode.CORRUPT_FILE });
      expect(fixture.state.job.status).toBe(JobStatus.FAILED);
      expect(fixture.state.job.errorMessage).toBe(`fixture.txt: ${ERROR_MESSAGES[ErrorCode.CORRUPT_FILE]}`);
      expect(fixture.state.job.errorMessage).not.toContain('../');
      expect(fixture.state.outputs).toHaveLength(0);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('persists job duration with completion metrics and log', async () => {
    const fixture = await makeFixture();
    const start = new Date('2026-12-22T00:00:00.000Z');
    const finish = new Date(start.getTime() + 1234);
    let clockCalls = 0;
    const info = vi.spyOn(fixture.dependencies.logger, 'info');
    fixture.dependencies.now = () => [start, start, start, finish][clockCalls++] ?? finish;
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'noop.copy' }, fixture.dependencies);

      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.job.finishedAt).toEqual(finish);
      expect(fixture.state.job.metrics).toMatchObject({ durationMs: 1234 });
      expect(info).toHaveBeenCalledWith(expect.objectContaining({ operation: 'noop.copy', durationMs: 1234 }), 'Job completed');
    } finally {
      await fixture.cleanup();
    }
  });

  it('marks adapter failures safely and cleans the work directory', async () => {
    const fixture = await makeFixture(makeAdapter(async () => {
      throw new AppError(ErrorCode.ENGINE_FAILED, 'raw engine path C:\\secret\\input.txt');
    }));
    try {
      await expect(processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'noop.copy' }, fixture.dependencies))
        .rejects.toMatchObject({ code: ErrorCode.ENGINE_FAILED });
      expect(fixture.state.job.status).toBe(JobStatus.FAILED);
      expect(fixture.state.job.errorMessage).toBe(ERROR_MESSAGES[ErrorCode.ENGINE_FAILED]);
      expect(String(fixture.state.job.errorMessage)).not.toContain('secret');
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('maps an aborted adapter to CANCELLED and cleans the work directory', async () => {
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const adapter = makeAdapter(async (context: AdapterContext<unknown>): Promise<AdapterResult> => {
      started();
      await new Promise<void>((_resolve, reject) => {
        context.signal.addEventListener('abort', () => reject(new AppError(ErrorCode.CANCELLED, 'dibatalkan')), { once: true });
      });
      return { outputs: [], warnings: [] };
    });
    const fixture = await makeFixture(adapter);
    const controller = new AbortController();
    try {
      const processing = processJob(
        { jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'noop.copy' },
        fixture.dependencies,
        controller.signal
      );
      await startedPromise;
      controller.abort();
      await expect(processing).rejects.toMatchObject({ code: ErrorCode.CANCELLED });
      expect(fixture.state.job.status).toBe(JobStatus.CANCELLED);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('cancels a job when its RUNNING status changes in the database', async () => {
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const adapter = makeAdapter(async (context: AdapterContext<unknown>): Promise<AdapterResult> => {
      started();
      await new Promise<void>((resolve) => {
        context.signal.addEventListener('abort', () => resolve(), { once: true });
      });
      return { outputs: [], warnings: [] };
    });
    const fixture = await makeFixture(adapter);
    try {
      const processing = processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'noop.copy' }, fixture.dependencies);
      await startedPromise;
      fixture.state.job.status = JobStatus.CANCELLED;
      await expect(processing).rejects.toMatchObject({ code: ErrorCode.CANCELLED });
      expect(fixture.state.job.status).toBe(JobStatus.CANCELLED);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('times out a running adapter and cleans the work directory', async () => {
    let aborted = false;
    const adapter = makeAdapter(async (context: AdapterContext<unknown>): Promise<AdapterResult> => {
      await new Promise<void>((resolve) => {
        context.signal.addEventListener('abort', () => {
          aborted = true;
          resolve();
        }, { once: true });
      });
      return { outputs: [], warnings: [] };
    });
    const fixture = await makeFixture(adapter, { timeoutImageSeconds: 0.01 });
    try {
      await expect(processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'noop.copy' }, fixture.dependencies))
        .rejects.toMatchObject({ code: ErrorCode.ENGINE_TIMEOUT });
      expect(aborted).toBe(true);
      expect(fixture.state.job.status).toBe(JobStatus.FAILED);
      expect(fixture.state.job.errorCode).toBe(ErrorCode.ENGINE_TIMEOUT);
      expect(fixture.state.job.errorMessage).toBe(ERROR_MESSAGES[ErrorCode.ENGINE_TIMEOUT]);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('bounds long astral-Unicode output names without creating lone surrogates', async () => {
    const fixture = await makeFixture(noopCopyAdapter, { originalName: `${'😀'.repeat(300)}.txt` });
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'noop.copy' }, fixture.dependencies);
      const outputName = String(fixture.state.outputs[0]?.originalName);
      expect(Array.from(outputName)).toHaveLength(255);
      expect(outputName).not.toMatch(/[\uD800-\uDFFF]/u);
    } finally {
      await fixture.cleanup();
    }
  });

  it('processes DOCX through Gotenberg, verifies PDF with qpdf, and persists output', async () => {
    const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x66, 0x69, 0x78, 0x74, 0x75, 0x72, 0x65, 0x0a]);
    const fetchMock = vi.fn(async () => new Response(pdf, { status: 200 }));
    const adapter = createGotenbergDocToPdfAdapter('http://gotenberg:3000', {
      fetch: fetchMock as typeof fetch,
      sleep: vi.fn(async () => undefined)
    });
    const fixture = await makeFixture(adapter, {
      operation: 'doc.to_pdf',
      fixtureName: 'doc-to-pdf.docx',
      originalName: 'laporan.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    });
    const pdfExecutor = vi.fn(async (_command: string, args?: readonly string[]) => ({
      stdout: args?.[0] === '--show-npages' ? `1${String.fromCharCode(10)}` : '',
      stderr: '',
      exitCode: 0,
      signal: null
    }));
    fixture.dependencies.pdfExecutor = pdfExecutor;
    const previewExecutor = vi.fn<PdfExecutor>(thumbnailExecutor());
    fixture.dependencies.previewExecutor = previewExecutor;
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'doc.to_pdf' }, fixture.dependencies);

      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.outputs).toHaveLength(2);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.PREVIEW)).toHaveLength(1);
      expect(fixture.state.outputs.find((output) => output.role === FileRole.OUTPUT)?.pageCount).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(pdfExecutor).toHaveBeenNthCalledWith(1, 'qpdf', ['--check', expect.stringContaining('document.pdf')], expect.any(Object));
      expect(pdfExecutor).toHaveBeenNthCalledWith(2, 'qpdf', ['--show-npages', expect.stringContaining('document.pdf')], expect.any(Object));
      expect(previewExecutor).toHaveBeenCalledWith(
        'pdftoppm',
        ['-r', '60', '-f', '1', '-l', '1', '-singlefile', '-png', expect.stringContaining('document.pdf'), expect.stringContaining('document-preview')],
        expect.any(Object)
      );
      expect(await fixture.storage.exists(String(fixture.state.outputs.find((output) => output.role === FileRole.OUTPUT)?.storageKey))).toBe(true);
      expect(await fixture.storage.exists(String(fixture.state.outputs.find((output) => output.role === FileRole.PREVIEW)?.storageKey))).toBe(true);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it.each([
    ['laporan.odt', 'application/vnd.oasis.opendocument.text', () => openDocumentPackage('application/vnd.oasis.opendocument.text')],
    ['anggaran.ods', 'application/vnd.oasis.opendocument.spreadsheet', () => openDocumentPackage('application/vnd.oasis.opendocument.spreadsheet')],
    ['presentasi.odp', 'application/vnd.oasis.opendocument.presentation', () => openDocumentPackage('application/vnd.oasis.opendocument.presentation')],
    ['catatan.rtf', 'application/rtf', () => Buffer.from('{\\rtf1\\ansi Catatan}', 'ascii')]
  ] as const)('converts %s to a verified PDF in the worker pipeline', async (originalName, mime, makeBytes) => {
    const pdf = Buffer.from('%PDF-1.7\nfixture\n', 'ascii');
    const fetchMock = vi.fn(async () => new Response(pdf, { status: 200 }));
    const adapter = createGotenbergDocToPdfAdapter('http://gotenberg:3000', {
      fetch: fetchMock as typeof fetch,
      sleep: vi.fn(async () => undefined)
    });
    const fixture = await makeFixture(adapter, {
      operation: 'doc.to_pdf', fixtureBytes: makeBytes(), originalName, mime
    });
    fixture.dependencies.pdfExecutor = vi.fn(async (_command: string, args?: readonly string[]) => ({
      stdout: args?.[0] === '--show-npages' ? '1\n' : '', stderr: '', exitCode: 0, signal: null
    }));
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'doc.to_pdf' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.OUTPUT)).toHaveLength(1);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.PREVIEW)).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it.each([
    ['doc-to-pdf.xlsx', 'laporan.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['doc-to-pdf.pptx', 'presentasi.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['doc-to-pdf.txt', 'catatan.txt', 'text/plain; charset=utf-8']
  ] as const)('processes %s through the worker pipeline and cleans workDir', async (fixtureName, originalName, mime) => {
    const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x66, 0x69, 0x78, 0x74, 0x75, 0x72, 0x65, 0x0a]);
    const fetchMock = vi.fn(async () => new Response(pdf, { status: 200 }));
    const adapter = createGotenbergDocToPdfAdapter('http://gotenberg:3000', {
      fetch: fetchMock as typeof fetch,
      sleep: vi.fn(async () => undefined)
    });
    const fixture = await makeFixture(adapter, { operation: 'doc.to_pdf', fixtureName, originalName, mime });
    fixture.dependencies.pdfExecutor = vi.fn(async (_command: string, args?: readonly string[]) => ({
      stdout: args?.[0] === '--show-npages' ? `1${String.fromCharCode(10)}` : '',
      stderr: '',
      exitCode: 0,
      signal: null
    }));
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'doc.to_pdf' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.outputs).toHaveLength(2);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.PREVIEW)).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(await fixture.storage.exists(String(fixture.state.outputs.find((output) => output.role === FileRole.OUTPUT)?.storageKey))).toBe(true);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('fails DOCX job when pdftoppm cannot create a thumbnail', async () => {
    const adapter = createGotenbergDocToPdfAdapter('http://gotenberg:3000', {
      fetch: vi.fn(async () => new Response(Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a]), { status: 200 })) as typeof fetch
    });
    const fixture = await makeFixture(adapter, {
      operation: 'doc.to_pdf',
      fixtureName: 'doc-to-pdf.docx',
      originalName: 'thumbnail-failed.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    });
    fixture.dependencies.pdfExecutor = vi.fn(async (_command: string, args?: readonly string[]) => ({
      stdout: args?.[0] === '--show-npages' ? '1\n' : '',
      stderr: '',
      exitCode: 0,
      signal: null
    }));
    fixture.dependencies.previewExecutor = vi.fn(async () => ({ stdout: '', stderr: 'pdftoppm failed', exitCode: 1, signal: null }));
    try {
      await expect(processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'doc.to_pdf' }, fixture.dependencies))
        .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
      expect(fixture.state.job.status).toBe(JobStatus.FAILED);
      expect(fixture.state.outputs).toHaveLength(0);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('fails DOCX job when qpdf rejects the generated PDF', async () => {
    const adapter = createGotenbergDocToPdfAdapter('http://gotenberg:3000', {
      fetch: vi.fn(async () => new Response(Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a]), { status: 200 })) as typeof fetch
    });
    const fixture = await makeFixture(adapter, {
      operation: 'doc.to_pdf',
      fixtureName: 'doc-to-pdf.docx',
      originalName: 'rusak.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    });
    fixture.dependencies.pdfExecutor = vi.fn(async () => ({ stdout: '', stderr: '', exitCode: 2, signal: null }));
    try {
      await expect(processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'doc.to_pdf' }, fixture.dependencies))
        .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
      expect(fixture.state.job.status).toBe(JobStatus.FAILED);
      expect(fixture.state.job.errorMessage).toBe(ERROR_MESSAGES[ErrorCode.OUTPUT_INVALID]);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('processes PDF target-size through Ghostscript, persists preview and metrics, and cleans workDir', async () => {
    const pdf = Buffer.from('%PDF-1.7\nfixture\n');
    const executor = vi.fn<PdfCompressExecutor>(async (command, args = []) => {
      if (command === 'pdfinfo') return { stdout: 'Encrypted: no\n', stderr: '', exitCode: 0, signal: null };
      if (command === 'qpdf' && args[0] === '--check') return { stdout: '', stderr: '', exitCode: 0, signal: null };
      if (command === 'qpdf' && args[0] === '--show-npages') return { stdout: '1\n', stderr: '', exitCode: 0, signal: null };
      if (command === 'gs') {
        const output = args.find((value) => value.startsWith('-sOutputFile='));
        if (output === undefined) throw new Error('missing output');
        await writeFile(output.slice('-sOutputFile='.length), Buffer.concat([pdf, Buffer.alloc(120 - pdf.length, 1)]));
      }
      return { stdout: '', stderr: '', exitCode: 0, signal: null };
    });
    const fixture = await makeFixture(createGhostscriptPdfTargetSizeAdapter(executor), { operation: 'compress.target_size', fixtureBytes: pdf, originalName: 'laporan.pdf', mime: 'application/pdf' });
    fixture.state.job.options = { targetBytes: 120, maxAttempts: 3 };
    fixture.dependencies.pdfExecutor = executor;
    fixture.dependencies.previewExecutor = thumbnailExecutor();
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'compress.target_size' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.job.metrics).toMatchObject({ attempts: 1, finalBytes: 120, strategy: 'printer' });
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.OUTPUT)).toHaveLength(1);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.PREVIEW)).toHaveLength(1);
      expect(fixture.state.job.warnings).toEqual([]);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally { await fixture.cleanup(); }
  });

  it('records TARGET_NOT_REACHED for PDF target-size and cleans workDir', async () => {
    const pdf = Buffer.from('%PDF-1.7\nfixture\n');
    const executor = vi.fn<PdfCompressExecutor>(async (command, args = []) => {
      if (command === 'pdfinfo') return { stdout: 'Encrypted: no\n', stderr: '', exitCode: 0, signal: null };
      if (command === 'qpdf' && args[0] === '--check') return { stdout: '', stderr: '', exitCode: 0, signal: null };
      if (command === 'qpdf' && args[0] === '--show-npages') return { stdout: '1\n', stderr: '', exitCode: 0, signal: null };
      if (command === 'gs') {
        const output = args.find((value) => value.startsWith('-sOutputFile='));
        if (output !== undefined) await writeFile(output.slice('-sOutputFile='.length), Buffer.concat([pdf, Buffer.alloc(120 - pdf.length, 1)]));
      }
      return { stdout: '', stderr: '', exitCode: 0, signal: null };
    });
    const fixture = await makeFixture(createGhostscriptPdfTargetSizeAdapter(executor), { operation: 'compress.target_size', fixtureBytes: pdf, originalName: 'besar.pdf', mime: 'application/pdf' });
    fixture.state.job.options = { targetBytes: 10, maxAttempts: 2 };
    fixture.dependencies.pdfExecutor = executor;
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'compress.target_size' }, fixture.dependencies);
      expect(fixture.state.job.warnings).toEqual([expect.objectContaining({ code: 'TARGET_NOT_REACHED' })]);
      expect(fixture.state.job.metrics).toMatchObject({ attempts: 2, finalBytes: 120 });
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally { await fixture.cleanup(); }
  });

  it('extracts mixed ZIP contents and persists a distinct thumbnail for each image', async () => {
    const png = await sharp({ create: { width: 12, height: 8, channels: 3, background: '#f00' } }).png().toBuffer();
    const jpeg = await sharp({ create: { width: 8, height: 12, channels: 3, background: '#00f' } }).jpeg().toBuffer();
    const fixture = await makeFixture(archiveZipExtractAdapter, {
      operation: 'archive.zip_extract',
      originalName: 'campuran.zip',
      mime: 'application/zip',
      fixtureBytes: zipPackage([
        { name: 'foto.png', contents: png },
        { name: 'foto.jpg', contents: jpeg },
        { name: 'catatan.txt', contents: 'Catatan arsip.' }
      ])
    });
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'archive.zip_extract' }, fixture.dependencies);
      const outputs = fixture.state.outputs.filter((file) => file.role === FileRole.OUTPUT);
      const previews = fixture.state.outputs.filter((file) => file.role === FileRole.PREVIEW);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(outputs.map((file) => file.originalName)).toEqual(['foto.png', 'foto.jpg', 'catatan.txt']);
      expect(previews).toHaveLength(2);
      for (const [name, width, height] of [['foto.png', 12, 8], ['foto.jpg', 8, 12]] as const) {
        const output = outputs.find((file) => file.originalName === name);
        const preview = previews.find((file) => file.sourceFileId === output?.id);
        expect(preview).toMatchObject({ mime: 'image/webp', width, height });
        const bytes = await readBuffer(await fixture.storage.getStream(String(preview?.storageKey)));
        expect(await sharp(bytes).metadata()).toMatchObject({ format: 'webp', width, height });
      }
      const note = outputs.find((file) => file.originalName === 'catatan.txt');
      const noteBytes = await readBuffer(await fixture.storage.getStream(String(note?.storageKey)));
      expect(noteBytes.toString('utf8')).toBe('Catatan arsip.');
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('splits a PDF into a ZIP, persists the archive, and cleans workDir', async () => {
    const pdf = Buffer.from('%PDF-1.7\nfixture\n');
    const executor = vi.fn<PdfCompressExecutor>(async (command, args = []) => {
      if (command !== 'qpdf') throw new Error(`unexpected command: ${command}`);
      if (args[0] === '--check') return { stdout: '', stderr: '', exitCode: 0, signal: null };
      if (args[0] === '--show-npages') {
        return { stdout: args[1]?.includes('.split-') === true ? '2\n' : '3\n', stderr: '', exitCode: 0, signal: null };
      }
      if (args[1] === '--pages') {
        const output = args.at(-1);
        if (output !== undefined) await writeFile(output, pdf);
        return { stdout: '', stderr: '', exitCode: 0, signal: null };
      }
      throw new Error('unexpected qpdf arguments');
    });
    const fixture = await makeFixture(createQpdfPdfSplitAdapter(executor), {
      operation: 'pdf.split', fixtureBytes: pdf, originalName: 'laporan.pdf', mime: 'application/pdf'
    });
    // The worker stores local inputs without a .pdf extension; match the QPDF subcommand position.
    fixture.state.job.options = { mode: 'ranges', ranges: '1-2' };
    fixture.dependencies.pdfExecutor = executor;
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'pdf.split' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.OUTPUT)).toHaveLength(1);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.PREVIEW)).toHaveLength(0);
      expect(fixture.state.outputs[0]).toMatchObject({ mime: 'application/zip', originalName: 'laporan-split.zip' });
      expect(await fixture.storage.exists(String(fixture.state.outputs[0]?.storageKey))).toBe(true);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally { await fixture.cleanup(); }
  });

  it('rejects invalid split ranges before transformation in the worker', async () => {
    const pdf = Buffer.from('%PDF-1.7\nfixture\n');
    let transformed = false;
    const executor = vi.fn<PdfCompressExecutor>(async (command, args = []) => {
      if (command !== 'qpdf') throw new Error(`unexpected command: ${command}`);
      if (args[0] === '--check') return { stdout: '', stderr: '', exitCode: 0, signal: null };
      if (args[0] === '--show-npages') return { stdout: '3\n', stderr: '', exitCode: 0, signal: null };
      if (args[1] === '--pages') { transformed = true; return { stdout: '', stderr: '', exitCode: 0, signal: null }; }
      throw new Error('unexpected qpdf arguments');
    });
    const fixture = await makeFixture(createQpdfPdfSplitAdapter(executor), {
      operation: 'pdf.split', fixtureBytes: pdf, originalName: 'invalid.pdf', mime: 'application/pdf'
    });
    fixture.state.job.options = { mode: 'ranges', ranges: '1-4' };
    try {
      await expect(processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'pdf.split' }, fixture.dependencies))
        .rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
      expect(transformed).toBe(false);
      expect(fixture.state.job.status).toBe(JobStatus.FAILED);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally { await fixture.cleanup(); }
  });

  it('extracts PDF pages, persists the PDF preview, and cleans workDir', async () => {
    const pdf = Buffer.from('%PDF-1.7\nfixture\n');
    const executor = vi.fn<PdfCompressExecutor>(async (command, args = []) => {
      if (command !== 'qpdf') throw new Error(`unexpected command: ${command}`);
      if (args[0] === '--check') return { stdout: '', stderr: '', exitCode: 0, signal: null };
      if (args[0] === '--show-npages') {
        return { stdout: args[1]?.includes('extracted.pdf') === true ? '2\n' : '3\n', stderr: '', exitCode: 0, signal: null };
      }
      if (args[1] === '--pages') {
        const output = args.at(-1);
        if (output !== undefined) await writeFile(output, pdf);
        return { stdout: '', stderr: '', exitCode: 0, signal: null };
      }
      throw new Error('unexpected qpdf arguments');
    });
    const fixture = await makeFixture(createQpdfPdfExtractPagesAdapter(executor), {
      operation: 'pdf.extract_pages', fixtureBytes: pdf, originalName: 'laporan.pdf', mime: 'application/pdf'
    });
    fixture.state.job.options = { ranges: '1-2' };
    fixture.dependencies.pdfExecutor = executor;
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'pdf.extract_pages' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.OUTPUT)).toHaveLength(1);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.PREVIEW)).toHaveLength(1);
      expect(fixture.state.outputs.find((output) => output.role === FileRole.OUTPUT)).toMatchObject({ mime: 'application/pdf', pageCount: 2 });
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally { await fixture.cleanup(); }
  });

  it('rotates selected PDF pages, verifies pdfinfo rotations, previews, and cleans workDir', async () => {
    const pdf = Buffer.from('%PDF-1.7\nfixture\n');
    const executor = vi.fn<PdfCompressExecutor>(async (command, args = []) => {
      if (command === 'qpdf') {
        if (args[0] === '--check') return { stdout: '', stderr: '', exitCode: 0, signal: null };
        if (args[0] === '--show-npages') return { stdout: '3\n', stderr: '', exitCode: 0, signal: null };
        if (args[1]?.startsWith('--rotate=')) {
          const output = args.at(-1);
          if (output !== undefined) await writeFile(output, pdf);
          return { stdout: '', stderr: '', exitCode: 0, signal: null };
        }
      }
      if (command === 'pdfinfo') {
        const output = args.at(-1)?.includes('rotated.pdf') === true;
        return {
          stdout: output ? 'Page 1 rot: 90\nPage 2 rot: 90\nPage 3 rot: 0\n' : 'Page 1 rot: 0\nPage 2 rot: 0\nPage 3 rot: 0\n',
          stderr: '', exitCode: 0, signal: null
        };
      }
      throw new Error('unexpected engine arguments');
    });
    const fixture = await makeFixture(createQpdfPdfRotateAdapter(executor), {
      operation: 'pdf.rotate', fixtureBytes: pdf, originalName: 'laporan.pdf', mime: 'application/pdf'
    });
    fixture.state.job.options = { angle: 90, ranges: '1-2' };
    fixture.dependencies.pdfExecutor = executor;
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'pdf.rotate' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.OUTPUT)).toHaveLength(1);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.PREVIEW)).toHaveLength(1);
      expect(fixture.state.outputs.find((output) => output.role === FileRole.OUTPUT)).toMatchObject({ mime: 'application/pdf', pageCount: 3 });
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally { await fixture.cleanup(); }
  });

  it.each([
    { operation: 'pdf.watermark', limit: 100, pageCount: 51, status: JobStatus.COMPLETED, errorCode: null },
    { operation: 'pdf.watermark', limit: 100, pageCount: 101, status: JobStatus.FAILED, errorCode: ErrorCode.RESOURCE_LIMIT },
    { operation: 'pdf.ocr', limit: 100, pageCount: 50, status: JobStatus.COMPLETED, errorCode: null },
    { operation: 'pdf.ocr', limit: 100, pageCount: 51, status: JobStatus.FAILED, errorCode: ErrorCode.RESOURCE_LIMIT },
    { operation: 'pdf.ocr', limit: 20, pageCount: 21, status: JobStatus.FAILED, errorCode: ErrorCode.RESOURCE_LIMIT }
  ] as const)('verifies $operation output with $pageCount pages (configured limit $limit)', async ({ operation, limit, pageCount, status, errorCode }) => {
    const pdf = await validPdfBytes();
    const adapter = makeAdapter(async (context) => {
      const path = join(context.workDir, 'result.pdf');
      await writeFile(path, pdf);
      return { outputs: [{ path, mime: 'application/pdf', suggestedName: 'result.pdf', role: 'OUTPUT' }], warnings: [] };
    }, operation);
    const fixture = await makeFixture(adapter, {
      operation, fixtureBytes: pdf, originalName: 'laporan.pdf', mime: 'application/pdf'
    });
    fixture.dependencies.config.MAX_PDF_PAGES = limit;
    fixture.dependencies.pdfExecutor = vi.fn<PdfExecutor>(async (_command, args = []) => ({
      stdout: args[0] === '--show-npages' ? `${pageCount}\n` : '', stderr: '', exitCode: 0, signal: null
    }));
    try {
      const processing = processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation }, fixture.dependencies);
      if (status === JobStatus.COMPLETED) await processing;
      else await expect(processing).rejects.toMatchObject({ code: ErrorCode.RESOURCE_LIMIT });
      expect(fixture.state.job.status).toBe(status);
      expect(fixture.state.job.errorCode ?? null).toBe(errorCode ?? null);
      if (status === JobStatus.COMPLETED) {
        expect(fixture.state.outputs.find((output) => output.role === FileRole.OUTPUT)).toMatchObject({ mime: 'application/pdf', pageCount });
        expect(fixture.state.outputs.filter((output) => output.role === FileRole.PREVIEW)).toHaveLength(1);
      } else {
        expect(fixture.state.outputs).toHaveLength(0);
      }
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally { await fixture.cleanup(); }
  });

  it('watermarks selected pages, persists a PDF preview, and verifies page count', async () => {
    const pdf = Buffer.from('JVBERi0xLjcKJYGBgYEKCjYgMCBvYmoKPDwKL0ZpbHRlciAvRmxhdGVEZWNvZGUKL1R5cGUgL09ialN0bQovTiA1Ci9GaXJzdCAyNgovTGVuZ3RoIDI3NAo+PgpzdHJlYW0KeJzVUk1LxDAQvedXzFFPmSZp2pVS0HZ7EWFZPCl7CNuwFGQj/QD9975sdhUP4sGTCS9f82YyyZuMmBTlTJpKQ4ZyXVJONtNUVUI+vr96kht38JOQ90M/0TM4TFtw4rgTsgnLcSYl6lp8eTRudi/hIJIrZZF8YWzG0C97P1LVrbuOuWBmawDLrFrMDbACFPawqRJroDBn4KzQzPoWti7BFskn2k/c/Oy/xgyujZw2cU2Z9p/3xrvWKYb6LZ9VLeRD6Fs3e7pqbxQrmymlOTdoT9f4jtG7Ofzfx53yH8Lxxxd+0znKG0UePWogqSy3fgrLuIfs4NXxv3w/uLvwhtphdGRMyAC18+dQMYy+hPoA7pijsAplbmRzdHJlYW0KZW5kb2JqCgo3IDAgb2JqCjw8Ci9TaXplIDgKL1Jvb3QgMiAwIFIKL0luZm8gMyAwIFIKL0ZpbHRlciAvRmxhdGVEZWNvZGUKL1R5cGUgL1hSZWYKL0xlbmd0aCAzNgovVyBbIDEgMiAyIF0KL0luZGV4IFsgMCA4IF0KPj4Kc3RyZWFtCnicFcSxDQAgDAMwpyBmzubronowusthylTTmnZckscHT1YCzAplbmRzdHJlYW0KZW5kb2JqCgpzdGFydHhyZWYKMzkyCiUlRU9G', 'base64');
    const fixture = await makeFixture(createPdfWatermarkAdapter(), {
      operation: 'pdf.watermark', fixtureBytes: pdf, originalName: 'laporan.pdf', mime: 'application/pdf'
    });
    fixture.state.job.options = { text: 'DRAFT', position: 'center', opacity: 0.25, rotation: -30, ranges: '2' };
    fixture.dependencies.pdfExecutor = async (command, args = []) => {
      if (command !== 'qpdf') throw new Error(`unexpected command: ${command}`);
      if (args[0] === '--check') return { stdout: '', stderr: '', exitCode: 0, signal: null };
      if (args[0] === '--show-npages') return { stdout: '2\n', stderr: '', exitCode: 0, signal: null };
      throw new Error('unexpected qpdf arguments');
    };
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'pdf.watermark' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.OUTPUT)).toHaveLength(1);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.PREVIEW)).toHaveLength(1);
      expect(fixture.state.outputs.find((output) => output.role === FileRole.OUTPUT)).toMatchObject({ mime: 'application/pdf', pageCount: 2 });
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally { await fixture.cleanup(); }
  });

  it('merges PDFs in position order, verifies pages, previews, and cleans workDir', async () => {
    const pdf = Buffer.from('%PDF-1.7\nfixture\n');
    const executor = vi.fn<PdfCompressExecutor>(async (command, args = []) => {
      if (command === 'qpdf' && args[0] === '--check') return { stdout: '', stderr: '', exitCode: 0, signal: null };
      if (command === 'qpdf' && args[0] === '--show-npages') {
        return { stdout: args[1]?.endsWith('merged.pdf') === true ? '60\n' : '30\n', stderr: '', exitCode: 0, signal: null };
      }
      if (command === 'qpdf' && args[0] === '--empty') { const output = args.at(-1); if (output) await writeFile(output, pdf); }
      return { stdout: '', stderr: '', exitCode: 0, signal: null };
    });
    const fixture = await makeBatchFixture(createQpdfPdfMergeAdapter(executor), [{ originalName: 'kedua.pdf' }]);
    fixture.state.job.operation = 'pdf.merge';
    fixture.dependencies.config.MAX_PDF_PAGES = 60;
    const inputs = fixture.state.job.inputs as Array<{ file: { mime: string; storageKey: string; sizeBytes: bigint } }>;
    inputs.forEach((entry) => { entry.file.mime = 'application/pdf'; entry.file.sizeBytes = BigInt(pdf.length); });
    for (const entry of inputs) {
      await fixture.storage.delete(entry.file.storageKey).catch(() => undefined);
      await fixture.storage.put(entry.file.storageKey, Readable.from([pdf]), { maxBytes: 1_000_000 });
    }
    fixture.dependencies.pdfExecutor = executor;
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'pdf.merge' }, fixture.dependencies);
      const merge = executor.mock.calls.find(([command, args]) => command === 'qpdf' && args?.[0] === '--empty');
      const mergeArgs = merge?.[1];
      expect(mergeArgs?.[0]).toBe('--empty');
      expect(mergeArgs?.[1]).toBe('--pages');
      expect(mergeArgs?.[2]).toMatch(/file-0[\\\\/]input-/u);
      expect(mergeArgs?.[3]).toMatch(/file-1[\\\\/]input-/u);
      expect(mergeArgs?.[4]).toBe('--');
      expect(mergeArgs?.[5]).toContain('merged.pdf');
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.OUTPUT)).toHaveLength(1);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.PREVIEW)).toHaveLength(1);
      expect(fixture.state.outputs.find((output) => output.role === FileRole.OUTPUT)?.pageCount).toBe(60);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally { await fixture.cleanup(); }
  });

  it('reorders, deletes, and rotates PDF pages, then persists a verified output and cleans workDir', async () => {
    const pdf = Buffer.from('%PDF-1.7\nfixture\n');
    const executor = vi.fn<PdfCompressExecutor>(async (command, args = []) => {
      if (command !== 'qpdf') throw new Error(`unexpected engine: ${command}`);
      if (args[0] === '--check') return { stdout: '', stderr: '', exitCode: 0, signal: null };
      if (args[0] === '--show-npages') {
        const output = args[1] ?? '';
        return { stdout: output.includes('.reordered-source') || output.endsWith('laporan-reordered.pdf') ? '2\n' : '3\n', stderr: '', exitCode: 0, signal: null };
      }
      if (args[1] === '--pages' || args.some((arg) => arg.startsWith('--rotate='))) {
        const output = args.at(-1);
        if (output !== undefined) await writeFile(output, pdf);
        return { stdout: '', stderr: '', exitCode: 0, signal: null };
      }
      throw new Error('unexpected qpdf arguments');
    });
    const fixture = await makeFixture(createQpdfPdfReorderAdapter(executor), {
      operation: 'pdf.reorder', fixtureBytes: pdf, originalName: 'laporan.pdf', mime: 'application/pdf'
    });
    fixture.state.job.options = { pages: [{ page: 3, rotation: 90 }, { page: 1, rotation: 0 }] };
    fixture.dependencies.pdfExecutor = executor;
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'pdf.reorder' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.OUTPUT)).toHaveLength(1);
      expect(fixture.state.outputs.filter((output) => output.role === FileRole.PREVIEW)).toHaveLength(1);
      expect(fixture.state.outputs.find((output) => output.role === FileRole.OUTPUT)).toMatchObject({ mime: 'application/pdf', pageCount: 2 });
      expect(executor.mock.calls.some(([, args]) => args?.includes('3,1'))).toBe(true);
      expect(executor.mock.calls.some(([, args]) => args?.includes('--rotate=+90:1'))).toBe(true);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally { await fixture.cleanup(); }
  });

  it('processes searchable OCR PDFs through the heavy adapter, persists preview and warning, and cleans workDir', async () => {
    const pdf = Buffer.from('%PDF-1.7\nfixture\n');
    const slotsDuringOcr: number[] = [];
    let semaphore: Semaphore | undefined;
    const ocrExecutor = vi.fn(async (command: string, args: readonly string[] = [], _options?: SafeExecOptions): Promise<SafeExecResult> => {
      if (command === 'pdfinfo') return { stdout: 'Pages: 1\nEncrypted: no\n', stderr: '', exitCode: 0, signal: null };
      if (command === 'qpdf' && args[0] === '--show-npages') return { stdout: '1\n', stderr: '', exitCode: 0, signal: null };
      if (command === 'ocrmypdf') {
        if (semaphore !== undefined) slotsDuringOcr.push(semaphore.availableSlots());
        await writeFile(args.at(-1) as string, pdf);
      }
      if (command === 'pdftotext') return { stdout: 'few words', stderr: '', exitCode: 0, signal: null };
      return { stdout: '', stderr: '', exitCode: 0, signal: null };
    });
    const fixture = await makeFixture(createPdfOcrAdapter(ocrExecutor), {
      operation: 'pdf.ocr', fixtureBytes: pdf, originalName: 'document.pdf', mime: 'application/pdf'
    });
    fixture.state.job.options = { language: 'ind+eng' };
    fixture.dependencies.config.TIMEOUT_PDF_OCR_S = 17;
    fixture.dependencies.pdfExecutor = ocrExecutor;
    semaphore = fixture.dependencies.heavySemaphore;
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'pdf.ocr' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.outputs).toEqual(expect.arrayContaining([
        expect.objectContaining({ role: FileRole.OUTPUT, mime: 'application/pdf', originalName: 'document-searchable.pdf', pageCount: 1 }),
        expect.objectContaining({ role: FileRole.PREVIEW, mime: 'image/png' })
      ]));
      expect(await Promise.all(fixture.state.outputs.map((output) => fixture.storage.exists(String(output.storageKey))))).toEqual([true, true]);
      expect(fixture.state.job.warnings).toEqual([expect.objectContaining({ code: 'LOW_OCR_TEXT' })]);
      expect(ocrExecutor.mock.calls.find(([command]) => command === 'ocrmypdf')?.[2]).toMatchObject({ timeoutMs: 17_000 });
      expect(slotsDuringOcr).toEqual([0]);
      expect(fixture.dependencies.heavySemaphore.availableSlots()).toBe(1);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('persists PDF-to-TXT output and OCR suggestion, then cleans workDir', async () => {
    const pdf = Buffer.from('%PDF-1.7\nfixture\n');
    const executor = vi.fn(async (command: string, args: readonly string[] = []): Promise<SafeExecResult> => {
      if (command === 'qpdf' && args[0] === '--show-npages') return { stdout: '1\n', stderr: '', exitCode: 0, signal: null };
      if (command === 'pdftotext') await writeFile(args.at(-1) as string, 'hasil');
      return { stdout: '', stderr: '', exitCode: 0, signal: null };
    });
    const adapter = createPopplerPdfToTextAdapter(executor);
    const fixture = await makeFixture(adapter, {
      operation: 'pdf.to_txt', fixtureBytes: pdf, originalName: 'laporan.pdf', mime: 'application/pdf'
    });
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'pdf.to_txt' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      expect(fixture.state.job.warnings).toEqual([expect.objectContaining({ code: 'OCR_SUGGESTED' })]);
      const output = fixture.state.outputs.find((file) => file.role === FileRole.OUTPUT);
      expect(output).toMatchObject({ mime: 'text/plain; charset=utf-8', originalName: 'laporan.txt' });
      expect(await fixture.storage.exists(String(output?.storageKey))).toBe(true);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('renders PDF pages to ordered ZIP and persists each image preview', async () => {
    const pdf = Buffer.from('%PDF-1.7\nfixture\n');
    const executor = vi.fn<PdfCompressExecutor>(async (command, args = []) => {
      if (command === 'qpdf' && args[0] === '--check') return { stdout: '', stderr: '', exitCode: 0, signal: null };
      if (command === 'qpdf' && args[0] === '--show-npages') return { stdout: '3\n', stderr: '', exitCode: 0, signal: null };
      if (command === 'pdftoppm') {
        const prefix = args.at(-1) as string;
        const page = Number(args[args.indexOf('-f') + 1]);
        await sharp({ create: { width: 2, height: 2, channels: 4, background: { r: page * 20, g: 100, b: 160, alpha: 1 } } }).png().toFile(`${prefix}-${page}.png`);
        return { stdout: '', stderr: '', exitCode: 0, signal: null };
      }
      throw new Error('unexpected engine arguments');
    });
    const fixture = await makeFixture(createPopplerPdfToImagesAdapter(executor), {
      operation: 'pdf.to_images', fixtureBytes: pdf, originalName: 'laporan.pdf', mime: 'application/pdf'
    });
    fixture.state.job.options = { format: 'png', dpi: 72, ranges: '3,1' };
    try {
      await processJob({ jobId: fixture.jobId, userId: String(fixture.state.job.userId), operation: 'pdf.to_images' }, fixture.dependencies);
      expect(fixture.state.job.status).toBe(JobStatus.COMPLETED);
      const outputs = fixture.state.outputs.filter((output) => output.role === FileRole.OUTPUT);
      const previews = fixture.state.outputs.filter((output) => output.role === FileRole.PREVIEW);
      expect(outputs).toHaveLength(1);
      expect(outputs[0]).toMatchObject({ mime: 'application/zip', originalName: 'laporan-images.zip' });
      expect(previews).toHaveLength(2);
      expect(previews.map((output) => output.originalName)).toEqual(['laporan-001.png', 'laporan-002.png']);
      expect(await Promise.all(previews.map((output) => fixture.storage.exists(String(output.storageKey))))).toEqual([true, true]);
      expect(executor.mock.calls.filter(([command]) => command === 'pdftoppm').map(([, args]) => args?.[args.indexOf('-f') + 1])).toEqual(['1', '3']);
      expect(await isPresent(fixture.workDir)).toBe(false);
    } finally { await fixture.cleanup(); }
  });
});
