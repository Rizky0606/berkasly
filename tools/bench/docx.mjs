import { Buffer } from 'node:buffer';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { performance } from 'node:perf_hooks';

const { AbortSignal, Blob, FormData, fetch } = globalThis;

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const fixtures = [1, 10, 50].map((pages) => join(root, 'tests', 'fixtures', `docx-benchmark-${pages}-page.docx`));
const outputDir = join(root, 'docs', 'bench');
const gotenbergUrl = process.env.GOTENBERG_URL ?? 'http://localhost:3001';
const gotenbergContainerOverride = process.env.GOTENBERG_CONTAINER_ID?.trim() || null;
const timeoutMs = Number(process.env.BENCH_TIMEOUT_MS ?? 180_000);

function run(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { ...options, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`${command} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`${command} exited ${code ?? signal}: ${stderr.slice(0, 500)}`));
      else resolvePromise(stdout);
    });
  });
}

async function resolveGotenbergContainer() {
  if (gotenbergContainerOverride !== null) return gotenbergContainerOverride;
  try {
    const id = await run('docker', ['compose', '-f', 'docker-compose.yml', 'ps', '-q', 'gotenberg'], { cwd: root });
    return id.trim() || null;
  } catch {
    return null;
  }
}

function parseMemoryBytes(value) {
  const match = /([0-9]+(?:[.][0-9]+)?)[ ]*(B|KiB|MiB|GiB|kB|MB|GB)/iu.exec(value);
  if (match === null) return null;
  const amount = Number(match[1]);
  const unit = match[2]?.toLowerCase();
  const multiplier = unit === 'b' ? 1 : unit === 'kib' ? 1024 : unit === 'mib' ? 1024 ** 2 : unit === 'gib' ? 1024 ** 3 : unit === 'kb' ? 1000 : unit === 'mb' ? 1000 ** 2 : unit === 'gb' ? 1000 ** 3 : null;
  return multiplier === null || !Number.isFinite(amount) ? null : Math.round(amount * multiplier);
}

async function samplePeakMemory(containerId, operation) {
  if (containerId === null) return { result: await operation(), peakBytes: null };
  let peakBytes = null;
  let active = true;
  const sampling = (async () => {
    while (active) {
      try {
        const stats = await run('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', containerId], { cwd: root });
        const used = parseMemoryBytes(stats.split('/')[0] ?? '');
        if (used !== null && (peakBytes === null || used > peakBytes)) peakBytes = used;
      } catch {
        // Docker sampling is optional; conversion remains the authoritative measurement.
      }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
    }
  })();
  let result;
  try {
    result = await operation();
  } finally {
    active = false;
    await sampling;
  }
  return { result, peakBytes };
}

async function convert(input, containerId) {
  const measured = await samplePeakMemory(containerId, async () => {
    const form = new FormData();
    form.append('files', new Blob([await readFile(input)]), basename(input));
    const started = performance.now();
    let response;
    try {
      response = await fetch(`${gotenbergUrl}/forms/libreoffice/convert`, { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      throw new Error(`Gotenberg is unavailable at ${gotenbergUrl}: ${error instanceof Error ? error.message : 'request failed'}`, { cause: error });
    }
    if (!response.ok) {
      const body = (await response.text()).slice(0, 300).replaceAll(/[\r\n]+/gu, ' ');
      throw new Error(`Gotenberg returned HTTP ${response.status}${body.length > 0 ? `: ${body}` : ''}`);
    }
    const pdf = Buffer.from(await response.arrayBuffer());
    return { durationMs: Math.round(performance.now() - started), pdf };
  });
  return { ...measured.result, peakMemoryBytes: measured.peakBytes };
}

function countPdfPages(pdf) {
  return (pdf.toString('latin1').match(/\/Type\s*\/Page(?!s)\b/gu) ?? []).length || null;
}

await mkdir(outputDir, { recursive: true });
const results = [];
const gotenbergContainerId = await resolveGotenbergContainer();
for (const fixture of fixtures) {
  const pages = Number(/(\d+)-page/u.exec(fixture)?.[1] ?? 0);
  const inputBytes = (await stat(fixture)).size;
  const result = await convert(fixture, gotenbergContainerId);
  const outputPath = join(outputDir, `docx-${pages}-page.pdf`);
  await writeFile(outputPath, result.pdf);
  let pageCount = null;
  for (const [command, args] of [['qpdf', ['--show-npages', outputPath]], ['pdfinfo', [outputPath]]] ) {
    try {
      const output = await run(command, args);
      pageCount = Number(command === 'qpdf' ? output.trim() : output.match(/^Pages:\s+(\d+)/mu)?.[1] ?? 0) || null;
      if (pageCount !== null) break;
    } catch {
      // qpdf is the production verifier; pdfinfo is a local fallback.
    }
  }
  if (pageCount === null) pageCount = countPdfPages(result.pdf);
  results.push({ pages, inputBytes, outputBytes: result.pdf.byteLength, durationMs: result.durationMs, pageCount, peakMemoryBytes: result.peakMemoryBytes });
}
const date = new Date().toISOString().slice(0, 10);
const markdown = `# DOCX baseline — ${date}\n\nEnvironment: Gotenberg \`${gotenbergUrl}\`; measure with \`tools/bench/docx.mjs\`.\n\n| DOCX | Input bytes | Output bytes | Duration (ms) | PDF pages | Peak RSS |\n|---:|---:|---:|---:|---:|---:|\n${results.map((item) => `| ${item.pages} | ${item.inputBytes} | ${item.outputBytes} | ${item.durationMs} | ${item.pageCount ?? 'not measured'} | ${item.peakMemoryBytes === null ? 'not measured' : `${item.peakMemoryBytes} bytes`} |`).join('\n')}\n`;
await writeFile(join(outputDir, `${date}.md`), markdown);
process.stdout.write(`${JSON.stringify({ gotenbergUrl, results }, null, 2)}\n`);
