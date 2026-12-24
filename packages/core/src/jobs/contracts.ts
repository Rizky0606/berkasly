import { z } from 'zod';

import { imageCompressOptionsSchema } from '../contracts/operations/image-compress.js';
import { imageConvertOptionsSchema } from '../contracts/operations/image-convert.js';
import { imageResizeOptionsSchema } from '../contracts/operations/image-resize.js';
import { imageStripMetadataOptionsSchema } from '../contracts/operations/image-strip-metadata.js';
import { imageToPdfOptionsSchema } from '../contracts/operations/image-to-pdf.js';
import { svgToRasterOptionsSchema } from '../contracts/operations/svg-to-raster.js';
import { pdfCompressOptionsSchema } from '../contracts/operations/pdf-compress.js';
import { pdfMergeOptionsSchema } from '../contracts/operations/pdf-merge.js';
import { pdfSplitOptionsSchema } from '../contracts/operations/pdf-split.js';
import { pdfExtractPagesOptionsSchema } from '../contracts/operations/pdf-extract-pages.js';
import { pdfRotateOptionsSchema } from '../contracts/operations/pdf-rotate.js';
import { pdfReorderOptionsSchema } from '../contracts/operations/pdf-reorder.js';
import { pdfToImagesOptionsSchema } from '../contracts/operations/pdf-to-images.js';
import { pdfOcrOptionsSchema } from '../contracts/operations/pdf-ocr.js';
import { pdfToDocxOptionsSchema } from '../contracts/operations/pdf-to-docx.js';
import { pdfToXlsxOptionsSchema } from '../contracts/operations/pdf-to-xlsx.js';
import { pdfToTextOptionsSchema } from '../contracts/operations/pdf-to-txt.js';
import { pdfProtectOptionsSchema, pdfUnlockOptionsSchema, pdfUserPasswordSchema } from '../contracts/operations/pdf-protect.js';
import { pdfWatermarkOptionsSchema } from '../contracts/operations/pdf-watermark.js';
import { targetSizeOptionsSchema } from '../contracts/operations/target-size.js';
import { archiveZipCreateOptionsSchema } from '../contracts/operations/archive-zip-create.js';
import { archiveZipExtractOptionsSchema } from '../contracts/operations/archive-zip-extract.js';

export const noopCopyOptionsSchema = z.object({}).strict();
export const docToPdfOptionsSchema = z.object({}).strict();
export const htmlToPdfOptionsSchema = z.object({}).strict();

export const jobCreateInputSchema = z.discriminatedUnion('operation', [
  z.object({
    operation: z.literal('noop.copy'),
    inputFileIds: z.array(z.uuid()).min(1).max(100),
    options: noopCopyOptionsSchema.default({})
  }).strict(),
  z.object({
    operation: z.literal('doc.to_pdf'),
    inputFileIds: z.array(z.uuid()).min(1).max(100),
    options: docToPdfOptionsSchema.default({})
  }).strict(),
  z.object({
    operation: z.literal('html.to_pdf'),
    inputFileIds: z.array(z.uuid()).length(1),
    options: htmlToPdfOptionsSchema.default({})
  }).strict(),
  z.object({
    operation: z.literal('image.convert'),
    inputFileIds: z.array(z.uuid()).min(1).max(100),
    options: imageConvertOptionsSchema.default({ format: 'webp' })
  }).strict(),
  z.object({
    operation: z.literal('image.resize'),
    inputFileIds: z.array(z.uuid()).min(1).max(100),
    options: imageResizeOptionsSchema.default({ mode: 'percentage', percentage: 100, preserveAspectRatio: true, fit: 'inside' })
  }).strict(),
  z.object({
    operation: z.literal('image.compress'),
    inputFileIds: z.array(z.uuid()).min(1).max(100),
    options: imageCompressOptionsSchema.default({ format: 'webp', pngMode: 'lossless' })
  }).strict(),
  z.object({
    operation: z.literal('image.strip_metadata'),
    inputFileIds: z.array(z.uuid()).min(1).max(100),
    options: imageStripMetadataOptionsSchema.default({})
  }).strict(),
  z.object({
    operation: z.literal('image.to_pdf'),
    inputFileIds: z.array(z.uuid()).min(1).max(100),
    options: imageToPdfOptionsSchema.default({ pageSize: 'A4', margin: 0 })
  }).strict(),
  z.object({
    operation: z.literal('image.svg_to_raster'),
    inputFileIds: z.array(z.uuid()).length(1),
    options: svgToRasterOptionsSchema.default({ format: 'png' })
  }).strict(),
  z.object({
    operation: z.literal('pdf.compress'),
    inputFileIds: z.array(z.uuid()).length(1),
    options: pdfCompressOptionsSchema.default({ preset: 'recommended' })
  }).strict(),
  z.object({
    operation: z.literal('compress.target_size'),
    inputFileIds: z.array(z.uuid()).length(1),
    options: targetSizeOptionsSchema
  }).strict(),
  z.object({
    operation: z.literal('pdf.merge'),
    inputFileIds: z.array(z.uuid()).min(2).max(10),
    options: pdfMergeOptionsSchema.default({})
  }).strict(),
  z.object({
    operation: z.literal('pdf.split'),
    inputFileIds: z.array(z.uuid()).length(1),
    options: pdfSplitOptionsSchema
  }).strict(),
  z.object({
    operation: z.literal('pdf.extract_pages'),
    inputFileIds: z.array(z.uuid()).length(1),
    options: pdfExtractPagesOptionsSchema
  }).strict(),
  z.object({
    operation: z.literal('pdf.rotate'),
    inputFileIds: z.array(z.uuid()).length(1),
    options: pdfRotateOptionsSchema.default({ angle: 90, ranges: 'all' })
  }).strict(),
  z.object({
    operation: z.literal('pdf.watermark'),
    inputFileIds: z.array(z.uuid()).length(1),
    options: pdfWatermarkOptionsSchema
  }).strict(),
  z.object({
    operation: z.literal('pdf.reorder'),
    inputFileIds: z.array(z.uuid()).length(1),
    options: pdfReorderOptionsSchema
  }).strict(),
  z.object({
    operation: z.literal('pdf.to_images'),
    inputFileIds: z.array(z.uuid()).length(1),
    options: pdfToImagesOptionsSchema
  }).strict(),
  z.object({
    operation: z.literal('pdf.ocr'),
    inputFileIds: z.array(z.uuid()).length(1),
    options: pdfOcrOptionsSchema.default({ language: 'ind+eng' })
  }).strict(),
  z.object({
    operation: z.literal('pdf.to_docx'),
    inputFileIds: z.array(z.uuid()).length(1),
    options: pdfToDocxOptionsSchema.default({})
  }).strict(),
  z.object({
    operation: z.literal('pdf.to_xlsx'),
    inputFileIds: z.array(z.uuid()).length(1),
    options: pdfToXlsxOptionsSchema.default({})
  }).strict(),
  z.object({
    operation: z.literal('pdf.to_txt'),
    inputFileIds: z.array(z.uuid()).length(1),
    options: pdfToTextOptionsSchema.prefault({})
  }).strict(),
  z.object({
    operation: z.literal('pdf.protect'),
    inputFileIds: z.array(z.uuid()).length(1),
    secret: pdfUserPasswordSchema,
    options: pdfProtectOptionsSchema.prefault({})
  }).strict(),
  z.object({
    operation: z.literal('pdf.unlock'),
    inputFileIds: z.array(z.uuid()).length(1),
    secret: pdfUserPasswordSchema,
    options: pdfUnlockOptionsSchema.default({})
  }).strict(),
  z.object({
    operation: z.literal('archive.zip_create'),
    inputFileIds: z.array(z.uuid()).min(1).max(100),
    options: archiveZipCreateOptionsSchema.default({})
  }).strict(),
  z.object({
    operation: z.literal('archive.zip_extract'),
    inputFileIds: z.array(z.uuid()).length(1),
    options: archiveZipExtractOptionsSchema.default({})
  }).strict()
]);

export type JobCreateInput = z.infer<typeof jobCreateInputSchema>;
export type JobOperation = JobCreateInput['operation'];

export const JOB_OPERATIONS: readonly JobOperation[] = ['noop.copy', 'doc.to_pdf', 'html.to_pdf', 'image.convert', 'image.resize', 'image.compress', 'image.strip_metadata', 'image.to_pdf', 'image.svg_to_raster', 'pdf.compress', 'compress.target_size', 'pdf.merge', 'pdf.split', 'pdf.extract_pages', 'pdf.rotate', 'pdf.watermark', 'pdf.reorder', 'pdf.to_images', 'pdf.ocr', 'pdf.to_docx', 'pdf.to_xlsx', 'pdf.to_txt', 'pdf.protect', 'pdf.unlock', 'archive.zip_create', 'archive.zip_extract'];

export function resourceClassForOperation(operation: JobOperation, inputMimes: readonly string[] = []): 'heavy' | 'light' {
  if (operation === 'doc.to_pdf' || operation === 'html.to_pdf' || operation === 'pdf.compress' || operation === 'pdf.ocr' || operation === 'pdf.to_docx' || operation === 'pdf.to_xlsx') return 'heavy';
  if (operation === 'compress.target_size' && inputMimes.includes('application/pdf')) return 'heavy';
  return 'light';
}
