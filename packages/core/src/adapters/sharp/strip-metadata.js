import { copyFile, mkdir, rm } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import sharp from 'sharp';
import { imageStripMetadataOptionsSchema } from '../../contracts/operations/image-strip-metadata.js';
import { AppError, ErrorCode } from '../../errors.js';
const JPEG_MIME = 'image/jpeg';
const PNG_MIME = 'image/png';
const WEBP_MIME = 'image/webp';
const GIF_MIME = 'image/gif';
const HEIF_MIME = 'image/heif';
const CLEANABLE_FORMATS = {
    [JPEG_MIME]: 'jpeg',
    [PNG_MIME]: 'png',
    [WEBP_MIME]: 'webp'
};
const PASSTHROUGH_EXTENSIONS = {
    [GIF_MIME]: 'gif',
    [HEIF_MIME]: 'heic'
};
const SUPPORTED_MIMES = new Set([...Object.keys(CLEANABLE_FORMATS), ...Object.keys(PASSTHROUGH_EXTENSIONS)]);
function safeError(code) {
    const messages = {
        [ErrorCode.UNSUPPORTED_TYPE]: 'Operasi atau format file tidak didukung.',
        [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
        [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
        [ErrorCode.IMAGE_TOO_LARGE]: 'Dimensi gambar melebihi batas yang diizinkan.',
        [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.'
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
function cancelled() {
    return new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
}
function validDimensions(metadata) {
    return Number.isSafeInteger(metadata.width) && Number.isSafeInteger(metadata.height)
        && metadata.width > 0 && metadata.height > 0;
}
function outputName(originalName, extension) {
    const safeName = basename(originalName).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
    const stem = safeName.slice(0, Math.max(0, safeName.length - extname(safeName).length)).trim();
    return `${Array.from(stem || 'image').slice(0, 240).join('')}.${extension}`;
}
function metadataRemovalWarning() {
    return {
        code: 'METADATA_NOT_REMOVED',
        message: 'Format file ini tidak dapat dibersihkan. Metadata asli masih mungkin ada pada hasil.'
    };
}
function outputHasMetadata(metadata) {
    return metadata.exif !== undefined || metadata.iptc !== undefined || metadata.xmp !== undefined;
}
const imageStripMetadataAdapter = {
    id: 'sharp.strip_metadata',
    operation: 'image.strip_metadata',
    resourceClass: 'light',
    optionsSchema: imageStripMetadataOptionsSchema,
    canHandle: (inputs) => inputs.length === 1 && inputs[0] !== undefined && SUPPORTED_MIMES.has(inputs[0].mime),
    async run(context) {
        if (context.signal.aborted)
            throw cancelled();
        const input = context.inputs[0];
        if (input === undefined || !SUPPORTED_MIMES.has(input.mime)) {
            throw input === undefined ? safeError(ErrorCode.TYPE_MISMATCH) : safeError(ErrorCode.UNSUPPORTED_TYPE);
        }
        imageStripMetadataOptionsSchema.parse(context.options);
        await context.progress('processing', 'Menghapus metadata gambar.');
        const passthroughExtension = PASSTHROUGH_EXTENSIONS[input.mime];
        if (passthroughExtension !== undefined) {
            const outputPath = join(context.workDir, `${context.jobId}-${input.id}-image.${passthroughExtension}`);
            try {
                await mkdir(context.workDir, { recursive: true });
                await copyFile(input.path, outputPath);
            }
            catch (error) {
                await rm(outputPath, { force: true }).catch(() => undefined);
                throw mapSharpError(ErrorCode.CORRUPT_FILE, error);
            }
            if (context.signal.aborted) {
                await rm(outputPath, { force: true }).catch(() => undefined);
                throw cancelled();
            }
            return {
                outputs: [{ path: outputPath, mime: input.mime, suggestedName: outputName(input.originalName, passthroughExtension), role: 'OUTPUT' }],
                warnings: [metadataRemovalWarning()]
            };
        }
        const outputFormat = CLEANABLE_FORMATS[input.mime];
        if (outputFormat === undefined)
            throw safeError(ErrorCode.UNSUPPORTED_TYPE);
        let sourceMetadata;
        try {
            sourceMetadata = await sharp(input.path, {
                limitInputPixels: context.limits.maxImagePixels,
                failOn: 'error'
            }).metadata();
        }
        catch (error) {
            throw mapSharpError(ErrorCode.CORRUPT_FILE, error);
        }
        if (sourceMetadata.format !== outputFormat)
            throw safeError(ErrorCode.TYPE_MISMATCH);
        if (!validDimensions(sourceMetadata))
            throw safeError(ErrorCode.CORRUPT_FILE);
        if (sourceMetadata.width * sourceMetadata.height > context.limits.maxImagePixels) {
            throw safeError(ErrorCode.IMAGE_TOO_LARGE);
        }
        if (context.signal.aborted)
            throw cancelled();
        const extension = outputFormat === 'jpeg' ? 'jpg' : outputFormat;
        const outputPath = join(context.workDir, `${context.jobId}-${input.id}-image.${extension}`);
        try {
            await mkdir(context.workDir, { recursive: true });
            let pipeline = sharp(input.path, {
                limitInputPixels: context.limits.maxImagePixels,
                failOn: 'error'
            }).rotate();
            if (outputFormat === 'jpeg')
                pipeline = pipeline.jpeg();
            else if (outputFormat === 'png')
                pipeline = pipeline.png();
            else
                pipeline = pipeline.webp();
            await pipeline.toFile(outputPath);
        }
        catch (error) {
            await rm(outputPath, { force: true }).catch(() => undefined);
            if (context.signal.aborted)
                throw cancelled();
            throw mapSharpError(ErrorCode.CORRUPT_FILE, error);
        }
        if (context.signal.aborted) {
            await rm(outputPath, { force: true }).catch(() => undefined);
            throw cancelled();
        }
        let outputMetadata;
        try {
            outputMetadata = await sharp(outputPath, { failOn: 'error' }).metadata();
        }
        catch (error) {
            await rm(outputPath, { force: true }).catch(() => undefined);
            throw mapSharpError(ErrorCode.OUTPUT_INVALID, error);
        }
        if (outputMetadata.format !== outputFormat || !validDimensions(outputMetadata)) {
            await rm(outputPath, { force: true }).catch(() => undefined);
            throw safeError(ErrorCode.OUTPUT_INVALID);
        }
        return {
            outputs: [{ path: outputPath, mime: input.mime, suggestedName: outputName(input.originalName, extension), role: 'OUTPUT' }],
            warnings: outputHasMetadata(outputMetadata) ? [metadataRemovalWarning()] : []
        };
    }
};
export function createSharpImageStripMetadataAdapter() {
    return imageStripMetadataAdapter;
}
