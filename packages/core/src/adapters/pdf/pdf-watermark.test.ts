import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, ErrorCode, type AdapterContext } from '../../index.js';
import { pdfWatermarkOptionsSchema, type PdfWatermarkOptions } from '../../contracts/operations/pdf-watermark.js';
import { createPdfWatermarkAdapter } from './pdf-watermark.js';

const roots: string[] = [];

function context(workDir: string, inputPath: string, options: PdfWatermarkOptions, signal = new AbortController().signal): AdapterContext<PdfWatermarkOptions> {
  return {
    jobId: '11111111-1111-4111-8111-111111111111',
    workDir,
    inputs: [{ id: 'input-1', path: inputPath, mime: 'application/pdf', sizeBytes: 100, originalName: 'source.pdf' }],
    options,
    signal,
    limits: {
      maxUploadBytes: 10_000_000,
      maxBatchFiles: 10,
      maxPdfPages: 10,
      maxImagePixels: 1_000_000,
      zipMaxEntries: 10,
      zipMaxRatio: 10,
      zipMaxTotalBytes: 1_000_000
    },
    logger: createLogger({ LOG_LEVEL: 'silent' }),
    progress: vi.fn(async () => undefined)
  };
}

async function fixture(sizes: Array<[number, number]> = [[400, 600], [300, 400], [500, 700], [612, 792]], pageRotation = 0): Promise<{ root: string; workDir: string; inputPath: string }> {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-pdf-watermark-'));
  roots.push(root);
  const workDir = join(root, 'work');
  await mkdir(workDir);
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (const size of sizes) {
    const page = document.addPage(size);
    page.setRotation(degrees(pageRotation));
    page.drawText('ORIGINAL', { font, x: 20, y: 20 });
  }
  const inputPath = join(root, 'source.pdf');
  await writeFile(inputPath, await document.save());
  return { root, workDir, inputPath };
}

function pageContent(document: PDFDocument, pageIndex: number): string {
  const page = document.getPage(pageIndex);
  const contents = page.node.Contents();
  const objects = contents instanceof PDFArray ? contents.asArray() : contents === undefined ? [] : [contents];
  return objects.map((reference) => {
    const stream = reference instanceof PDFRef ? document.context.lookup(reference) : reference;
    return stream instanceof PDFRawStream
      ? Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1')
      : '';
  }).join('\n');
}

function textMatrix(content: string, text: string): number[] {
  const encoded = Buffer.from(text, 'ascii').toString('hex').toUpperCase();
  const textIndex = content.indexOf(`<${encoded}> Tj`);
  if (textIndex < 0) throw new Error(`Text ${text} missing from page content`);
  const matrix = [...content.slice(0, textIndex).matchAll(/([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) Tm/gu)].at(-1);
  if (matrix === undefined) throw new Error(`Text matrix for ${text} missing from page content`);
  return matrix.slice(1).map(Number);
}

afterEach(async () => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('pdf-watermark options', () => {
  it('defaults to a centered, lightly transparent watermark on every page', () => {
    expect(pdfWatermarkOptionsSchema.parse({ text: 'DRAFT' })).toEqual({
      text: 'DRAFT', position: 'center', opacity: 0.25, rotation: 0, ranges: 'all'
    });
    expect(() => pdfWatermarkOptionsSchema.parse({ text: '  ', opacity: 0.25 })).toThrow();
    expect(() => pdfWatermarkOptionsSchema.parse({ text: 'DRAFT', opacity: 1.1 })).toThrow();
    expect(() => pdfWatermarkOptionsSchema.parse({ text: 'DRAFT', rotation: 181 })).toThrow();
    expect(() => pdfWatermarkOptionsSchema.parse({ text: 'DRAFT\nSECOND LINE' })).toThrow();
  });
});

describe('pdf-watermark adapter', () => {
  it('watermarks only selected pages, preserving source content and page count', async () => {
    const input = await fixture();
    const options = pdfWatermarkOptionsSchema.parse({ text: 'CONFIDENTIAL', position: 'center', opacity: 0.25, rotation: -45, ranges: '1,3-4' });
    const result = await createPdfWatermarkAdapter().run(context(input.workDir, input.inputPath, options));
    const output = result.outputs[0];
    if (output === undefined) throw new Error('output missing');
    expect(output).toMatchObject({ mime: 'application/pdf', suggestedName: 'source-watermarked.pdf', role: 'OUTPUT' });
    expect(output.path).not.toBe(input.inputPath);
    expect(output.path).toMatch(/[0-9a-f-]{36}\.pdf$/u);
    const document = await PDFDocument.load(await readFile(output.path));
    expect(document.getPageCount()).toBe(4);
    expect(pageContent(document, 0)).toContain('<434F4E464944454E5449414C> Tj');
    expect(pageContent(document, 1)).not.toContain('<434F4E464944454E5449414C> Tj');
    expect(pageContent(document, 2)).toContain('<434F4E464944454E5449414C> Tj');
    expect(pageContent(document, 3)).toContain('<434F4E464944454E5449414C> Tj');
    expect(pageContent(document, 0)).toContain('<4F524947494E414C> Tj');
    const matrix = textMatrix(pageContent(document, 0), 'CONFIDENTIAL');
    expect(matrix[0]).toBeCloseTo(Math.SQRT1_2, 3);
    expect(matrix[1]).toBeCloseTo(-Math.SQRT1_2, 3);
    expect(matrix[2]).toBeCloseTo(Math.SQRT1_2, 3);
    expect(matrix[3]).toBeCloseTo(Math.SQRT1_2, 3);
    const resources = document.getPage(0).node.Resources();
    const states = resources?.lookup(PDFName.of('ExtGState'), PDFDict);
    const opacities = states?.keys().map((key) => states.lookup(key, PDFDict).lookup(PDFName.of('ca'), PDFNumber).asNumber()) ?? [];
    expect(opacities).toContain(0.25);
  });

  it('applies the default all-pages range and positions corner text within the page', async () => {
    const input = await fixture([[400, 600], [300, 400]]);
    const document = await PDFDocument.create();
    const font = await document.embedFont(StandardFonts.Helvetica);
    const result = await createPdfWatermarkAdapter().run(context(
      input.workDir,
      input.inputPath,
      pdfWatermarkOptionsSchema.parse({ text: 'DRAFT', position: 'bottom-right' })
    ));
    const output = result.outputs[0];
    if (output === undefined) throw new Error('output missing');
    const outputDocument = await PDFDocument.load(await readFile(output.path));
    expect(outputDocument.getPageCount()).toBe(2);
    for (const [index, dimensions] of [[0, [400, 600]], [1, [300, 400]]] as const) {
      const content = pageContent(outputDocument, index);
      const matrix = textMatrix(content, 'DRAFT');
      const textWidth = font.widthOfTextAtSize('DRAFT', 48);
      const margin = Math.min(dimensions[0], dimensions[1]) * 0.05;
      expect(matrix[4]).toBeCloseTo(dimensions[0] - margin - textWidth, 2);
      expect(matrix[5]).toBeCloseTo(margin, 2);
    }
  });

  it.each([
    { pageRotation: 90, matrix: [0, 1, -1, 0] },
    { pageRotation: 180, matrix: [-1, 0, 0, -1] },
    { pageRotation: 270, matrix: [0, -1, 1, 0] }
  ])('positions bottom-right text in the visible page for $pageRotation-degree page rotation', async ({ pageRotation, matrix: expectedMatrix }) => {
    const input = await fixture([[400, 600]], pageRotation);
    const result = await createPdfWatermarkAdapter().run(context(
      input.workDir,
      input.inputPath,
      pdfWatermarkOptionsSchema.parse({ text: 'DRAFT', position: 'bottom-right' })
    ));
    const output = result.outputs[0];
    if (output === undefined) throw new Error('output missing');
    const outputDocument = await PDFDocument.load(await readFile(output.path));
    const matrix = textMatrix(pageContent(outputDocument, 0), 'DRAFT');
    const font = await outputDocument.embedFont(StandardFonts.Helvetica);
    const textWidth = font.widthOfTextAtSize('DRAFT', 48);
    const margin = 20;
    const displayWidth = pageRotation === 90 || pageRotation === 270 ? 600 : 400;
    const expectedPosition = pageRotation === 90
      ? [400 - margin, displayWidth - margin - textWidth]
      : pageRotation === 180
        ? [margin + textWidth, 600 - margin]
        : [margin, margin + textWidth];
    for (const [index, value] of expectedMatrix.entries()) expect(matrix[index]).toBeCloseTo(value, 6);
    expect(matrix[4]).toBeCloseTo(expectedPosition[0] ?? 0, 2);
    expect(matrix[5]).toBeCloseTo(expectedPosition[1] ?? 0, 2);
  });

  it('rejects invalid ranges and unsupported standard-font text without leaving partial output', async () => {
    const input = await fixture();
    const adapter = createPdfWatermarkAdapter();
    await expect(adapter.run(context(input.workDir, input.inputPath, pdfWatermarkOptionsSchema.parse({ text: 'DRAFT', ranges: '1,1-2' })))
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    await expect(adapter.run(context(input.workDir, input.inputPath, pdfWatermarkOptionsSchema.parse({ text: '🦄' })))
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    expect(await readdir(input.workDir)).toEqual([]);
  });

  it('honors cancellation and removes partial output', async () => {
    const input = await fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(createPdfWatermarkAdapter().run(context(
      input.workDir,
      input.inputPath,
      pdfWatermarkOptionsSchema.parse({ text: 'DRAFT' }),
      controller.signal
    ))).rejects.toMatchObject({ code: ErrorCode.CANCELLED });
    expect(await readdir(input.workDir)).toEqual([]);
  });
});
