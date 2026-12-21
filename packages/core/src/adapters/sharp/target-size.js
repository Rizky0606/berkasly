import { copyFile, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import sharp from 'sharp';
import { targetSizeOptionsSchema } from '../../contracts/operations/target-size.js';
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
    return width !== undefined && height !== undefined && Number.isSafeInteger(width)
        && Number.isSafeInteger(height) && width > 0 && height > 0;
}
function outputName(originalName, format) {
    const safeName = basename(originalName).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
    const extension = extname(safeName).toLowerCase();
    const validExtension = format === 'jpeg' ? extension === '.jpg' || extension === '.jpeg'
        : extension === `.${format}`;
    const suffix = format === 'jpeg' ? (validExtension ? extension.slice(1) : 'jpg') : format;
    const stem = safeName.slice(0, Math.max(0, safeName.length - extension.length)).trim();
    const safeStem = stem.length > 0 ? Array.from(stem).slice(0, 240).join('') : 'image';
    return `${safeStem}.${suffix}`;
}
function targetWarning(input, targetBytes, finalBytes) {
    return {
        code: 'TARGET_NOT_REACHED',
        message: 'Ukuran target tidak tercapai; hasil terkecil dikembalikan.',
        details: { fileId: input.id, targetBytes, finalBytes }
    };
}
function candidateIsBetter(candidate, current) {
    if (current === undefined)
        return true;
    if (candidate.quality !== current.quality)
        return candidate.quality > current.quality;
    return candidate.width * candidate.height > current.width * current.height;
}
function dimensionsForScale(width, height, scale) {
    return {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale))
    };
}
async function verifyCandidate(path, format, maxPixels) {
    const [metadata, file] = await Promise.all([
        readFile(path).then((bytes) => sharp(bytes, { limitInputPixels: maxPixels, failOn: 'error' }).metadata()),
        stat(path)
    ]);
    if (file.size <= 0 || metadata.format !== format || !hasValidDimensions(metadata.width, metadata.height)
        || metadata.width * metadata.height > maxPixels) {
        throw safeError(ErrorCode.OUTPUT_INVALID);
    }
    return { metadata, bytes: file.size };
}
export const targetSizeAdapter = {
    id: 'sharp.target-size',
    operation: 'compress.target_size',
    resourceClass: 'light',
    optionsSchema: targetSizeOptionsSchema,
    canHandle: (inputs) => inputs.length === 1 && inputs[0] !== undefined && SUPPORTED_INPUT_MIMES.has(inputs[0].mime),
    async run(context) {
        if (context.signal.aborted)
            throw cancelled();
        const input = context.inputs[0];
        if (input === undefined || !SUPPORTED_INPUT_MIMES.has(input.mime)) {
            throw safeError(input === undefined ? ErrorCode.TYPE_MISMATCH : ErrorCode.UNSUPPORTED_TYPE);
        }
        const options = targetSizeOptionsSchema.parse(context.options);
        const format = FORMAT_FOR_MIME[input.mime];
        if (format === undefined)
            throw safeError(ErrorCode.TYPE_MISMATCH);
        const startedAt = Date.now();
        await context.progress('processing', 'Mengompresi gambar ke ukuran target.');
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
        if (sourceMetadata.format !== format)
            throw safeError(ErrorCode.TYPE_MISMATCH);
        if (!hasValidDimensions(sourceMetadata.width, sourceMetadata.height))
            throw safeError(ErrorCode.CORRUPT_FILE);
        const sourceWidth = sourceMetadata.width;
        const sourceHeight = sourceMetadata.height;
        if (sourceWidth * sourceHeight > context.limits.maxImagePixels)
            throw safeError(ErrorCode.IMAGE_TOO_LARGE);
        const outputPath = join(context.workDir, `${context.jobId}-${input.id}-target-size.${format === 'jpeg' ? 'jpg' : format}`);
        const candidatePaths = [];
        let outputBytes;
        let attempts = 0;
        let strategy = format === 'png' ? 'png-palette-dimensions' : `${format}-quality-dimensions`;
        let chosenPath;
        const cleanupCandidates = async () => {
            for (const path of candidatePaths)
                await rm(path, { force: true }).catch(() => undefined);
        };
        try {
            await mkdir(context.workDir, { recursive: true });
            if (options.targetBytes >= input.sizeBytes) {
                await copyFile(input.path, outputPath);
                const verified = await verifyCandidate(outputPath, format, context.limits.maxImagePixels);
                outputBytes = verified.bytes;
                chosenPath = outputPath;
            }
            else {
                const orientedWidth = sourceMetadata.autoOrient?.width ?? sourceWidth;
                const orientedHeight = sourceMetadata.autoOrient?.height ?? sourceHeight;
                const makeCandidate = async (width, height, quality) => {
                    if (context.signal.aborted)
                        throw cancelled();
                    if (attempts >= options.maxAttempts)
                        throw safeError(ErrorCode.ENGINE_FAILED);
                    attempts += 1;
                    const path = join(context.workDir, `${context.jobId}-${input.id}-target-size-candidate-${attempts}.${format === 'jpeg' ? 'jpg' : format}`);
                    candidatePaths.push(path);
                    let pipeline = sharp(input.path, {
                        limitInputPixels: context.limits.maxImagePixels,
                        failOn: 'error'
                    }).rotate();
                    if (width !== orientedWidth || height !== orientedHeight) {
                        pipeline = pipeline.resize({ width, height, fit: 'inside', withoutEnlargement: true });
                    }
                    if (format === 'jpeg')
                        pipeline = pipeline.jpeg({ quality, mozjpeg: true });
                    else if (format === 'webp')
                        pipeline = pipeline.webp({ quality });
                    else
                        pipeline = pipeline.png({ palette: true, compressionLevel: 9 });
                    try {
                        await pipeline.toFile(path);
                        const verified = await verifyCandidate(path, format, context.limits.maxImagePixels);
                        return {
                            path,
                            bytes: verified.bytes,
                            quality,
                            width: verified.metadata.width,
                            height: verified.metadata.height
                        };
                    }
                    catch (error) {
                        throw mapSharpError(ErrorCode.CORRUPT_FILE, error);
                    }
                };
                let bestMatching;
                let smallest;
                let initial = await makeCandidate(orientedWidth, orientedHeight, 85);
                smallest = initial;
                if (initial.bytes <= options.targetBytes)
                    bestMatching = initial;
                if (format !== 'png' && bestMatching === undefined) {
                    let low = Math.min(options.minQuality, 85);
                    let high = 84;
                    let lastQuality = 85;
                    for (let index = 0; index < 5 && attempts < options.maxAttempts && low <= high; index += 1) {
                        const quality = Math.floor((low + high) / 2);
                        if (quality === lastQuality)
                            break;
                        lastQuality = quality;
                        const candidate = await makeCandidate(orientedWidth, orientedHeight, quality);
                        if (smallest === undefined || candidate.bytes < smallest.bytes)
                            smallest = candidate;
                        if (candidate.bytes <= options.targetBytes) {
                            if (candidateIsBetter(candidate, bestMatching))
                                bestMatching = candidate;
                            low = quality + 1;
                        }
                        else {
                            high = quality - 1;
                        }
                    }
                }
                let scale = 1;
                while (bestMatching === undefined && attempts < options.maxAttempts) {
                    scale *= 0.85;
                    const dimensions = dimensionsForScale(orientedWidth, orientedHeight, scale);
                    const quality = format === 'png' ? 0 : (attempts + 1 >= options.maxAttempts ? options.minQuality : 85);
                    const candidate = await makeCandidate(dimensions.width, dimensions.height, quality);
                    if (smallest === undefined || candidate.bytes < smallest.bytes)
                        smallest = candidate;
                    if (candidate.bytes <= options.targetBytes && (bestMatching === undefined || candidateIsBetter(candidate, bestMatching))) {
                        bestMatching = candidate;
                    }
                }
                const selected = bestMatching ?? smallest;
                if (selected === undefined)
                    throw safeError(ErrorCode.OUTPUT_INVALID);
                chosenPath = selected.path;
                await copyFile(chosenPath, outputPath);
                candidatePaths.splice(candidatePaths.indexOf(chosenPath), 1);
                outputBytes = selected.bytes;
                strategy = format === 'png' ? 'png-palette-dimensions' : (bestMatching === undefined ? `${format}-quality-dimensions-target-not-reached` : `${format}-quality-search`);
            }
            if (context.signal.aborted)
                throw cancelled();
            const verifiedOutput = await verifyCandidate(outputPath, format, context.limits.maxImagePixels);
            outputBytes = verifiedOutput.bytes;
            await context.progress('verifying', 'Memverifikasi hasil kompresi.');
            const warnings = [];
            if (options.targetBytes < input.sizeBytes && outputBytes > options.targetBytes) {
                warnings.push(targetWarning(input, options.targetBytes, outputBytes));
            }
            return {
                outputs: [{ path: outputPath, mime: MIME_FOR_FORMAT[format], suggestedName: outputName(input.originalName, format), role: 'OUTPUT' }],
                warnings,
                metrics: {
                    attempts,
                    finalBytes: outputBytes,
                    strategy,
                    inputBytes: input.sizeBytes,
                    outputBytes,
                    durationMs: Math.max(0, Date.now() - startedAt)
                }
            };
        }
        catch (error) {
            await rm(outputPath, { force: true }).catch(() => undefined);
            if (context.signal.aborted)
                throw cancelled();
            throw error;
        }
        finally {
            await cleanupCandidates();
        }
    }
};
export function createSharpTargetSizeAdapter() {
    return targetSizeAdapter;
}
