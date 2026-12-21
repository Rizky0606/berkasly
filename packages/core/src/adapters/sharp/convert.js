import { mkdir, readFile, rm } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import sharp from 'sharp';
import { imageConvertOptionsSchema } from '../../contracts/operations/image-convert.js';
import { AppError, ErrorCode } from '../../errors.js';
import { safeExec } from '../../exec/safe-exec.js';
const JPEG_MIME = 'image/jpeg';
const PNG_MIME = 'image/png';
const WEBP_MIME = 'image/webp';
const GIF_MIME = 'image/gif';
const HEIF_MIME = 'image/heif';
const HEIF_CONVERT = 'heif-convert';
const SUPPORTED_INPUT_MIMES = new Set([JPEG_MIME, PNG_MIME, WEBP_MIME, GIF_MIME, HEIF_MIME]);
const OUTPUT_MIMES = {
    jpeg: JPEG_MIME,
    png: PNG_MIME,
    webp: WEBP_MIME
};
const OUTPUT_EXTENSIONS = {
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
        [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
        [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
        [ErrorCode.IMAGE_TOO_LARGE]: 'Dimensi gambar melebihi batas yang diizinkan.',
        [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.',
        [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.'
    };
    return new AppError(code, messages[code] ?? 'Terjadi kesalahan internal.');
}
function inputTypeError(input) {
    return input.mime === GIF_MIME ? safeError(ErrorCode.UNSUPPORTED_TYPE) : safeError(ErrorCode.TYPE_MISMATCH);
}
function outputName(originalName, format) {
    const safeName = basename(originalName).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
    const extension = extname(safeName);
    const stem = safeName.slice(0, Math.max(0, safeName.length - extension.length)).trim();
    return `${stem.length > 0 ? Array.from(stem).slice(0, 240).join('') : 'image'}.${OUTPUT_EXTENSIONS[format]}`;
}
function hasValidDimensions(width, height) {
    return width !== undefined && height !== undefined && Number.isSafeInteger(width) && Number.isSafeInteger(height)
        && width > 0 && height > 0;
}
function isGif(format, inputMime) {
    return inputMime === GIF_MIME || format?.toLowerCase() === 'gif';
}
function expectedInputFormat(mime) {
    if (mime === JPEG_MIME)
        return 'jpeg';
    if (mime === PNG_MIME)
        return 'png';
    return 'webp';
}
function mapSharpError(code, error) {
    if (error instanceof AppError)
        return error;
    if (error instanceof Error && /pixel limit|too many pixels/iu.test(error.message)) {
        return safeError(ErrorCode.IMAGE_TOO_LARGE);
    }
    return safeError(code);
}
function createImageConvertAdapter(executor) {
    return {
        id: 'sharp.convert',
        operation: 'image.convert',
        resourceClass: 'light',
        optionsSchema: imageConvertOptionsSchema,
        canHandle: (inputs) => inputs.length === 1 && inputs[0] !== undefined && SUPPORTED_INPUT_MIMES.has(inputs[0].mime),
        async run(context) {
            if (context.signal.aborted)
                throw cancelled();
            const input = context.inputs[0];
            if (input === undefined || !SUPPORTED_INPUT_MIMES.has(input.mime)) {
                throw input === undefined ? safeError(ErrorCode.TYPE_MISMATCH) : inputTypeError(input);
            }
            const options = imageConvertOptionsSchema.parse(context.options);
            if (input.mime === GIF_MIME || (input.mime === HEIF_MIME && options.format === 'png')) {
                throw safeError(ErrorCode.UNSUPPORTED_TYPE);
            }
            await context.progress('processing', 'Mengonversi gambar.');
            const outputPath = join(context.workDir, `${context.jobId}-${input.id}-image.${OUTPUT_EXTENSIONS[options.format]}`);
            const temporaryPath = input.mime === HEIF_MIME ? join(context.workDir, `${context.jobId}-${input.id}-heif.jpg`) : undefined;
            let sourcePath = input.path;
            let sourceBytes;
            try {
                await mkdir(context.workDir, { recursive: true });
                if (temporaryPath !== undefined) {
                    try {
                        await executor(HEIF_CONVERT, [input.path, temporaryPath], { cwd: context.workDir, signal: context.signal });
                    }
                    catch (error) {
                        if (error instanceof AppError)
                            throw error;
                        throw mapSharpError(ErrorCode.ENGINE_FAILED, error);
                    }
                    if (context.signal.aborted)
                        throw cancelled();
                    sourcePath = temporaryPath;
                    sourceBytes = await readFile(sourcePath);
                }
                const source = sourceBytes === undefined ? sourcePath : sourceBytes;
                let sourceMetadata;
                try {
                    sourceMetadata = await sharp(source, {
                        limitInputPixels: context.limits.maxImagePixels,
                        failOn: 'error'
                    }).metadata();
                }
                catch (error) {
                    throw mapSharpError(input.mime === HEIF_MIME ? ErrorCode.OUTPUT_INVALID : ErrorCode.CORRUPT_FILE, error);
                }
                if (isGif(sourceMetadata.format, input.mime))
                    throw safeError(ErrorCode.UNSUPPORTED_TYPE);
                if (input.mime !== HEIF_MIME && sourceMetadata.format !== expectedInputFormat(input.mime)) {
                    throw safeError(ErrorCode.TYPE_MISMATCH);
                }
                const sourceWidth = sourceMetadata.width;
                const sourceHeight = sourceMetadata.height;
                if (!hasValidDimensions(sourceWidth, sourceHeight))
                    throw safeError(ErrorCode.CORRUPT_FILE);
                if (sourceWidth * sourceHeight > context.limits.maxImagePixels)
                    throw safeError(ErrorCode.IMAGE_TOO_LARGE);
                if (context.signal.aborted)
                    throw cancelled();
                const flattened = options.format === 'jpeg' && input.mime === PNG_MIME && sourceMetadata.hasAlpha === true;
                let pipeline = sharp(source, {
                    limitInputPixels: context.limits.maxImagePixels,
                    failOn: 'error'
                });
                // heif-convert emits upright pixel dimensions and retains the EXIF orientation tag.
                // Rotating that JPEG again would turn the portrait back into landscape.
                if (input.mime !== HEIF_MIME)
                    pipeline = pipeline.rotate();
                if (flattened)
                    pipeline = pipeline.flatten({ background: '#ffffff' });
                if (options.format === 'jpeg') {
                    pipeline = pipeline.jpeg({ quality: options.quality, mozjpeg: true });
                }
                else if (options.format === 'webp') {
                    pipeline = pipeline.webp({ quality: options.quality });
                }
                else {
                    pipeline = pipeline.png();
                }
                await pipeline.toFile(outputPath);
                if (context.signal.aborted)
                    throw cancelled();
                let outputMetadata;
                try {
                    outputMetadata = await sharp(await readFile(outputPath), { failOn: 'error' }).metadata();
                }
                catch (error) {
                    throw mapSharpError(ErrorCode.OUTPUT_INVALID, error);
                }
                if (outputMetadata.format !== options.format || !hasValidDimensions(outputMetadata.width, outputMetadata.height)) {
                    throw safeError(ErrorCode.OUTPUT_INVALID);
                }
                return {
                    outputs: [{
                            path: outputPath,
                            mime: OUTPUT_MIMES[options.format],
                            suggestedName: outputName(input.originalName, options.format),
                            role: 'OUTPUT'
                        }],
                    warnings: flattened ? [{
                            code: 'TRANSPARENCY_FLATTENED',
                            message: 'Transparansi PNG diratakan dengan latar putih saat dikonversi ke JPEG.'
                        }] : []
                };
            }
            catch (error) {
                await rm(outputPath, { force: true }).catch(() => undefined);
                throw error instanceof AppError ? error : mapSharpError(ErrorCode.CORRUPT_FILE, error);
            }
            finally {
                if (temporaryPath !== undefined)
                    await rm(temporaryPath, { force: true }).catch(() => undefined);
            }
        }
    };
}
export const imageConvertAdapter = createImageConvertAdapter(safeExec);
export function createSharpImageConvertAdapter(executor = safeExec) {
    return executor === safeExec ? imageConvertAdapter : createImageConvertAdapter(executor);
}
