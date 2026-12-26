import { spawn, type ChildProcess } from 'node:child_process';

import { AppError, ErrorCode } from '../errors.js';

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;

type TerminationReason = 'timeout' | 'aborted' | 'output_limit';

export interface SafeExecOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxStdoutBytes?: number;
  maxStderrBytes?: number;
}

export interface SafeExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  signal: NodeJS.Signals | null;
}

function validateOptions(options: SafeExecOptions): void {
  const numericOptions = [
    ['timeoutMs', options.timeoutMs],
    ['maxStdoutBytes', options.maxStdoutBytes],
    ['maxStderrBytes', options.maxStderrBytes]
  ] as const;

  for (const [name, value] of numericOptions) {
    const minimum = name === 'timeoutMs' ? 1 : 0;
    if (value !== undefined && (!Number.isSafeInteger(value) || value < minimum)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, `Opsi ${name} tidak valid.`);
    }
  }
}

function safeEngineError(message: string, cause?: unknown): AppError {
  return new AppError(ErrorCode.ENGINE_FAILED, message, { cause });
}

function killProcessGroup(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) {
    return Promise.resolve();
  }

  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      let finished = false;
      const fallback = (): void => {
        if (finished) {
          return;
        }
        finished = true;
        if (child.exitCode === null && !child.killed) {
          try {
            child.kill('SIGKILL');
          } catch {
            // The process may have exited between taskkill and the fallback.
          }
        }
        resolve();
      };
      const killer = spawn('taskkill.exe', ['/pid', String(pid), '/t', '/f'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore'
      });
      killer.once('error', fallback);
      killer.once('close', (code) => {
        if (code !== 0) {
          fallback();
          return;
        }
        finished = true;
        resolve();
      });
      killer.unref();
    });
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // The process may have exited before the kill reached its group.
    }
  }
  return Promise.resolve();
}

function terminationError(reason: TerminationReason): AppError {
  if (reason === 'timeout') {
    return new AppError(ErrorCode.ENGINE_TIMEOUT, 'Engine melebihi batas waktu.');
  }
  if (reason === 'aborted') {
    return new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
  }
  return safeEngineError('Engine menghasilkan output terlalu besar.');
}

export function safeExec(
  command: string,
  args: readonly string[] = [],
  options: SafeExecOptions = {}
): Promise<SafeExecResult> {
  if (command.trim().length === 0) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, 'Perintah engine tidak valid.');
  }
  validateOptions(options);

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxStdoutBytes = options.maxStdoutBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const maxStderrBytes = options.maxStderrBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

  if (options.signal?.aborted) {
    return Promise.reject(new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.'));
  }

  return new Promise<SafeExecResult>((resolve, reject) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env === undefined ? process.env : { ...process.env, ...options.env },
      shell: false,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let terminationReason: TerminationReason | null = null;
    let terminationPromise: Promise<void> | null = null;
    let settled = false;

    const timer = setTimeout(() => {
      terminate('timeout');
    }, timeoutMs);

    const cleanup = (): void => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };

    const fail = (error: AppError): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(error);
    };

    const terminate = (reason: TerminationReason): void => {
      if (terminationReason !== null || settled) {
        return;
      }
      terminationReason = reason;
      terminationPromise = killProcessGroup(child);
    };

    const onAbort = (): void => {
      terminate('aborted');
    };

    const collect = (stream: 'stdout' | 'stderr', chunk: Buffer | string): void => {
      if (terminationReason !== null || settled) {
        return;
      }
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (stream === 'stdout') {
        stdoutBytes += buffer.byteLength;
        if (stdoutBytes > maxStdoutBytes) {
          terminate('output_limit');
          return;
        }
        stdoutChunks.push(buffer);
        return;
      }
      stderrBytes += buffer.byteLength;
      if (stderrBytes > maxStderrBytes) {
        terminate('output_limit');
        return;
      }
      stderrChunks.push(buffer);
    };

    child.stdout?.on('data', (chunk: Buffer | string) => collect('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer | string) => collect('stderr', chunk));
    child.once('error', (error) => {
      if (terminationReason === null) {
        fail(new AppError(ErrorCode.ENGINE_UNAVAILABLE, 'Engine tidak tersedia.', { cause: error }));
      }
    });
    child.once('close', (exitCode, signal) => {
      if (settled) {
        return;
      }
      cleanup();
      settled = true;
      if (terminationReason !== null) {
        const reason = terminationReason;
        void (terminationPromise ?? Promise.resolve()).then(() => reject(terminationError(reason)));
        return;
      }
      if (exitCode !== 0 || exitCode === null) {
        reject(safeEngineError('Engine gagal memproses file.', new Error(`exitCode=${String(exitCode)} signal=${String(signal)}`)));
        return;
      }
      resolve({
        stdout: Buffer.concat(stdoutChunks, stdoutBytes).toString('utf8'),
        stderr: Buffer.concat(stderrChunks, stderrBytes).toString('utf8'),
        exitCode,
        signal
      });
    });

    options.signal?.addEventListener('abort', onAbort, { once: true });
  });
}
