import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { clearInterval, clearTimeout, setInterval, setTimeout } from 'node:timers';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const outputDir = join(root, 'docs', 'bench');
const timeoutMs = Number(process.env.BENCH_ORCHESTRATOR_TIMEOUT_MS ?? 900_000);
const maxOutputBytes = 256 * 1024;
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

function terminate(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32' && child.pid !== undefined) {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { shell: false, stdio: 'ignore' });
    killer.once('error', () => child.kill('SIGTERM'));
    return;
  }
  try {
    if (process.platform === 'win32' || child.pid === undefined) child.kill('SIGTERM');
    else process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
}

function run(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      shell: false,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...options
    });
    let stdout = '';
    let stderr = '';
    let outputBytes = 0;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const append = (target, chunk) => {
      const text = chunk.toString();
      outputBytes += Buffer.byteLength(text);
      if (outputBytes > maxOutputBytes) {
        terminate(child);
        finish(reject, new Error(`${command} produced more than ${maxOutputBytes} bytes of output`));
        return target;
      }
      return target + text;
    };
    const timer = setTimeout(() => {
      terminate(child);
      finish(reject, new Error(`${command} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout = append(stdout, chunk); });
    child.stderr.on('data', (chunk) => { stderr = append(stderr, chunk); });
    child.once('error', (error) => finish(reject, error));
    child.once('exit', (code, signal) => {
      if (code === 0) finish(resolvePromise, { stdout, stderr });
      else finish(reject, new Error(`${command} exited ${code ?? signal}: ${stderr.slice(0, 800)}`));
    });
  });
}

function parseMemoryBytes(value) {
  const match = /([0-9]+(?:[.][0-9]+)?)[ ]*(B|KiB|MiB|GiB|kB|MB|GB)/iu.exec(value);
  if (match === null) return null;
  const amount = Number(match[1]);
  const unit = match[2]?.toLowerCase();
  const multiplier = unit === 'b' ? 1 : unit === 'kib' ? 1024 : unit === 'mib' ? 1024 ** 2 : unit === 'gib' ? 1024 ** 3 : unit === 'kb' ? 1000 : unit === 'mb' ? 1000 ** 2 : unit === 'gb' ? 1000 ** 3 : null;
  return multiplier === null || !Number.isFinite(amount) ? null : Math.round(amount * multiplier);
}

async function hostCpuCount() {
  if (process.platform === 'win32') {
    const count = Number(process.env.NUMBER_OF_PROCESSORS);
    if (Number.isSafeInteger(count) && count > 0) return { count, source: 'NUMBER_OF_PROCESSORS' };
  } else {
    try {
      const result = await run('nproc', []);
      const count = Number(result.stdout.trim());
      if (Number.isSafeInteger(count) && count > 0) return { count, source: 'nproc' };
    } catch {
      // os.cpus is the portable fallback when nproc is not installed.
    }
  }
  return { count: os.cpus().length, source: 'node:os.cpus' };
}

async function assertWorkerContainer(containerId) {
  try {
    await run('docker', ['inspect', containerId]);
  } catch (cause) {
    throw new Error(
      `WORKER_CONTAINER_ID=${containerId} tidak dapat diakses; Docker/container wajib tersedia: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause }
    );
  }
}

async function runBenchmarks(containerId) {
  let peakBytes = null;
  const sample = containerId === null ? null : setInterval(async () => {
    try {
      const result = await run('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', containerId]);
      const value = parseMemoryBytes(result.stdout.split('/')[0] ?? '');
      if (value !== null) peakBytes = peakBytes === null ? value : Math.max(peakBytes, value);
    } catch {
      // The final child status remains authoritative; sampling gaps are recorded.
    }
  }, 500);
  try {
    const commands = [
      { name: 'image', args: ['bench:image'] },
      { name: 'docx', args: ['bench:docx'] }
    ];
    const results = [];
    for (const { name, args } of commands) {
      const startedAt = Date.now();
      const result = await run(pnpm, args);
      results.push({ name, durationMs: Date.now() - startedAt, stdout: result.stdout, stderr: result.stderr });
    }
    return { results, workerPeakMemoryBytes: peakBytes };
  } finally {
    if (sample !== null) clearInterval(sample);
  }
}

function decodeJson(output) {
  const trimmed = output.trim();
  const start = trimmed.indexOf('{');
  if (start < 0) return null;
  try { return JSON.parse(trimmed.slice(start)); } catch { return null; }
}

const workerContainerId = process.env.WORKER_CONTAINER_ID?.trim() || null;
const date = new Date().toISOString().slice(0, 10);
try {
  const cpu = await hostCpuCount();
  if (workerContainerId !== null) await assertWorkerContainer(workerContainerId);
  await run(pnpm, ['corpus:check']);
  const measured = await runBenchmarks(workerContainerId);
  const runStress = process.env.BENCH_RUN_STRESS === '1';
  if (runStress) {
    const stress = await run(pnpm, ['bench:stress']);
    measured.results.push({ name: 'stress', durationMs: null, stdout: stress.stdout, stderr: stress.stderr });
  }
  const report = {
    status: 'completed',
    date,
    host: { ocpu: cpu.count, ocpuSource: cpu.source, platform: process.platform, arch: process.arch },
    worker: workerContainerId === null
      ? { containerId: null, peakMemoryBytes: null, status: 'not measured', reason: 'Set WORKER_CONTAINER_ID to sample Docker worker memory.' }
      : { containerId: workerContainerId, peakMemoryBytes: measured.workerPeakMemoryBytes, status: measured.workerPeakMemoryBytes === null ? 'not measured' : 'measured' },
    stressRequested: runStress,
    benchmarks: measured.results.map((item) => ({ ...item, result: decodeJson(item.stdout) }))
  };
  await mkdir(outputDir, { recursive: true });
  await writeFile(join(outputDir, `${date}-orchestration.json`), `${JSON.stringify(report, null, 2)}\n`);
  const rows = report.benchmarks.map((item) => `| ${item.name} | completed | ${item.durationMs ?? 'not measured'} |`).join('\n');
  const markdownCode = String.fromCharCode(96);
  const markdown = `# Benchmark orchestration — ${date}\n\nStatus: **completed**. Host OCPU: **${cpu.count}** (source: ${markdownCode}${cpu.source}${markdownCode}).\n\nWorker Docker peak memory: ${report.worker.peakMemoryBytes === null ? `**not measured** (set ${markdownCode}WORKER_CONTAINER_ID${markdownCode})` : `**${report.worker.peakMemoryBytes} bytes**`}.\n\n| Command | Status | Duration (ms) |\n|---|---|---:|\n${rows}\n`;
  await writeFile(join(outputDir, `${date}-orchestration.md`), markdown);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} catch (cause) {
  const message = cause instanceof Error ? cause.message : String(cause);
  process.stderr.write(`Benchmark orchestration tidak selesai: ${message}\nTidak ada laporan orchestration yang ditulis; runtime/service yang hilang harus diperbaiki lalu jalankan ulang.\n`);
  process.exitCode = 1;
}
