import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createLogger, ErrorCode } from '../../index.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSharpImageStripMetadataAdapter } from './strip-metadata.js';
const roots = [];
const EXIF_FIXTURE = new URL('../../../../../tests/fixtures/image-exif-orientation-6.jpg', import.meta.url);
const GIF_FIXTURE = new URL('../../../../../tests/fixtures/image-animated.gif', import.meta.url);
function context(workDir, inputPath, mime, signal = new AbortController().signal, maxImagePixels = 1_000_000) {
    return {
        jobId: '11111111-1111-4111-8111-111111111111',
        workDir,
        inputs: [{ id: '22222222-2222-4222-8222-222222222222', path: inputPath, mime, sizeBytes: 100, originalName: 'gambar.asli.jpg' }],
        options: {},
        signal,
        limits: {
            maxUploadBytes: 10_000_000,
            maxBatchFiles: 1,
            maxPdfPages: 10,
            maxImagePixels,
            zipMaxEntries: 10,
            zipMaxRatio: 10,
            zipMaxTotalBytes: 1_000_000
        },
        logger: createLogger({ LOG_LEVEL: 'silent' }),
        progress: vi.fn(async () => undefined)
    };
}
async function fixture(name) {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-strip-metadata-'));
    roots.push(root);
    const workDir = join(root, 'work');
    await mkdir(workDir);
    const inputPath = join(root, name);
    await writeFile(inputPath, await readFile(name.endsWith('.gif') ? GIF_FIXTURE : EXIF_FIXTURE));
    return { root, workDir, inputPath };
}
function withIptcAndXmp(jpeg) {
    const makeSegment = (marker, payload) => {
        const segment = Buffer.alloc(4);
        segment[0] = 0xff;
        segment[1] = marker;
        segment.writeUInt16BE(payload.byteLength + 2, 2);
        return Buffer.concat([segment, payload]);
    };
    let metadataEnd = 2;
    while (metadataEnd + 4 < jpeg.length && jpeg[metadataEnd] === 0xff) {
        const marker = jpeg[metadataEnd + 1];
        if (marker === 0xda || marker === 0xd9)
            break;
        metadataEnd += 2 + jpeg.readUInt16BE(metadataEnd + 2);
    }
    const iptcRecord = Buffer.from([0x1c, 0x02, 0x05, 0x00, 0x04, ...Buffer.from('Test')]);
    const resource = Buffer.alloc(7);
    resource.write('8BIM', 0, 'ascii');
    resource.writeUInt16BE(0x0404, 4);
    const resourceSize = Buffer.alloc(4);
    resourceSize.writeUInt32BE(iptcRecord.byteLength);
    const iptcPayload = Buffer.concat([
        Buffer.from('Photoshop 3.0\0', 'binary'),
        resource,
        Buffer.from([0]),
        resourceSize,
        iptcRecord
    ]);
    const xmpPayload = Buffer.concat([
        Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'binary'),
        Buffer.from('<?xpacket begin=""?><x:xmpmeta xmlns:x="adobe:ns:meta/"/>', 'utf8')
    ]);
    return Buffer.concat([
        jpeg.subarray(0, 2),
        makeSegment(0xed, iptcPayload),
        jpeg.subarray(2, metadataEnd),
        makeSegment(0xe1, xmpPayload),
        jpeg.subarray(metadataEnd)
    ]);
}
function hasGpsIfd(exif) {
    if (exif === undefined)
        return false;
    const tiffOffset = exif.subarray(0, 6).toString('ascii') === 'Exif\0\0' ? 6 : 0;
    if (exif.length < tiffOffset + 8)
        return false;
    const byteOrder = exif.subarray(tiffOffset, tiffOffset + 2).toString('ascii');
    if (byteOrder !== 'II' && byteOrder !== 'MM')
        return false;
    const littleEndian = byteOrder === 'II';
    const readUInt16 = (offset) => littleEndian ? exif.readUInt16LE(offset) : exif.readUInt16BE(offset);
    const readUInt32 = (offset) => littleEndian ? exif.readUInt32LE(offset) : exif.readUInt32BE(offset);
    if (readUInt16(tiffOffset + 2) !== 42)
        return false;
    const ifdOffset = tiffOffset + readUInt32(tiffOffset + 4);
    if (ifdOffset < tiffOffset || ifdOffset + 2 > exif.length)
        return false;
    const entryCount = readUInt16(ifdOffset);
    for (let index = 0; index < entryCount; index += 1) {
        const entryOffset = ifdOffset + 2 + index * 12;
        if (entryOffset + 12 > exif.length)
            return false;
        if (readUInt16(entryOffset) === 0x8825)
            return true;
    }
    return false;
}
afterEach(async () => {
    while (roots.length > 0) {
        const root = roots.pop();
        if (root !== undefined)
            await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
});
describe('sharp image metadata stripping adapter', () => {
    it('applies EXIF orientation, removes EXIF including GPS plus IPTC/XMP, and preserves the source', async () => {
        const input = await fixture('gambar.jpg');
        const original = await readFile(input.inputPath);
        const gpsInput = withIptcAndXmp(await sharp(original).withExifMerge({
            IFD0: { Make: 'Berkasly test' },
            IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '1/1 2/1 3/1', GPSLongitudeRef: 'E', GPSLongitude: '4/1 5/1 6/1' }
        }).jpeg().toBuffer());
        const sourceMetadata = await sharp(gpsInput).metadata();
        expect(sourceMetadata.exif).toBeDefined();
        expect(sourceMetadata.iptc).toBeDefined();
        expect(sourceMetadata.xmp).toBeDefined();
        expect(hasGpsIfd(sourceMetadata.exif)).toBe(true);
        await writeFile(input.inputPath, gpsInput);
        const result = await createSharpImageStripMetadataAdapter().run(context(input.workDir, input.inputPath, 'image/jpeg'));
        const output = result.outputs[0];
        expect(output).toBeDefined();
        if (output === undefined)
            throw new Error('adapter did not produce output');
        expect(output).toMatchObject({ mime: 'image/jpeg', suggestedName: 'gambar.asli.jpg', role: 'OUTPUT' });
        expect(output.path.startsWith(input.workDir)).toBe(true);
        const outputBytes = await readFile(output.path);
        const metadata = await sharp(outputBytes).metadata();
        expect(metadata).toMatchObject({ format: 'jpeg', width: 2, height: 3 });
        expect(metadata.exif).toBeUndefined();
        expect(metadata.iptc).toBeUndefined();
        expect(metadata.xmp).toBeUndefined();
        expect(hasGpsIfd(metadata.exif)).toBe(false);
        expect(result.warnings).toEqual([]);
        expect(await readFile(input.inputPath)).toEqual(gpsInput);
        expect(outputBytes).not.toEqual(gpsInput);
    });
    it.each([
        ['image-transparent.png', 'image/png', 'png'],
        ['image-sample.webp', 'image/webp', 'webp']
    ])('strips metadata from %s and keeps the format', async (name, mime, format) => {
        const root = await mkdtemp(join(tmpdir(), 'berkasly-strip-format-'));
        roots.push(root);
        const workDir = join(root, 'work');
        await mkdir(workDir);
        const inputPath = join(root, name);
        await writeFile(inputPath, await readFile(new URL(`../../../../../tests/fixtures/${name}`, import.meta.url)));
        const result = await createSharpImageStripMetadataAdapter().run(context(workDir, inputPath, mime));
        const output = result.outputs[0];
        if (output === undefined)
            throw new Error('adapter did not produce output');
        expect(output.mime).toBe(mime);
        const metadata = await sharp(await readFile(output.path)).metadata();
        expect(metadata.format).toBe(format);
        expect(metadata.exif).toBeUndefined();
        expect(metadata.iptc).toBeUndefined();
        expect(metadata.xmp).toBeUndefined();
        expect(result.warnings).toEqual([]);
    });
    it('returns an unchanged animated GIF with METADATA_NOT_REMOVED', async () => {
        const input = await fixture('animasi.gif');
        const source = await readFile(input.inputPath);
        const result = await createSharpImageStripMetadataAdapter().run(context(input.workDir, input.inputPath, 'image/gif'));
        const output = result.outputs[0];
        if (output === undefined)
            throw new Error('adapter did not produce output');
        expect(output.mime).toBe('image/gif');
        expect(await readFile(output.path)).toEqual(source);
        expect(result.warnings).toEqual([expect.objectContaining({ code: 'METADATA_NOT_REMOVED' })]);
    });
    it('maps corrupt images and pixel-limit failures to safe errors and honors cancellation', async () => {
        const input = await fixture('gambar.jpg');
        await writeFile(input.inputPath, Buffer.from('not-an-image', 'ascii'));
        const adapter = createSharpImageStripMetadataAdapter();
        await expect(adapter.run(context(input.workDir, input.inputPath, 'image/jpeg')))
            .rejects.toMatchObject({ code: ErrorCode.CORRUPT_FILE });
        await writeFile(input.inputPath, await readFile(EXIF_FIXTURE));
        await expect(adapter.run(context(input.workDir, input.inputPath, 'image/jpeg', undefined, 1)))
            .rejects.toMatchObject({ code: ErrorCode.IMAGE_TOO_LARGE });
        const controller = new AbortController();
        controller.abort();
        await expect(adapter.run(context(input.workDir, input.inputPath, 'image/jpeg', controller.signal)))
            .rejects.toMatchObject({ code: ErrorCode.CANCELLED });
    });
});
