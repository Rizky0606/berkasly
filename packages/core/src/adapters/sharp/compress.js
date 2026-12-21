import { copyFile, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import sharp from 'sharp';
import { imageCompressOptionsSchema } from '../../contracts/operations/image-compress.js';
import { AppError, ErrorCode } from '../../errors.js';
const JPEG_MIME = 'image/jpeg';
const PNG_MIME = 'image/png';
const WEBP_MIME = 'image/webp';
const SUPPORTED_INPUT_MIMES = new Set([JPEG_MIME, PNG_MIME, WEBP_MIME]);
const FORMAT_FOR_MIME = {
    [JPEG_MIME]: 'jpeg',
    [PNG_MIME]: 'png',
    [WEBP_MIME]: 'webp'
};
const MIME_FOR_FORMAT = {
    jpeg: JPEG_MIME,
    png: PNG_MIME,
    webp: WEBP_MIME
};
const EXTENSION_FOR_FORMAT = {
    jpeg: 'jpg',
    png: 'png',
    webp: 'webp'
};
function cancelled() {
    return new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
}
function safeError(code) {
    const messages = {
        [ErrorCode.UNSUPPORTED_TYPE]: 'Operasi atau format file tidak didukung.',
        [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
        [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
        [ErrorCode.IMAGE_TOO_LARGE]: 'Dimensi gambar melebihi batas yang diizinkan.',
        [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.',
        [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.'
    };
    return new AppError(code, messages[code] ?? 'Terjadi kesalahan internal.');
}
function mapSharpError(code, error) {
    if (error instanceof AppError)
        return error;
    if (error instanceof Error && /pixel limit|too many pixels/iu.test(error.message)) {
        return safeError(ErrorCode.IMAGE_TOO_LARGE);
    }
    return safeError(code);
}
function hasValidDimensions(width, height) {
    return width !== undefined && height !== undefined && Number.isSafeInteger(width) && Number.isSafeInteger(height)
        && width > 0 && height > 0;
}
function outputName(originalName, format) {
    const safeName = basename(originalName).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
    const extension = extname(safeName);
    const stem = safeName.slice(0, Math.max(0, safeName.length - extension.length)).trim();
    const safeStem = stem.length > 0 ? Array.from(stem).slice(0, 240).join('') : 'image';
    return `${safeStem}.${EXTENSION_FOR_FORMAT[format]}`;
}
function noSizeReductionWarning(input, inputBytes, outputBytes) {
    return {
        code: 'NO_SIZE_REDUCTION',
        message: 'Hasil kompresi tidak lebih kecil dari file asli; file asli dikembalikan.',
        details: { fileId: input.id, inputBytes, outputBytes }
    };
}
function transparencyWarning() {
    return {
        code: 'TRANSPARENCY_FLATTENED',
        message: 'Transparansi PNG diratakan dengan latar putih saat dikompresi ke JPEG.'
    };
}
export const imageCompressAdapter = {
    id: 'sharp.compress',
    operation: 'image.compress',
    resourceClass: 'light',
    optionsSchema: imageCompressOptionsSchema,
    canHandle: (inputs) => inputs.length === 1 && inputs[0] !== undefined && SUPPORTED_INPUT_MIMES.has(inputs[0].mime),
    async run(context) {
        if (context.signal.aborted)
            throw cancelled();
        const input = context.inputs[0];
        if (input === undefined || !SUPPORTED_INPUT_MIMES.has(input.mime)) {
            throw safeError(input === undefined ? ErrorCode.TYPE_MISMATCH : ErrorCode.UNSUPPORTED_TYPE);
        }
        const options = imageCompressOptionsSchema.parse(context.options);
        const inputFormat = FORMAT_FOR_MIME[input.mime];
        if (inputFormat === undefined)
            throw safeError(ErrorCode.TYPE_MISMATCH);
        await context.progress('processing', 'Mengompresi gambar.');
        let inputBuffer;
        let sourceMetadata;
        try {
            inputBuffer = await readFile(input.path);
            sourceMetadata = await sharp(inputBuffer, {
                limitInputPixels: context.limits.maxImagePixels,
                failOn: 'error'
            }).metadata();
        }
        catch (error) {
            throw mapSharpError(ErrorCode.CORRUPT_FILE, error);
        }
        if (sourceMetadata.format !== inputFormat)
            throw safeError(ErrorCode.TYPE_MISMATCH);
        if (!hasValidDimensions(sourceMetadata.width, sourceMetadata.height))
            throw safeError(ErrorCode.CORRUPT_FILE);
        if (sourceMetadata.width * sourceMetadata.height > context.limits.maxImagePixels) {
            throw safeError(ErrorCode.IMAGE_TOO_LARGE);
        }
        if (context.signal.aborted)
            throw cancelled();
        const attemptedPath = join(context.workDir, `${context.jobId}-${input.id}-compress`);
        let outputPath = attemptedPath;
        let outputFormat = options.format;
        let outputBytes;
        const startedAt = Date.now();
        const warnings = [];
        try {
            await mkdir(context.workDir, { recursive: true });
            let pipeline = sharp(inputBuffer, {
                limitInputPixels: context.limits.maxImagePixels,
                failOn: 'error'
            }).rotate();
            if (options.format === 'jpeg') {
                if (inputFormat === 'png' && sourceMetadata.hasAlpha === true)
                    pipeline = pipeline.flatten({ background: '#ffffff' });
                pipeline = pipeline.jpeg({ quality: options.quality ?? 80, mozjpeg: true });
            }
            else if (options.format === 'webp') {
                pipeline = pipeline.webp({ quality: options.quality ?? 80 });
            }
            else if (options.pngMode === 'palette') {
                pipeline = pipeline.png({ palette: true, compressionLevel: 9 });
            }
            else {
                pipeline = pipeline.png({ compressionLevel: 9 });
            }
            await pipeline.toFile(attemptedPath);
            const attemptedBytes = (await stat(attemptedPath)).size;
            let attemptedMetadata;
            try {
                attemptedMetadata = await sharp(await readFile(attemptedPath), { failOn: 'error' }).metadata();
            }
            catch (error) {
                throw mapSharpError(ErrorCode.OUTPUT_INVALID, error);
            }
            if (attemptedMetadata.format !== options.format || !hasValidDimensions(attemptedMetadata.width, attemptedMetadata.height)) {
                throw safeError(ErrorCode.OUTPUT_INVALID);
            }
            if (attemptedBytes >= input.sizeBytes) {
                outputFormat = inputFormat;
                await copyFile(input.path, attemptedPath);
                outputBytes = input.sizeBytes;
                warnings.push(noSizeReductionWarning(input, input.sizeBytes, input.sizeBytes));
            }
            else {
                outputBytes = attemptedBytes;
                if (options.format === 'jpeg' && inputFormat === 'png' && sourceMetadata.hasAlpha === true) {
                    warnings.push(transparencyWarning());
                }
            }
        }
        catch (error) {
            await rm(attemptedPath, { force: true }).catch(() => undefined);
            if (outputPath !== attemptedPath)
                await rm(outputPath, { force: true }).catch(() => undefined);
            if (context.signal.aborted)
                throw cancelled();
            throw mapSharpError(ErrorCode.CORRUPT_FILE, error);
        }
        if (context.signal.aborted) {
            await rm(attemptedPath, { force: true }).catch(() => undefined);
            if (outputPath !== attemptedPath)
                await rm(outputPath, { force: true }).catch(() => undefined);
            throw cancelled();
        }
        let outputMetadata;
        try {
            outputMetadata = await sharp(await readFile(outputPath), { failOn: 'error' }).metadata();
        }
        catch (error) {
            await rm(outputPath, { force: true }).catch(() => undefined);
            throw mapSharpError(ErrorCode.OUTPUT_INVALID, error);
        }
        if (outputMetadata.format !== outputFormat || !hasValidDimensions(outputMetadata.width, outputMetadata.height) || outputBytes <= 0) {
            await rm(outputPath, { force: true }).catch(() => undefined);
            throw safeError(ErrorCode.OUTPUT_INVALID);
        }
        return {
            outputs: [{
                    path: outputPath,
                    mime: MIME_FOR_FORMAT[outputFormat],
                    suggestedName: outputName(input.originalName, outputFormat),
                    role: 'OUTPUT'
                }],
            warnings,
            metrics: {
                inputBytes: input.sizeBytes,
                outputBytes,
                durationMs: Math.max(0, Date.now() - startedAt)
            }
        };
    }
};
export function createSharpImageCompressAdapter() {
    return imageCompressAdapter;
}
