import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { clearInterval, clearTimeout, setInterval, setTimeout as setTimer } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const outputDir = join(root, 'docs', 'bench');
const baseUrl = (process.env.BENCH_BASE_URL ?? '').replace(/\/$/u, '');
const email = process.env.BENCH_EMAIL ?? '';
const password = process.env.BENCH_PASSWORD ?? '';
const pdfPath = process.env.PDF_BENCH_FIXTURE ?? '';
const docxPath = process.env.DOCX_BENCH_FIXTURE ?? join(root, 'tests', 'fixtures', 'docx-benchmark-50-page.docx');
const timeoutMs = Number(process.env.BENCH_STRESS_TIMEOUT_MS ?? 300_000);
const pollMs = Number(process.env.BENCH_STRESS_POLL_MS ?? 1_000);
const workerContainerId = process.env.WORKER_CONTAINER_ID?.trim() || null;

if (!baseUrl || !email || !password || !pdfPath) {
  process.stderr.write('Concurrency stress pending: set BENCH_BASE_URL, BENCH_EMAIL, BENCH_PASSWORD, and PDF_BENCH_FIXTURE (a real large PDF from the corpus). No result was written.\n');
  process.exit(1);
}

const startedAt = Date.now();
const deadline = startedAt + timeoutMs;
function requestSignal() {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error(`Stress timeout setelah ${timeoutMs}ms`);
  return AbortSignal.timeout(Math.min(remaining, 30_000));
}

function cookieFrom(response) {
  const header = response.headers.get('set-cookie');
  if (header === null) throw new Error('Login tidak mengembalikan session cookie.');
  return header.split(';', 1)[0];
}

async function jsonRequest(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, { ...options, signal: requestSignal() });
  const text = await response.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* safe error below */ }
  if (!response.ok) throw new Error(`${options.method ?? 'GET'} ${path} gagal HTTP ${response.status}: ${text.slice(0, 300)}`);
  return { response, body };
}

async function login() {
  const { response, body } = await jsonRequest('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const csrfToken = body?.csrfToken;
  if (typeof csrfToken !== 'string' || csrfToken.length === 0) throw new Error('Login tidak mengembalikan csrfToken.');
  return { cookie: cookieFrom(response), csrfToken };
}

async function upload(path, session) {
  const form = new FormData();
  form.append('files', new Blob([await readFile(path)]), path.split(/[\\/]/u).pop() ?? 'benchmark.bin');
  const { body } = await jsonRequest('/api/files', {
    method: 'POST',
    headers: { cookie: session.cookie, 'x-csrf-token': session.csrfToken },
    body: form
  });
  const id = body?.files?.[0]?.id;
  if (typeof id !== 'string') throw new Error(`Upload ${path} tidak mengembalikan file id.`);
  return id;
}

async function createJob(operation, fileId, session) {
  const { body } = await jsonRequest('/api/jobs', {
    method: 'POST',
    headers: { cookie: session.cookie, 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ operation, inputFileIds: [fileId], options: operation === 'pdf.compress' ? { preset: 'recommended' } : {} })
  });
  if (typeof body?.id !== 'string') throw new Error(`Pembuatan job ${operation} tidak mengembalikan job id.`);
  return body.id;
}

async function waitForJob(jobId, session) {
  while (Date.now() < deadline) {
    const { body } = await jsonRequest(`/api/jobs/${encodeURIComponent(jobId)}`, { headers: { cookie: session.cookie } });
    if (body?.status === 'COMPLETED') return { id: jobId, status: body.status, metrics: body.metrics ?? null };
    if (body?.status === 'FAILED' || body?.status === 'CANCELLED') {
      throw new Error(`Job ${jobId} berakhir ${body.status} (${body.error?.code ?? 'unknown'}).`);
    }
    await delay(Math.min(pollMs, Math.max(1, deadline - Date.now())));
  }
  throw new Error(`Job ${jobId} melewati batas waktu ${timeoutMs}ms.`);
}

function run(command, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimer(() => {
      child.kill('SIGTERM');
      if (!settled) {
        settled = true;
        reject(new Error(`${command} timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString().slice(0, 4096); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString().slice(0, 4096); });
    child.once('error', (error) => {
      clearTimeout(timer);
      if (!settled) { settled = true; reject(error); }
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (code === 0) resolvePromise(stdout);
      else reject(new Error(`${command} exited ${code ?? signal}: ${stderr.slice(0, 300)}`));
    });
  });
}

function parseMemory(value) {
  const match = /([0-9]+(?:[.][0-9]+)?)[ ]*(B|KiB|MiB|GiB|kB|MB|GB)/iu.exec(value);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2]?.toLowerCase();
  const multiplier = unit === 'b' ? 1 : unit === 'kib' ? 1024 : unit === 'mib' ? 1024 ** 2 : unit === 'gib' ? 1024 ** 3 : unit === 'kb' ? 1000 : unit === 'mb' ? 1000 ** 2 : unit === 'gb' ? 1000 ** 3 : null;
  return multiplier === null ? null : Math.round(amount * multiplier);
}

const memory = { peakBytes: null, samples: 0 };
let sampling;
if (workerContainerId !== null) {
  sampling = setInterval(async () => {
    try {
      const result = await run('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', workerContainerId]);
      const bytes = parseMemory(result.split('/')[0] ?? '');
      if (bytes !== null) memory.peakBytes = memory.peakBytes === null ? bytes : Math.max(memory.peakBytes, bytes);
      memory.samples += 1;
    } catch {
      // The stress result remains useful; missing Docker samples are recorded explicitly.
    }
  }, 500);
}

try {
  const [pdfStat, docxStat] = await Promise.all([stat(pdfPath), stat(docxPath)]);
  if (!pdfStat.isFile() || pdfStat.size <= 0 || !docxStat.isFile() || docxStat.size <= 0) throw new Error('Fixture PDF/DOCX harus berupa file regular non-empty.');
  const session = await login();
  const [pdfFileId, docxFileId] = await Promise.all([upload(pdfPath, session), upload(docxPath, session)]);
  const [pdfJobId, docxJobId] = await Promise.all([
    createJob('pdf.compress', pdfFileId, session),
    createJob('doc.to_pdf', docxFileId, session)
  ]);
  const [pdf, docx] = await Promise.all([waitForJob(pdfJobId, session), waitForJob(docxJobId, session)]);
  const report = {
    status: 'completed',
    date: new Date().toISOString().slice(0, 10),
    durationMs: Date.now() - startedAt,
    scenario: 'pdf.compress + doc.to_pdf concurrently',
    fixtures: { pdfPath, pdfBytes: pdfStat.size, docxPath, docxBytes: docxStat.size },
    jobs: { pdf, docx },
    worker: { containerId: workerContainerId, peakMemoryBytes: memory.peakBytes, samples: memory.samples, status: workerContainerId === null ? 'not measured' : memory.peakBytes === null ? 'not measured' : 'measured' }
  };
  await mkdir(outputDir, { recursive: true });
  await writeFile(join(outputDir, `${report.date}-stress.json`), `${JSON.stringify(report, null, 2)}\n`);
  const peakMemory = memory.peakBytes === null ? 'not measured' : `${memory.peakBytes} bytes`;
  const markdown = `# Concurrency stress — ${report.date}\n\nStatus: **completed**. Scenario: concurrent pdf.compress + doc.to_pdf.\n\n- PDF fixture: ${pdfPath} (${pdfStat.size} bytes)\n- DOCX fixture: ${docxPath} (${docxStat.size} bytes)\n- Duration: ${report.durationMs} ms\n- Worker peak memory: ${peakMemory}\n`;
  await writeFile(join(outputDir, `${report.date}-stress.md`), markdown);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} catch (cause) {
  process.stderr.write(`Concurrency stress tidak selesai: ${cause instanceof Error ? cause.message : String(cause)}\nTidak ada hasil stress yang ditulis.\n`);
  process.exitCode = 1;
} finally {
  clearInterval(sampling);
}
