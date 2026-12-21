import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { clearInterval, clearTimeout, setInterval, setTimeout } from 'node:timers';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const outputDir = join(root, 'docs', 'bench');
const tempDir = join(root, '.tmp', 'bench-image');
const timeoutMs = Number(process.env.BENCH_TIMEOUT_MS ?? 180_000);
const coreRequire = createRequire(join(root, 'packages/core/package.json'));
const sharp = coreRequire('sharp');
const { PDFDocument } = coreRequire('pdf-lib');

const fixturePaths = [
  join(root, 'tests/fixtures/image-sample.webp'),
  join(root, 'tests/fixtures/image-transparent.png'),
  join(root, 'tests/fixtures/image-exif-orientation-6.jpg')
];
const heicFixture = join(root, 'tests/fixtures/image-heic-orientation-6.heic');

function elapsed() {
  return Math.max(0, Math.round(performance.now() - elapsed.started));
}

async function measure(operation) {
  let peakRss = process.memoryUsage().rss;
  let active = true;
  const sample = setInterval(() => {
    if (active) peakRss = Math.max(peakRss, process.memoryUsage().rss);
  }, 10);
  elapsed.started = performance.now();
  let timer;
  try {
    const output = await Promise.race([
      operation(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`benchmark operation timed out after ${timeoutMs}ms`)), timeoutMs);
      })
    ]);
    return { output, durationMs: elapsed(), peakRss };
  } finally {
    active = false;
    clearInterval(sample);
    clearTimeout(timer);
  }
}

async function outputFor(operation, input) {
  const source = sharp(input, { failOn: 'warning' });
  if (operation === 'image.convert') return source.webp({ quality: 80 }).toBuffer();
  if (operation === 'image.resize') return source.resize({ width: 2000, height: 2000, fit: 'inside' }).toBuffer();
  if (operation === 'image.compress') return source.webp({ quality: 75 }).toBuffer();
  if (operation === 'image.strip_metadata') return source.toBuffer();
  if (operation === 'image.to_pdf') {
    const jpeg = await source.jpeg({ quality: 90 }).toBuffer();
    const image = await PDFDocument.create();
    const embedded = await image.embedJpg(jpeg);
    const page = image.addPage([embedded.width, embedded.height]);
    page.drawImage(embedded, { x: 0, y: 0, width: embedded.width, height: embedded.height });
    return Buffer.from(await image.save());
  }
  throw new Error(`unknown operation: ${operation}`);
}

async function generateFixture(path) {
  const width = 4000;
  const height = 3000;
  const channels = 3;
  const raw = Buffer.allocUnsafe(width * height * channels);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * channels;
      raw[offset] = x % 256;
      raw[offset + 1] = y % 256;
      raw[offset + 2] = (x + y) % 256;
    }
  }
  await sharp(raw, { raw: { width, height, channels } }).jpeg({ quality: 88 }).toFile(path);
}

function resultRow(fixture, operation, inputBytes, result) {
  return {
    fixture,
    operation,
    inputBytes,
    outputBytes: result.output.length,
    durationMs: result.durationMs,
    peakRssBytes: result.peakRss
  };
}

await mkdir(outputDir, { recursive: true });
await mkdir(tempDir, { recursive: true });
const generated = join(tempDir, 'image-12mp-generated.jpg');
const results = [];
try {
  await generateFixture(generated);
  const inputs = [...fixturePaths, generated];
  const operations = ['image.convert', 'image.resize', 'image.compress', 'image.strip_metadata', 'image.to_pdf'];
  for (const input of inputs) {
    const inputBytes = (await stat(input)).size;
    const fixture = input === generated ? 'image-12mp-generated.jpg' : input.slice(root.length + 1).replaceAll('\\', '/');
    for (const operation of operations) {
      const measured = await measure(() => outputFor(operation, input));
      results.push(resultRow(fixture, operation, inputBytes, measured));
    }
  }
  const heicInputBytes = (await stat(heicFixture)).size;
  for (const operation of operations) {
    results.push({ fixture: 'tests/fixtures/image-heic-orientation-6.heic', operation, inputBytes: heicInputBytes, outputBytes: null, durationMs: null, peakRssBytes: null, status: 'not measured', reason: 'Native HEIC support is unavailable in this benchmark environment.' });
  }
  const date = new Date().toISOString().slice(0, 10);
  const markdownRows = results.map((item) => `| ${item.fixture} | ${item.operation} | ${item.inputBytes} | ${item.outputBytes ?? 'not measured'} | ${item.durationMs ?? 'not measured'} | ${item.peakRssBytes ?? 'not measured'} | ${item.reason ?? ''} |`).join('\n');
  const markdown = `# Image benchmark — ${date}\n\nMeasured with \`tools/bench/image.mjs\`; generated 12MP fixture is removed after the run.\n\n| Fixture | Operation | Input bytes | Output bytes | Duration (ms) | Peak RSS (bytes) | Notes |\n|---|---|---:|---:|---:|---:|---|\n${markdownRows}\n`;
  await writeFile(join(outputDir, `${date}-image.md`), markdown);
  await writeFile(join(outputDir, 'baseline.json'), `${JSON.stringify({ date, benchmark: 'image', results }, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify({ date, results }, null, 2)}\n`);
} finally {
  await rm(tempDir, { recursive: true, force: true });
}
