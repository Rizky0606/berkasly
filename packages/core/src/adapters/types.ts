import type { Logger } from 'pino';
import type { z } from 'zod';

export type AdapterResourceClass = 'heavy' | 'light';
export type AdapterStage = 'validating' | 'processing' | 'verifying' | 'previewing';
export type AdapterFileProgressStatus = 'processing' | 'completed' | 'failed';

export interface ProcessingLimits {
  maxUploadBytes: number;
  maxBatchFiles: number;
  maxPdfPages: number;
  /** Optional per-operation timeout override for adapters with a separately configured wall-clock limit. */
  maxOcrRuntimeMs?: number;
  maxPdfToOfficeRuntimeMs?: number;
  maxOfficeOutputBytes?: number;
  maxImagePixels: number;
  zipMaxEntries: number;
  zipMaxRatio: number;
  zipMaxTotalBytes: number;
}

export interface AdapterInputFile {
  id: string;
  path: string;
  mime: string;
  sizeBytes: number;
  originalName: string;
}

export interface AdapterOutputFile {
  path: string;
  mime: string;
  suggestedName: string;
  role: 'OUTPUT' | 'PREVIEW';
}

export interface JobWarning {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface AdapterResult {
  outputs: AdapterOutputFile[];
  warnings: JobWarning[];
  metrics?: Record<string, number | string>;
}

export interface AdapterContext<TOptions> {
  jobId: string;
  workDir: string;
  inputs: AdapterInputFile[];
  options: TOptions;
  /** Transient job secret; never persisted with options or queue data. */
  secret?: string;
  signal: AbortSignal;
  limits: ProcessingLimits;
  logger: Logger;
  progress(stage: AdapterStage, note?: string): Promise<void>;
  /** Optional callback for aggregate adapters to report one input at a time. */
  fileProgress?(index: number, status: AdapterFileProgressStatus): Promise<void>;
}

export interface Adapter<TOptions = unknown> {
  readonly id: string;
  readonly operation: string;
  readonly resourceClass: AdapterResourceClass;
  readonly optionsSchema: z.ZodType<TOptions>;
  canHandle(inputs: Pick<AdapterInputFile, 'mime' | 'sizeBytes'>[]): boolean;
  run(context: AdapterContext<TOptions>): Promise<AdapterResult>;
}
