import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createLogger, ErrorCode, type AdapterContext } from '../../index.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGotenbergDocToPdfAdapter } from './doc-to-pdf.js';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const TXT_MIME = 'text/plain; charset=utf-8';
const PDF = Buffer.from('%PDF-1.7\nfixture\n', 'ascii');
const contexts: Array<{ root: string; workDir: string }> = [];

function context(
  workDir: string,
  inputPath: string,
  mime = DOCX_MIME,
  originalName = 'laporan.docx',
  sizeBytes = 4,
  signal = new AbortController().signal
): AdapterContext<Record<string, never>> {
  return {
    jobId: '11111111-1111-4111-8111-111111111111',
    workDir,
    inputs: [{
      id: '22222222-2222-4222-8222-222222222222',
      path: inputPath,
      mime,
      sizeBytes,
      originalName
    }],
    options: {},
    signal,
    limits: {
      maxUploadBytes: 100,
      maxBatchFiles: 1,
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

async function fixtureContext(
  fixtureName = 'input.docx',
  mime = DOCX_MIME,
  originalName = 'laporan.docx'
): Promise<{ context: AdapterContext<Record<string, never>>; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-gotenberg-'));
  const workDir = join(root, 'work');
  await mkdir(workDir);
  const source = fixtureName.startsWith('input.')
    ? Buffer.from('docx')
    : await readFile(new URL(`../../../../../tests/fixtures/${fixtureName}`, import.meta.url));
  const inputPath = join(root, fixtureName);
  await writeFile(inputPath, source);
  contexts.push({ root, workDir });
  return {
    context: context(workDir, inputPath, mime, originalName, source.byteLength),
    cleanup: () => rm(root, { recursive: true, force: true })
  };
}

afterEach(async () => {
  while (contexts.length > 0) {
    const item = contexts.pop();
    if (item !== undefined) await rm(item.root, { recursive: true, force: true });
  }
});

describe('createGotenbergDocToPdfAdapter', () => {
  it('accepts one supported document input and posts multipart data to LibreOffice', async () => {
    const fixture = await fixtureContext();
    const fetchMock = vi.fn(async (...args: Parameters<typeof fetch>): Promise<Response> => {
      const request = new Request(args[0], args[1]);
      const form = await request.formData();
      const file = form.get('files');
      expect(file).toBeInstanceOf(Blob);
      expect((file as Blob & { name: string }).name).toBe('laporan.docx');
      expect(new Uint8Array(await (file as Blob).arrayBuffer())).toEqual(new Uint8Array(Buffer.from('docx')));
      return new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } });
    });
    const adapter = createGotenbergDocToPdfAdapter('http://gotenberg:3000', { fetch: fetchMock as typeof fetch });

    expect(adapter.resourceClass).toBe('heavy');
    expect(adapter.canHandle(fixture.context.inputs)).toBe(true);
    expect(adapter.canHandle([{ mime: XLSX_MIME, sizeBytes: 4 }, { mime: DOCX_MIME, sizeBytes: 4 }])).toBe(false);
    expect(adapter.canHandle([{ mime: 'application/pdf', sizeBytes: 4 }])).toBe(false);

    const result = await adapter.run(fixture.context);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://gotenberg:3000/forms/libreoffice/convert');
    expect(result.outputs[0]).toMatchObject({ mime: 'application/pdf', suggestedName: 'laporan.pdf', role: 'OUTPUT' });
    expect(await readFile(result.outputs[0]?.path ?? '')).toEqual(PDF);
    expect(result.metrics).toEqual({ engine: 'gotenberg', attempts: 1 });
  });

  it('sends ODT, ODS, ODP, and RTF to the existing LibreOffice route', async () => {
    const cases = [
      ['laporan.odt', 'application/vnd.oasis.opendocument.text'],
      ['anggaran.ods', 'application/vnd.oasis.opendocument.spreadsheet'],
      ['presentasi.odp', 'application/vnd.oasis.opendocument.presentation'],
      ['catatan.rtf', 'application/rtf']
    ] as const;
    for (const [originalName, mime] of cases) {
      const fixture = await fixtureContext('input.bin', mime, originalName);
      const fetchMock = vi.fn(async (...args: Parameters<typeof fetch>): Promise<Response> => {
        const request = new Request(args[0], args[1]);
        const file = (await request.formData()).get('files');
        expect((file as Blob & { name: string }).name).toBe(originalName);
        return new Response(PDF, { status: 200 });
      });
      const adapter = createGotenbergDocToPdfAdapter('http://gotenberg:3000', { fetch: fetchMock as typeof fetch });
      expect(adapter.canHandle(fixture.context.inputs)).toBe(true);
      const result = await adapter.run(fixture.context);
      expect(fetchMock.mock.calls[0]?.[0]).toBe('http://gotenberg:3000/forms/libreoffice/convert');
      expect(result.outputs[0]?.suggestedName).toBe(`${originalName.replace(/\.\w+$/u, '')}.pdf`);
    }
  });

  it('sends XLSX, PPTX, and Unicode TXT fixtures without changing the LibreOffice route', async () => {
    const cases = [
      ['doc-to-pdf.xlsx', XLSX_MIME, 'laporan.xlsx'],
      ['doc-to-pdf.pptx', PPTX_MIME, 'presentasi.pptx'],
      ['doc-to-pdf.txt', TXT_MIME, 'catatan.txt']
    ] as const;
    for (const [fixtureName, mime, originalName] of cases) {
      const fixture = await fixtureContext(fixtureName, mime, originalName);
      const fetchMock = vi.fn(async (...args: Parameters<typeof fetch>): Promise<Response> => {
        const request = new Request(args[0], args[1]);
        const form = await request.formData();
        const file = form.get('files');
        expect(file).toBeInstanceOf(Blob);
        expect((file as Blob & { name: string }).name).toBe(originalName);
        expect((await (file as Blob).arrayBuffer()).byteLength).toBeGreaterThan(0);
        return new Response(PDF, { status: 200 });
      });
      const adapter = createGotenbergDocToPdfAdapter('http://gotenberg:3000', { fetch: fetchMock as typeof fetch });
      const result = await adapter.run(fixture.context);
      expect(fetchMock.mock.calls[0]?.[0]).toBe('http://gotenberg:3000/forms/libreoffice/convert');
      expect(result.outputs[0]?.suggestedName).toBe(`${originalName.replace(/\.\w+$/u, '')}.pdf`);
      expect(result.warnings).toEqual([]);
    }
  });

  it('truncates astral-Unicode output names without leaving a lone surrogate', async () => {
    const fixture = await fixtureContext('input.docx', DOCX_MIME, `${'😀'.repeat(300)}.docx`);
    const adapter = createGotenbergDocToPdfAdapter('http://gotenberg:3000', {
      fetch: vi.fn(async () => new Response(PDF, { status: 200 })) as typeof fetch
    });
    const result = await adapter.run(fixture.context);
    const outputName = result.outputs[0]?.suggestedName ?? '';
    expect(Array.from(outputName.replace(/\.pdf$/u, '')).length).toBe(240);
    expect(outputName).not.toMatch(/[\uD800-\uDFFF]/u);
  });

  it('warns when XLSX worksheet metadata exceeds the wide-sheet threshold', async () => {
    const fixture = await fixtureContext('doc-to-pdf-wide.xlsx', XLSX_MIME, 'sangat-lebar.xlsx');
    const adapter = createGotenbergDocToPdfAdapter('http://gotenberg:3000', {
      fetch: vi.fn(async () => new Response(PDF, { status: 200 })) as typeof fetch
    });
    const result = await adapter.run(fixture.context);
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'FIDELITY_MAY_DIFFER' })]);
  });
  it('retries transient Gotenberg responses once and records attempts', async () => {
    const fixture = await fixtureContext();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('temporarily unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response(PDF, { status: 200 }));
    const sleep = vi.fn(async () => undefined);
    const adapter = createGotenbergDocToPdfAdapter('http://gotenberg:3000', {
      fetch: fetchMock as typeof fetch,
      sleep
    });

    const result = await adapter.run(fixture.context);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(100);
    expect(result.metrics).toEqual({ engine: 'gotenberg', attempts: 2 });
  });

  it('maps unavailable and protected documents to safe error codes', async () => {
    const fixture = await fixtureContext();
    const unavailable = createGotenbergDocToPdfAdapter('http://gotenberg:3000', {
      fetch: vi.fn().mockRejectedValue(new TypeError('socket details must not escape')) as typeof fetch,
      sleep: vi.fn(async () => undefined)
    });
    await expect(unavailable.run(fixture.context)).rejects.toMatchObject({ code: ErrorCode.ENGINE_UNAVAILABLE });

    const protectedDocument = createGotenbergDocToPdfAdapter('http://gotenberg:3000', {
      fetch: vi.fn(async () => new Response('document is password protected', { status: 422 })) as typeof fetch
    });
    await expect(protectedDocument.run(fixture.context)).rejects.toMatchObject({ code: ErrorCode.PASSWORD_PROTECTED });
  });

  it('stops before requesting when the job is already aborted', async () => {
    const fixture = await fixtureContext();
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.fn() as unknown as typeof fetch;
    const adapter = createGotenbergDocToPdfAdapter('http://gotenberg:3000', { fetch: fetchMock });

    await expect(adapter.run(context(
      fixture.context.workDir,
      fixture.context.inputs[0]?.path ?? '',
      DOCX_MIME,
      'laporan.docx',
      4,
      controller.signal
    )))
      .rejects.toMatchObject({ code: ErrorCode.CANCELLED });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
