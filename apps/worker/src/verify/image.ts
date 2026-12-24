import { readFile, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';

import sharp from 'sharp';

import { AppError, ErrorCode, hasAvifBrand } from '@berkasly/core';
import type { AdapterOutputFile } from '@berkasly/core';

const EXPECTED_FORMATS: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'heif'
};

export interface VerifiedImage {
  width: number;
  height: number;
}

function invalidImage(): AppError {
  return new AppError(ErrorCode.OUTPUT_INVALID, 'Output gambar hasil proses tidak valid.');
}

export async function verifyImage(
  imagePath: string,
  expectedMime: string,
  signal?: AbortSignal,
  maxImagePixels?: number,
  maxImageEdge?: number
): Promise<VerifiedImage> {
  if (signal?.aborted) {
    throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
  }
  const expectedFormat = EXPECTED_FORMATS[expectedMime];
  if (expectedFormat === undefined) throw invalidImage();

  try {
    const bytes = await readFile(imagePath);
    if (expectedMime === 'image/avif' && !hasAvifBrand(bytes)) throw invalidImage();
    const metadata = await sharp(bytes, {
      failOn: 'error',
      ...(maxImagePixels === undefined ? {} : { limitInputPixels: maxImagePixels })
    }).metadata();
    if (signal?.aborted) {
      throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
    }
    if (expectedMime === 'image/avif') {
      const pixels = await sharp(bytes, {
        failOn: 'error',
        limitInputPixels: maxImagePixels
      }).resize(1, 1, { fit: 'inside' }).raw().toBuffer();
      if (pixels.byteLength === 0) throw invalidImage();
    }
    if (metadata.format !== expectedFormat
      || metadata.width === undefined
      || metadata.height === undefined
      || !Number.isSafeInteger(metadata.width)
      || !Number.isSafeInteger(metadata.height)
      || metadata.width <= 0
      || metadata.height <= 0
      || (maxImageEdge !== undefined && (metadata.width > maxImageEdge || metadata.height > maxImageEdge))) {
      throw invalidImage();
    }
    return { width: metadata.width, height: metadata.height };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw invalidImage();
  }
}

const IMAGE_PREVIEW_MAX_EDGE = 1600;
const IMAGE_PREVIEW_QUALITY = 82;

function previewName(suggestedName: string): string {
  const safeName = basename(suggestedName)
    .replace(/[\u0000-\u001f\u007f\\/]/gu, '')
    .trim();
  const stem = safeName.replace(/\.[^.]+$/u, '').trim();
  return `${stem.length > 0 ? stem.slice(0, 240) : 'image'}-preview.webp`;
}

/** Creates a bounded WebP derivative so the browser never previews the full image. */
export async function createImageThumbnail(
  imagePath: string,
  workDir: string,
  suggestedName: string,
  prefix: string,
  signal?: AbortSignal,
  maxImagePixels?: number
): Promise<AdapterOutputFile> {
  if (signal?.aborted) throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
  const thumbnailPath = join(workDir, `${prefix}-image-preview.webp`);
  try {
    await sharp(await readFile(imagePath), {
      failOn: 'error',
      ...(maxImagePixels === undefined ? {} : { limitInputPixels: maxImagePixels })
    })
      .rotate()
      .resize({
        width: IMAGE_PREVIEW_MAX_EDGE,
        height: IMAGE_PREVIEW_MAX_EDGE,
        fit: 'inside',
        withoutEnlargement: true
      })
      .webp({ quality: IMAGE_PREVIEW_QUALITY })
      .toFile(thumbnailPath);
    if (signal?.aborted) throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
    return {
      path: thumbnailPath,
      mime: 'image/webp',
      suggestedName: previewName(suggestedName),
      role: 'PREVIEW'
    };
  } catch (error) {
    await rm(thumbnailPath, { force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
    if (error instanceof AppError) throw error;
    throw new AppError(ErrorCode.OUTPUT_INVALID, 'Preview gambar tidak dapat dibuat.', { cause: error });
  }
}
