import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const healthcheckSource = fileURLToPath(new URL('./healthcheck.ts', import.meta.url));

describe('worker healthcheck', () => {
  it('accepts an x64 runtime when required binaries and libvips are available', () => {
    const directory = mkdtempSync(join(tmpdir(), 'berkasly-worker-healthcheck-'));

    try {
      const binaryDirectory = join(directory, 'bin');
      const sharpDirectory = join(directory, 'node_modules', 'sharp');
      mkdirSync(binaryDirectory);
      mkdirSync(sharpDirectory, { recursive: true });

      for (const binary of ['gs', 'qpdf', 'pdftoppm', 'pdfinfo', 'heif-convert']) {
        const binaryPath = join(binaryDirectory, binary);
        writeFileSync(binaryPath, '');
        chmodSync(binaryPath, 0o755);
      }

      writeFileSync(join(sharpDirectory, 'package.json'), JSON.stringify({ main: 'index.cjs' }));
      writeFileSync(join(sharpDirectory, 'index.cjs'), "exports.versions = { vips: 'test' };\n");
      writeFileSync(join(directory, 'package.json'), JSON.stringify({ type: 'module' }));
      writeFileSync(join(directory, 'healthcheck.ts'), readFileSync(healthcheckSource));
      writeFileSync(join(directory, 'fetch.mjs'), "globalThis.fetch = async () => ({ ok: true, body: null });\n");
      writeFileSync(join(directory, 'runner.mjs'), "import './fetch.mjs';\nimport './healthcheck.ts';\n");

      const result = spawnSync(process.execPath, ['runner.mjs'], {
        cwd: directory,
        env: { ...process.env, GOTENBERG_URL: 'http://gotenberg:3000', PATH: `${binaryDirectory}${delimiter}${process.env.PATH ?? ''}` },
        encoding: 'utf8'
      });

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('Worker healthy on x64; libvips test');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
