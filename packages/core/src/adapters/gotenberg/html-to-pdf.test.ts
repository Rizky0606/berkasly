import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createLogger, ErrorCode, type AdapterContext } from '../../index.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGotenbergHtmlToPdfAdapter } from './html-to-pdf.js';

const PDF = Buffer.from('%PDF-1.7\nfixture\n', 'ascii');
const HTML = '<!doctype html><html><body><img src="http://169.254.169.254/latest/meta-data/">Dokumen</body></html>';
const roots: string[] = [];

async function makeContext(): Promise<AdapterContext<Record<string, never>>> {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-html-gotenberg-'));
  roots.push(root);
  const workDir = join(root, 'work');
  await mkdir(workDir);
  const inputPath = join(root, 'laporan.html');
  await writeFile(inputPath, HTML);
  return {
    jobId: '11111111-1111-4111-8111-111111111111',
    workDir,
    inputs: [{ id: '22222222-2222-4222-8222-222222222222', path: inputPath, mime: 'text/html', sizeBytes: Buffer.byteLength(HTML), originalName: 'laporan.html' }],
    options: {},
    signal: new AbortController().signal,
    limits: { maxUploadBytes: 100, maxBatchFiles: 1, maxPdfPages: 10, maxImagePixels: 1_000_000, zipMaxEntries: 10, zipMaxRatio: 10, zipMaxTotalBytes: 1_000_000 },
    logger: createLogger({ LOG_LEVEL: 'silent' }),
    progress: vi.fn(async () => undefined)
  };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('createGotenbergHtmlToPdfAdapter', () => {
  it('posts one uploaded HTML file as index.html to the Chromium HTML route', async () => {
    const context = await makeContext();
    const fetchMock = vi.fn(async (...args: Parameters<typeof fetch>): Promise<Response> => {
      const request = new Request(args[0], args[1]);
      const form = await request.formData();
      const file = form.get('files');
      expect(file).toBeInstanceOf(Blob);
      expect((file as Blob & { name: string }).name).toBe('index.html');
      expect(await (file as Blob).text()).toContain('<!doctype html>');
      return new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } });
    });
    const adapter = createGotenbergHtmlToPdfAdapter('http://gotenberg:3000', { fetch: fetchMock as typeof fetch });

    expect(adapter.resourceClass).toBe('heavy');
    expect(adapter.canHandle(context.inputs)).toBe(true);
    expect(adapter.canHandle([...context.inputs, ...context.inputs])).toBe(false);
    expect(adapter.canHandle([{ ...context.inputs[0]!, mime: 'text/plain' }])).toBe(false);
    const result = await adapter.run(context);

    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://gotenberg:3000/forms/chromium/convert/html');
    expect(result.outputs[0]).toMatchObject({ mime: 'application/pdf', suggestedName: 'laporan.pdf', role: 'OUTPUT' });
    expect(result.metrics).toEqual({ engine: 'gotenberg', attempts: 1 });
  });

  it('maps a Gotenberg rejection to a safe conversion error', async () => {
    const context = await makeContext();
    const adapter = createGotenbergHtmlToPdfAdapter('http://gotenberg:3000', {
      fetch: vi.fn(async () => new Response('private renderer diagnostics', { status: 500 })) as typeof fetch
    });

    await expect(adapter.run(context)).rejects.toMatchObject({ code: ErrorCode.ENGINE_FAILED, message: 'Engine gagal memproses file.' });
  });
});
