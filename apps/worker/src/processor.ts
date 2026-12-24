import { createReadStream } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';

import {
  AppError,
  ErrorCode,
  MAX_MAGIC_SCAN_BYTES,
  MAX_SVG_RASTER_EDGE,
  createStorageKey,
  detectMagicBytes,
  detectMagicBytesFromParts,
  toAppError,
  type Adapter,
  type AdapterInputFile,
  type AdapterRegistry,
  type BerkaslyConfig,
  type Logger,
  type ProcessingLimits,
  safeExec,
  createGotenbergDocToPdfAdapter,
  type StorageDriver
} from '@berkasly/core';
import { FileRole, JobStatus, type Prisma, type PrismaClient } from '@berkasly/db';

import { Semaphore } from './semaphore.js';
import { createPdfThumbnail, verifyPdf } from './verify/pdf.js';
import { createImageThumbnail } from './verify/image.js';
import { MAX_OFFICE_OUTPUT_BYTES, verifyOutput, type VerifiedOutput } from './verify.js';

interface StoredFileRecord {
  id: string;
  userId: string;
  role: FileRole;
  originalName: string;
  storageKey: string;
  mime: string;
  sizeBytes: bigint;
  expiresAt: Date | null;
  deletedAt: Date | null;
}

interface LoadedJob {
  id: string;
  userId: string;
  operation: string;
  status: JobStatus;
  options: unknown;
  inputs: Array<{ fileId: string; position: number; file: StoredFileRecord }>;
}

interface LoadedProcessingInput {
  input: LoadedJob['inputs'][number];
  file: StoredFileRecord;
  loaded: AdapterInputFile;
  workDir: string;
}

type ProcessorDatabase = Pick<PrismaClient, 'job' | 'storedFile' | 'user'>;
type ProcessorConfig = Pick<BerkaslyConfig,
  'WORK_DIR' | 'MAX_UPLOAD_MB' | 'MAX_BATCH_FILES' | 'MAX_PDF_PAGES'
  | 'MAX_IMAGE_MEGAPIXELS' | 'ZIP_MAX_ENTRIES' | 'ZIP_MAX_RATIO' | 'ZIP_MAX_TOTAL_MB'
  | 'OUTPUT_TTL_HOURS' | 'GOTENBERG_URL' | 'TIMEOUT_DOC_TO_PDF_S' | 'TIMEOUT_PDF_COMPRESS_S'
  | 'TIMEOUT_IMAGE_S' | 'TIMEOUT_PDF_TO_IMAGES_S' | 'TIMEOUT_PDF_OCR_S' | 'TIMEOUT_PDF_TO_OFFICE_S' | 'TIMEOUT_TARGET_SIZE_S'
>;

export interface ProcessorDependencies {
  database: ProcessorDatabase;
  storage: StorageDriver;
  registry: AdapterRegistry;
  heavySemaphore: Semaphore;
  logger: Logger;
  config: ProcessorConfig;
  pdfExecutor?: typeof safeExec;
  previewExecutor?: typeof safeExec;
  officePreviewAdapter?: Adapter<Record<string, never>>;
  getSecret(jobId: string): Promise<string | null>;
  now?: () => Date;
}

const JOB_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const ARCHIVE_TIMEOUT_SECONDS = 120;
const OFFICE_MIMES = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation'
]);

const SAFE_MESSAGES: Partial<Record<ErrorCode, string>> = {
  [ErrorCode.UNSUPPORTED_TYPE]: 'Operasi atau format file tidak didukung.',
  [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
  [ErrorCode.FILE_TOO_LARGE]: 'Ukuran file melebihi batas yang diizinkan.',
  [ErrorCode.TOO_MANY_FILES]: 'Jumlah file melebihi batas yang diizinkan.',
  [ErrorCode.TOO_MANY_PAGES]: 'Jumlah halaman melebihi batas yang diizinkan.',
  [ErrorCode.IMAGE_TOO_LARGE]: 'Dimensi gambar melebihi batas yang diizinkan.',
  [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
  [ErrorCode.PASSWORD_PROTECTED]: 'File terlindungi kata sandi.',
  [ErrorCode.INVALID_PASSWORD]: 'Kata sandi PDF tidak benar.',
  [ErrorCode.SECRET_UNAVAILABLE]: 'Kata sandi tidak tersedia atau telah kedaluwarsa. Buat job baru.',
  [ErrorCode.ENGINE_UNAVAILABLE]: 'Engine pemrosesan tidak tersedia.',
  [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.',
  [ErrorCode.TIMEOUT]: 'Pemrosesan melewati batas waktu.',
  [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.',
  [ErrorCode.CANCELLED]: 'Pekerjaan dibatalkan.',
  [ErrorCode.NOT_FOUND]: 'File atau job tidak ditemukan.',
  [ErrorCode.VALIDATION_FAILED]: 'Data job tidak valid.',
  [ErrorCode.CONFLICT]: 'Status job berubah dan tidak dapat diproses.',
  [ErrorCode.INTERNAL]: 'Terjadi kesalahan internal.'
};

function safeWorkerError(error: unknown, timedOut = false, aborted = false, fileName?: string): AppError {
  if (timedOut) return new AppError(ErrorCode.TIMEOUT, SAFE_MESSAGES[ErrorCode.TIMEOUT] ?? 'Pemrosesan gagal.');
  if (aborted) return new AppError(ErrorCode.CANCELLED, SAFE_MESSAGES[ErrorCode.CANCELLED] ?? 'Pekerjaan dibatalkan.');
  const appError = toAppError(error);
  const detailName = typeof appError.details?.fileName === 'string' ? appError.details.fileName : undefined;
  const safeName = detailName === undefined && fileName === undefined
    ? undefined
    : safeOutputName(detailName ?? fileName ?? 'input', 'input');
  const includeName = safeName !== undefined
    && (appError.code === ErrorCode.CORRUPT_FILE || appError.code === ErrorCode.PASSWORD_PROTECTED);
  const message = SAFE_MESSAGES[appError.code] ?? 'Terjadi kesalahan internal.';
  return new AppError(appError.code, includeName ? `${safeName}: ${message}` : message, includeName ? { details: { fileName: safeName } } : {});
}

function timeoutSecondsForOperation(operation: string, config: ProcessorConfig): number {
  if (operation === 'doc.to_pdf' || operation === 'html.to_pdf') return config.TIMEOUT_DOC_TO_PDF_S;
  if (operation === 'pdf.compress') return config.TIMEOUT_PDF_COMPRESS_S;
  if (operation === 'compress.target_size') return config.TIMEOUT_TARGET_SIZE_S;
  if (operation === 'pdf.to_images') return config.TIMEOUT_PDF_TO_IMAGES_S;
  if (operation === 'pdf.to_txt') return config.TIMEOUT_PDF_TO_IMAGES_S;
  if (operation === 'pdf.ocr') return config.TIMEOUT_PDF_OCR_S;
  if (operation === 'pdf.to_docx' || operation === 'pdf.to_xlsx') return config.TIMEOUT_PDF_TO_OFFICE_S;
  if (operation === 'archive.zip_create' || operation === 'archive.zip_extract') return ARCHIVE_TIMEOUT_SECONDS;
  return config.TIMEOUT_IMAGE_S;
}

function limitsFromConfig(config: ProcessorConfig): ProcessingLimits {
  return {
    maxUploadBytes: config.MAX_UPLOAD_MB * 1024 * 1024,
    maxBatchFiles: config.MAX_BATCH_FILES,
    maxPdfPages: config.MAX_PDF_PAGES,
    maxOcrRuntimeMs: config.TIMEOUT_PDF_OCR_S * 1000,
    maxImagePixels: config.MAX_IMAGE_MEGAPIXELS * 1_000_000,
    zipMaxEntries: config.ZIP_MAX_ENTRIES,
    zipMaxRatio: config.ZIP_MAX_RATIO,
    zipMaxTotalBytes: config.ZIP_MAX_TOTAL_MB * 1024 * 1024
  };
}

function safeOutputName(name: string, fallback: string): string {
  const candidate = name
    .replace(/[\u0000-\u001f\u007f]/gu, '')
    .split(/[\\/]/u).at(-1)?.trim() ?? '';
  if (candidate.length === 0 || candidate === '.' || candidate === '..') return fallback;
  return Array.from(candidate).slice(0, 255).join('');
}

async function loadJob(database: ProcessorDatabase, jobId: string): Promise<LoadedJob | null> {
  return database.job.findUnique({
    where: { id: jobId },
    include: { inputs: { include: { file: true }, orderBy: { position: 'asc' } } }
  }) as unknown as Promise<LoadedJob | null>;
}

async function currentStatus(database: ProcessorDatabase, jobId: string): Promise<JobStatus | null> {
  const job = await database.job.findUnique({ where: { id: jobId }, select: { status: true } });
  return (job as { status: JobStatus } | null)?.status ?? null;
}

async function ensureRunning(database: ProcessorDatabase, jobId: string): Promise<void> {
  const status = await currentStatus(database, jobId);
  if (status === JobStatus.CANCELLED) throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
  if (status !== JobStatus.RUNNING) throw new AppError(ErrorCode.CONFLICT, 'Status job berubah dan tidak dapat diproses.');
}

async function updateStage(database: ProcessorDatabase, jobId: string, stage: string): Promise<void> {
  const result = await database.job.updateMany({ where: { id: jobId, status: JobStatus.RUNNING }, data: { stage } });
  if (result.count === 0) await ensureRunning(database, jobId);
}

async function updateFileProgress(
  database: ProcessorDatabase,
  jobId: string,
  metrics: Record<string, number | string>,
  index: number,
  fileId: string,
  fileName: string,
  status: 'processing' | 'completed' | 'failed'
): Promise<void> {
  const raw = typeof metrics.fileProgress === 'string' ? metrics.fileProgress : '[]';
  let progress: Array<{ index: number; fileId: string; name: string; status: string }> = [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      progress = parsed.filter((value): value is { index: number; fileId: string; name: string; status: string } => {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
        const item = value as Record<string, unknown>;
        return typeof item.index === 'number' && typeof item.fileId === 'string' && typeof item.name === 'string' && typeof item.status === 'string';
      });
    }
  } catch {
    progress = [];
  }
  const existing = progress.find((item) => item.index === index);
  if (existing === undefined) progress.push({ index, fileId, name: safeOutputName(fileName, 'input'), status });
  else existing.status = status;
  progress.sort((left, right) => left.index - right.index);
  metrics.fileProgress = JSON.stringify(progress);
  metrics.filesCompleted = progress.filter((item) => item.status === 'completed').length;
  metrics.currentFileIndex = index;
  metrics.currentFileName = safeOutputName(fileName, 'input');
  const result = await database.job.updateMany({
    where: { id: jobId, status: JobStatus.RUNNING },
    data: { metrics: metrics as unknown as Prisma.InputJsonValue }
  });
  if (result.count === 0) await ensureRunning(database, jobId);
}

async function collectMagicBytes(path: string, start: number, length: number): Promise<Uint8Array> {
  const stream = createReadStream(path, { start, end: start + length - 1 });
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function inspectInput(path: string, stored: StoredFileRecord, maxBytes: number): Promise<AdapterInputFile> {
  const fileStat = await stat(path);
  if (!fileStat.isFile() || fileStat.size <= 0) throw new AppError(ErrorCode.CORRUPT_FILE, 'File kosong atau tidak valid.');
  if (fileStat.size > maxBytes) throw new AppError(ErrorCode.FILE_TOO_LARGE, 'Ukuran file melebihi batas yang diizinkan.');
  const scanBytes = Math.min(fileStat.size, MAX_MAGIC_SCAN_BYTES);
  const prefix = await collectMagicBytes(path, 0, scanBytes);
  const detected = fileStat.size <= MAX_MAGIC_SCAN_BYTES
    ? detectMagicBytes(prefix)
    : detectMagicBytesFromParts(
      prefix,
      await collectMagicBytes(path, Math.max(0, fileStat.size - MAX_MAGIC_SCAN_BYTES), Math.min(fileStat.size, MAX_MAGIC_SCAN_BYTES)),
      fileStat.size
    );
  const compatibleOffice = detected.mime === 'application/zip' && OFFICE_MIMES.has(stored.mime);
  if (detected.mime !== stored.mime && !compatibleOffice) {
    throw new AppError(ErrorCode.TYPE_MISMATCH, 'Format file tidak cocok dengan metadata tersimpan.');
  }
  return { id: stored.id, path, mime: stored.mime, sizeBytes: fileStat.size, originalName: stored.originalName };
}

function bridgeAbort(parent: AbortSignal | undefined, timeoutSeconds: number): {
  controller: AbortController;
  timedOut: () => boolean;
  stop(): void;
} {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutSeconds * 1000);
  const onAbort = (): void => controller.abort();
  parent?.addEventListener('abort', onAbort, { once: true });
  return {
    controller,
    timedOut: () => timedOut,
    stop: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onAbort);
    }
  };
}

async function rollbackOutputs(
  database: ProcessorDatabase,
  storage: StorageDriver,
  outputs: Array<{ id: string; storageKey: string }>,
  logger: Logger,
  jobId: string
): Promise<void> {
  for (const output of outputs) {
    await database.storedFile.delete({ where: { id: output.id } }).catch(() => {
      logger.error({ jobId, errorCode: ErrorCode.INTERNAL }, 'Failed to rollback output record');
    });
    await storage.delete(output.storageKey).catch(() => {
      logger.error({ jobId, errorCode: ErrorCode.INTERNAL }, 'Failed to rollback output storage');
    });
  }
}

async function persistOutputs(
  dependencies: ProcessorDependencies,
  job: LoadedJob,
  outputs: VerifiedOutput[],
  now: Date
): Promise<Array<{ id: string; storageKey: string }>> {
  const created: Array<{ id: string; storageKey: string }> = [];
  const user = await dependencies.database.user.findUnique({
    where: { id: job.userId },
    select: { retentionOutputHours: true }
  });
  const ttlHours = user?.retentionOutputHours ?? dependencies.config.OUTPUT_TTL_HOURS;
  const expiresAt = new Date(now.getTime() + ttlHours * 60 * 60 * 1000);
  const outputIds = new Map<string, ReturnType<typeof randomUUID>>();
  for (const verified of outputs) {
    if (verified.output.role === 'OUTPUT') outputIds.set(verified.output.path, randomUUID());
  }
  try {
    for (const verified of outputs) {
      const id = outputIds.get(verified.output.path) ?? randomUUID();
      const storageKey = createStorageKey(verified.output.role === 'PREVIEW' ? 'previews' : 'outputs', now, id);
      const stored = await dependencies.storage.putFromLocal(storageKey, verified.output.path, {
        maxBytes: verified.mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          || verified.mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          ? MAX_OFFICE_OUTPUT_BYTES
          : dependencies.config.MAX_UPLOAD_MB * 1024 * 1024
      });
      created.push({ id, storageKey });
      const file = await dependencies.database.storedFile.create({
        data: {
          id,
          userId: job.userId,
          role: verified.output.role === 'PREVIEW' ? FileRole.PREVIEW : FileRole.OUTPUT,
          jobId: job.id,
          originalName: safeOutputName(verified.output.suggestedName, `output-${id}`),
          storageKey,
          mime: verified.mime,
          sizeBytes: BigInt(stored.sizeBytes),
          pageCount: verified.pageCount ?? null,
          width: verified.width ?? null,
          height: verified.height ?? null,
          sourceFileId: verified.sourceFileId ?? (verified.sourcePath === undefined ? null : outputIds.get(verified.sourcePath) ?? null),
          sha256: stored.sha256,
          expiresAt
        }
      });
    }
    return created;
  } catch (error) {
    await rollbackOutputs(dependencies.database, dependencies.storage, created, dependencies.logger, job.id);
    throw error;
  }
}

function isFatalPerFileError(error: unknown): boolean {
  const code = toAppError(error).code;
  return code === ErrorCode.CANCELLED
    || code === ErrorCode.TIMEOUT
    || code === ErrorCode.ENGINE_UNAVAILABLE
    || code === ErrorCode.CONFLICT
    || code === ErrorCode.INVALID_PASSWORD
    || code === ErrorCode.SECRET_UNAVAILABLE
    || code === ErrorCode.INTERNAL;
}

function fileFailureWarning(file: Pick<StoredFileRecord, 'id' | 'originalName'>, errorCode: ErrorCode): Prisma.InputJsonValue {
  const safeName = safeOutputName(file.originalName, 'input');
  return {
    code: 'FILE_FAILED',
    message: `${safeName}: ${errorCode}`,
    details: { fileId: file.id, fileName: safeName, errorCode }
  } as Prisma.InputJsonValue;
}

export async function processJob(
  payload: { jobId: string; userId: string; operation: string },
  dependencies: ProcessorDependencies,
  parentSignal?: AbortSignal
): Promise<void> {
  if (!JOB_ID_PATTERN.test(payload.jobId)) throw new AppError(ErrorCode.VALIDATION_FAILED, 'ID job tidak valid.');
  const job = await loadJob(dependencies.database, payload.jobId);
  if (job === null) throw new AppError(ErrorCode.NOT_FOUND, 'Job tidak ditemukan.');
  if (job.userId !== payload.userId || job.operation !== payload.operation) {
    throw new AppError(ErrorCode.NOT_FOUND, 'Job tidak ditemukan.');
  }
  if (job.status === JobStatus.COMPLETED) return;
  if (job.status === JobStatus.CANCELLED) throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
  if (job.status !== JobStatus.QUEUED) throw new AppError(ErrorCode.CONFLICT, 'Job sedang atau sudah diproses.');

  const now = dependencies.now ?? (() => new Date());
  const startedAt = now();
  const claimed = await dependencies.database.job.updateMany({
    where: { id: job.id, status: JobStatus.QUEUED },
    data: { status: JobStatus.RUNNING, stage: 'validating', startedAt, attempts: { increment: 1 } }
  });
  if (claimed.count === 0) {
    const status = await currentStatus(dependencies.database, job.id);
    if (status === JobStatus.CANCELLED) throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
    if (status === JobStatus.COMPLETED) return;
    throw new AppError(ErrorCode.CONFLICT, 'Job sedang atau sudah diproses.');
  }

  const workDir = resolve(dependencies.config.WORK_DIR, job.id);
  const jobAbort = new AbortController();
  const onParentAbort = (): void => jobAbort.abort();
  if (parentSignal?.aborted) jobAbort.abort();
  parentSignal?.addEventListener('abort', onParentAbort, { once: true });
  const cancellationPoll = setInterval(() => {
    void currentStatus(dependencies.database, job.id).then((status) => {
      if (status === JobStatus.CANCELLED) jobAbort.abort();
    }).catch(() => {
      dependencies.logger.warn({ jobId: job.id, errorCode: ErrorCode.INTERNAL }, 'Failed to poll job cancellation status');
    });
  }, 250);
  let release: (() => void) | undefined;
  let createdOutputs: Array<{ id: string; storageKey: string }> = [];
  let timedOut = false;
  let timeoutCheck: (() => boolean) | undefined;
  let warnings: Prisma.InputJsonValue[] = [];
  let metrics: Record<string, number | string> = {
    filesTotal: job.inputs.length,
    filesCompleted: 0,
    fileProgress: JSON.stringify(job.inputs.map((input, index) => ({ index, fileId: input.fileId, name: safeOutputName(input.file.originalName, 'input'), status: 'pending' })))
  };
  let successfulFiles = 0;
  let firstFileError: AppError | undefined;
  let jobSecret: string | undefined;
  let passwordFile: string | undefined;
  try {
    await rm(workDir, { recursive: true, force: true });
    await mkdir(workDir, { recursive: true, mode: 0o700 });
    if (job.operation === 'pdf.protect' || job.operation === 'pdf.unlock') {
      jobSecret = await dependencies.getSecret(job.id) ?? undefined;
      if (jobSecret === undefined) throw new AppError(ErrorCode.SECRET_UNAVAILABLE, SAFE_MESSAGES[ErrorCode.SECRET_UNAVAILABLE] ?? 'Kata sandi tidak tersedia.');
      if (job.operation === 'pdf.protect') {
        passwordFile = join(workDir, 'qpdf-worker.password');
        await writeFile(passwordFile, `${jobSecret}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      }
    }
    const limits = limitsFromConfig(dependencies.config);
    await updateStage(dependencies.database, job.id, 'validating');
    await dependencies.database.job.updateMany({
      where: { id: job.id, status: JobStatus.RUNNING },
      data: { metrics: metrics as unknown as Prisma.InputJsonValue }
    });
    if (jobAbort.signal.aborted) throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
    if (job.inputs.length === 0 || job.inputs.length > limits.maxBatchFiles) {
      throw new AppError(ErrorCode.TOO_MANY_FILES, 'Jumlah file input tidak valid.');
    }

    const currentTime = now();
    const loadedInputs: LoadedProcessingInput[] = [];
    for (const input of job.inputs) {
      const file = input.file;
      try {
        if (file.role !== FileRole.ORIGINAL || file.deletedAt !== null || (file.expiresAt !== null && file.expiresAt <= currentTime)) {
          throw new AppError(ErrorCode.NOT_FOUND, 'File input tidak tersedia.');
        }
        const inputWorkDir = join(workDir, `file-${input.position}`);
        await mkdir(inputWorkDir, { recursive: true, mode: 0o700 });
        const localPath = join(inputWorkDir, `input-${file.id}`);
        await dependencies.storage.copyToLocal(file.storageKey, localPath);
        loadedInputs.push({ input, file, loaded: await inspectInput(localPath, file, limits.maxUploadBytes), workDir: inputWorkDir });
      } catch (error) {
        const appError = toAppError(error);
        if (isFatalPerFileError(error)) throw error;
        firstFileError ??= safeWorkerError(error, false, false, file.originalName);
        warnings.push(fileFailureWarning(file, appError.code));
        await updateFileProgress(dependencies.database, job.id, metrics, input.position, file.id, file.originalName, 'failed');
      }
    }

    const parsedOptions = job.options;
    const prepared: Array<{
      file: StoredFileRecord;
      loaded: AdapterInputFile;
      inputs: AdapterInputFile[];
      adapter: Adapter;
      options: unknown;
      workDir: string;
    }> = [];
    if (job.operation === 'image.to_pdf' || job.operation === 'pdf.merge' || job.operation === 'archive.zip_create') {
      if (loadedInputs.length !== job.inputs.length) {
        throw firstFileError ?? new AppError(ErrorCode.CORRUPT_FILE, 'Satu atau lebih file input tidak dapat dibaca.');
      }
      const first = loadedInputs[0];
      if (first === undefined) throw new AppError(ErrorCode.TOO_MANY_FILES, 'Jumlah file input tidak valid.');
      const aggregateInputs = loadedInputs.map((item) => item.loaded);
      const adapter = dependencies.registry.resolve(job.operation, aggregateInputs);
      const parsed = adapter.optionsSchema.safeParse(parsedOptions);
      if (!parsed.success) throw new AppError(ErrorCode.VALIDATION_FAILED, 'Opsi job tidak valid.');
      prepared.push({
        file: first.file,
        loaded: first.loaded,
        inputs: aggregateInputs,
        adapter,
        options: parsed.data,
        workDir
      });
    } else {
      for (const item of loadedInputs) {
        try {
          const adapter = dependencies.registry.resolve(job.operation, [item.loaded]);
          const parsed = adapter.optionsSchema.safeParse(parsedOptions);
          if (!parsed.success) throw new AppError(ErrorCode.VALIDATION_FAILED, 'Opsi job tidak valid.');
          prepared.push({ file: item.file, loaded: item.loaded, inputs: [item.loaded], adapter, options: parsed.data, workDir: item.workDir });
        } catch (error) {
          if (isFatalPerFileError(error) || toAppError(error).code === ErrorCode.VALIDATION_FAILED) throw error;
          const appError = toAppError(error);
          firstFileError ??= safeWorkerError(error);
          warnings.push(fileFailureWarning(item.file, appError.code));
          const fileIndex = job.inputs.findIndex((input) => input.fileId === item.file.id);
          await updateFileProgress(dependencies.database, job.id, metrics, fileIndex < 0 ? 0 : fileIndex, item.file.id, item.file.originalName, 'failed');
        }
      }
    }

    const heavy = prepared.find((item) => item.adapter.resourceClass === 'heavy');
    if (heavy !== undefined) release = await dependencies.heavySemaphore.acquire(jobAbort.signal);
    for (const item of prepared) {
      if (jobAbort.signal.aborted) throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
      await ensureRunning(dependencies.database, job.id);
      const progressIndex = item.inputs.length > 1 ? item.inputs.findIndex((input) => input.id === item.file.id) : job.inputs.findIndex((input) => input.fileId === item.file.id);
      const fileIndex = progressIndex < 0 ? 0 : progressIndex;
      if (item.inputs.length === 1) await updateFileProgress(dependencies.database, job.id, metrics, fileIndex, item.file.id, item.file.originalName, 'processing');
      const abort = bridgeAbort(jobAbort.signal, timeoutSecondsForOperation(job.operation, dependencies.config));
      timeoutCheck = abort.timedOut;
      try {
        await updateStage(dependencies.database, job.id, 'processing');
        const result = await item.adapter.run({
          jobId: job.id,
          workDir: item.workDir,
          inputs: item.inputs,
          options: item.options,
          ...(jobSecret === undefined ? {} : { secret: jobSecret }),
          signal: abort.controller.signal,
          limits,
          logger: dependencies.logger,
          progress: async (stage) => updateStage(dependencies.database, job.id, stage),
          fileProgress: async (index, status) => {
            const input = item.inputs[index];
            if (input !== undefined) await updateFileProgress(dependencies.database, job.id, metrics, index, input.id, input.originalName, status);
          }
        });
        timedOut = abort.timedOut();
        if (timedOut) throw new AppError(ErrorCode.TIMEOUT, 'Pemrosesan melewati batas waktu.');
        if (jobAbort.signal.aborted) throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
        await ensureRunning(dependencies.database, job.id);
        await updateStage(dependencies.database, job.id, 'verifying');
        const verified: VerifiedOutput[] = [];
        for (const output of result.outputs) {
          const checked = await verifyOutput(output, item.workDir, {
            pdfExecutor: dependencies.pdfExecutor,
            signal: abort.controller.signal,
            maxPdfPages: output.mime === 'application/pdf'
              ? (job.operation === 'pdf.protect' || job.operation === 'pdf.unlock' || job.operation === 'pdf.watermark'
                ? dependencies.config.MAX_PDF_PAGES
                : Math.min(dependencies.config.MAX_PDF_PAGES, 50))
              : dependencies.config.MAX_PDF_PAGES,
            ...(job.operation === 'pdf.protect' && passwordFile !== undefined ? { passwordFile } : {}),
            maxImagePixels: dependencies.config.MAX_IMAGE_MEGAPIXELS * 1_000_000,
            ...(job.operation === 'image.svg_to_raster' ? { maxImageEdge: MAX_SVG_RASTER_EDGE } : {})
          });
          verified.push(checked);
          if (checked.officeTableCount !== undefined) metrics.docxTableCount = checked.officeTableCount;
          if (checked.officeSheetCount !== undefined) metrics.xlsxSheetCount = checked.officeSheetCount;
        }
        if (verified.length === 0) throw new AppError(ErrorCode.OUTPUT_INVALID, 'Adapter tidak menghasilkan output.');
        for (const verifiedOutput of verified) {
          if (verifiedOutput.output.role === 'OUTPUT') verifiedOutput.sourceFileId = item.file.id;
        }
        await ensureRunning(dependencies.database, job.id);
        await updateStage(dependencies.database, job.id, 'previewing');
        const previews: VerifiedOutput[] = [];
        const officeOutputs = verified.filter((output) => output.output.role === 'OUTPUT'
          && (output.mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            || output.mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));
        if (officeOutputs.length > 0) {
          const officePreviewAdapter = dependencies.officePreviewAdapter
            ?? createGotenbergDocToPdfAdapter(dependencies.config.GOTENBERG_URL);
          for (const officeOutput of officeOutputs) {
            const officeInput: AdapterInputFile = {
              id: randomUUID(),
              path: officeOutput.output.path,
              mime: officeOutput.mime,
              sizeBytes: officeOutput.sizeBytes,
              originalName: officeOutput.output.suggestedName
            };
            const previewResult = await officePreviewAdapter.run({
              jobId: job.id,
              workDir: item.workDir,
              inputs: [officeInput],
              options: officePreviewAdapter.optionsSchema.parse({}),
              signal: abort.controller.signal,
              limits,
              logger: dependencies.logger,
              progress: async () => updateStage(dependencies.database, job.id, 'previewing')
            });
            if (previewResult.outputs.length !== 1 || previewResult.outputs[0]?.mime !== 'application/pdf') {
              throw new AppError(ErrorCode.OUTPUT_INVALID, 'Preview PDF hasil Office tidak valid.');
            }
            const pdfOutput = previewResult.outputs[0];
            const preview = await verifyOutput({ ...pdfOutput, role: 'PREVIEW' }, item.workDir, {
              pdfExecutor: dependencies.pdfExecutor,
              signal: abort.controller.signal,
              maxPdfPages: Math.min(dependencies.config.MAX_PDF_PAGES, 50)
            });
            preview.sourcePath = officeOutput.output.path;
            previews.push(preview);
            if (preview.pageCount !== undefined) metrics.resultPageCount = preview.pageCount;
          }
        }
        for (const verifiedOutput of verified) {
          if (verifiedOutput.output.role !== 'OUTPUT' || verifiedOutput.mime !== 'application/pdf') continue;
          let previewSourcePath = verifiedOutput.output.path;
          if (job.operation === 'pdf.protect' && passwordFile !== undefined) {
            previewSourcePath = join(item.workDir, 'protected-preview-source.pdf');
            const decrypted = await (dependencies.pdfExecutor ?? safeExec)('qpdf', [
              `--password-file=${passwordFile}`,
              verifiedOutput.output.path,
              '--decrypt',
              '--',
              previewSourcePath
            ], {
              cwd: item.workDir,
              signal: abort.controller.signal,
              timeoutMs: 60_000,
              maxStdoutBytes: 64 * 1024,
              maxStderrBytes: 64 * 1024
            });
            if (decrypted.exitCode !== 0) throw new AppError(ErrorCode.OUTPUT_INVALID, 'Output PDF hasil proses tidak valid.');
            const decryptedPdf = await verifyPdf(previewSourcePath, dependencies.pdfExecutor, abort.controller.signal, verifiedOutput.pageCount);
            if (decryptedPdf.pageCount !== verifiedOutput.pageCount) throw new AppError(ErrorCode.OUTPUT_INVALID, 'Jumlah halaman preview PDF tidak sesuai.');
          }
          try {
            const thumbnail = await createPdfThumbnail(
              previewSourcePath,
              item.workDir,
              verifiedOutput.output.suggestedName,
              dependencies.previewExecutor,
              abort.controller.signal
            );
            const preview = await verifyOutput(thumbnail, item.workDir, { signal: abort.controller.signal });
            preview.sourcePath = verifiedOutput.output.path;
            previews.push(preview);
          } finally {
            if (previewSourcePath !== verifiedOutput.output.path) await rm(previewSourcePath, { force: true });
          }
        }
        for (const verifiedOutput of verified) {
          if (verifiedOutput.output.role !== 'OUTPUT' || !verifiedOutput.mime.startsWith('image/')) continue;
          if (item.loaded.mime !== 'image/svg+xml') {
            const sourceThumbnail = await createImageThumbnail(
              item.loaded.mime === 'image/heif' ? verifiedOutput.output.path : item.loaded.path,
              item.workDir,
              item.file.originalName,
              `${job.id}-${item.file.id}-source`,
              abort.controller.signal,
              dependencies.config.MAX_IMAGE_MEGAPIXELS * 1_000_000
            );
            const sourcePreview = await verifyOutput(sourceThumbnail, item.workDir, {
              signal: abort.controller.signal,
              maxImagePixels: dependencies.config.MAX_IMAGE_MEGAPIXELS * 1_000_000
            });
            sourcePreview.sourceFileId = item.file.id;
            previews.push(sourcePreview);
          }

          const outputThumbnail = await createImageThumbnail(
            verifiedOutput.output.path,
            item.workDir,
            verifiedOutput.output.suggestedName,
            `${job.id}-${item.file.id}-output`,
            abort.controller.signal,
            dependencies.config.MAX_IMAGE_MEGAPIXELS * 1_000_000
          );
          const outputPreview = await verifyOutput(outputThumbnail, item.workDir, {
            signal: abort.controller.signal,
            maxImagePixels: dependencies.config.MAX_IMAGE_MEGAPIXELS * 1_000_000
          });
          outputPreview.sourcePath = verifiedOutput.output.path;
          previews.push(outputPreview);
        }
        await ensureRunning(dependencies.database, job.id);
        const persisted = await persistOutputs(dependencies, job, [...verified, ...previews], now());
        createdOutputs.push(...persisted);
        successfulFiles += 1;
        warnings.push(...(result.warnings as unknown as Prisma.InputJsonValue[]));
        if (result.metrics !== undefined) metrics = { ...metrics, ...result.metrics };
        if (item.inputs.length === 1) {
          await updateFileProgress(dependencies.database, job.id, metrics, fileIndex, item.file.id, item.file.originalName, 'completed');
        } else {
          const rawProgress = typeof metrics.fileProgress === 'string' ? metrics.fileProgress : '[]';
          let progressItems: Array<{ index: number; fileId: string; name: string; status: string }> = [];
          try {
            const parsed: unknown = JSON.parse(rawProgress);
            if (Array.isArray(parsed)) progressItems = parsed.filter((value): value is { index: number; fileId: string; name: string; status: string } => typeof value === 'object' && value !== null && !Array.isArray(value) && typeof (value as Record<string, unknown>).index === 'number' && typeof (value as Record<string, unknown>).fileId === 'string' && typeof (value as Record<string, unknown>).name === 'string' && typeof (value as Record<string, unknown>).status === 'string');
          } catch { progressItems = []; }
          for (const input of item.inputs) {
            const progressItem = progressItems.find((value) => value.fileId === input.id);
            if (progressItem !== undefined) progressItem.status = 'completed';
          }
          metrics.fileProgress = JSON.stringify(progressItems);
          metrics.filesCompleted = progressItems.filter((value) => value.status === 'completed').length;
          await dependencies.database.job.updateMany({ where: { id: job.id, status: JobStatus.RUNNING }, data: { metrics: metrics as unknown as Prisma.InputJsonValue } });
        }
      } catch (error) {
        timedOut = timedOut || abort.timedOut();
        if (isFatalPerFileError(error)) throw error;
        const appError = toAppError(error);
        firstFileError ??= safeWorkerError(error, timedOut, jobAbort.signal.aborted, item.file.originalName);
        warnings.push(fileFailureWarning(item.file, appError.code));
        await updateFileProgress(dependencies.database, job.id, metrics, fileIndex, item.file.id, item.file.originalName, 'failed');
      } finally {
        abort.stop();
        timeoutCheck = undefined;
      }
    }

    if (successfulFiles === 0) {
      throw firstFileError ?? new AppError(ErrorCode.INTERNAL, 'Terjadi kesalahan internal.');
    }
    await ensureRunning(dependencies.database, job.id);
    const finishedAt = now();
    const durationMs = finishedAt.getTime() - startedAt.getTime();
    metrics.durationMs = durationMs;
    const completed = await dependencies.database.job.updateMany({
      where: { id: job.id, status: JobStatus.RUNNING },
      data: {
        status: JobStatus.COMPLETED,
        stage: null,
        finishedAt,
        warnings: warnings as unknown as Prisma.InputJsonValue,
        metrics: metrics as unknown as Prisma.InputJsonValue
      }
    });
     if (completed.count === 0) throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
     createdOutputs = [];
     dependencies.logger.info({
       jobId: job.id,
       operation: job.operation,
       durationMs,
       filesTotal: job.inputs.length,
       filesCompleted: successfulFiles
     }, 'Job completed');
  } catch (error) {
    timedOut = timedOut || (timeoutCheck?.() ?? false);
    const safeError = safeWorkerError(error, timedOut, jobAbort.signal.aborted);
    if (createdOutputs.length > 0) {
      await rollbackOutputs(dependencies.database, dependencies.storage, createdOutputs, dependencies.logger, job.id);
    }
    const status = safeError.code === ErrorCode.CANCELLED ? JobStatus.CANCELLED : JobStatus.FAILED;
    await dependencies.database.job.updateMany({
      where: { id: job.id, status: JobStatus.RUNNING },
      data: {
        status,
        stage: null,
        finishedAt: now(),
        errorCode: safeError.code,
        errorMessage: safeError.message,
        warnings: warnings.length > 0 ? warnings as unknown as Prisma.InputJsonValue : undefined
      }
    });
    dependencies.logger.error({ jobId: job.id, errorCode: safeError.code }, 'Job processing failed');
    throw safeError;
  } finally {
    clearInterval(cancellationPoll);
    parentSignal?.removeEventListener('abort', onParentAbort);
    await rm(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {
      dependencies.logger.error({ jobId: job.id, errorCode: ErrorCode.INTERNAL }, 'Failed to remove job work directory');
    });
    release?.();
  }
}
