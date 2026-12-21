import { access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ErrorCode } from '../errors.js';
import { safeExec } from './safe-exec.js';
const node = process.execPath;
const temporaryMarkers = [];
async function expectMissing(path) {
    await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' });
}
describe('safeExec', () => {
    afterEach(async () => {
        await Promise.all(temporaryMarkers.splice(0).map((path) => rm(path, { force: true })));
    });
    it('passes arguments literally and captures successful output', async () => {
        const result = await safeExec(node, ['-e', 'process.stdout.write(process.argv[1])', 'literal;not-shell'], {
            timeoutMs: 2_000,
            maxStdoutBytes: 100,
            maxStderrBytes: 100
        });
        expect(result).toMatchObject({ stdout: 'literal;not-shell', stderr: '', exitCode: 0, signal: null });
    });
    it('does not expose raw engine output in safe errors', async () => {
        await expect(safeExec(node, ['-e', "process.stderr.write('raw secret output'); process.exit(3)"], { timeoutMs: 2_000 }))
            .rejects.toMatchObject({ code: ErrorCode.ENGINE_FAILED, message: 'Engine gagal memproses file.' });
    });
    it('rejects stdout and stderr that exceed their independent limits', async () => {
        await expect(safeExec(node, ['-e', "process.stdout.write('123456')"], { maxStdoutBytes: 5, timeoutMs: 2_000 }))
            .rejects.toMatchObject({ code: ErrorCode.ENGINE_FAILED });
        await expect(safeExec(node, ['-e', "process.stderr.write('123456')"], { maxStderrBytes: 5, timeoutMs: 2_000 }))
            .rejects.toMatchObject({ code: ErrorCode.ENGINE_FAILED });
    });
    it('kills the entire process group on timeout', async () => {
        const marker = join(tmpdir(), `berkasly-safe-exec-timeout-${Date.now()}-${Math.random()}.marker`);
        temporaryMarkers.push(marker);
        const script = [
            "const { spawn } = require('node:child_process');",
            "const { writeFileSync } = require('node:fs');",
            `spawn(process.execPath, ['-e', ${JSON.stringify(`setTimeout(() => writeFileSync(${JSON.stringify(marker)}, 'orphan'), 500)`)}], { stdio: 'ignore' });`,
            'setTimeout(() => {}, 5000);'
        ].join('');
        await expect(safeExec(node, ['-e', script], { timeoutMs: 100 })).rejects.toMatchObject({ code: ErrorCode.TIMEOUT });
        // Real time is required here: this verifies that the OS has not allowed the child to outlive its killed group.
        await new Promise((resolve) => setTimeout(resolve, 800));
        await expectMissing(marker);
    });
    it('kills the entire process group when aborted', async () => {
        const marker = join(tmpdir(), `berkasly-safe-exec-abort-${Date.now()}-${Math.random()}.marker`);
        temporaryMarkers.push(marker);
        const controller = new AbortController();
        const script = [
            "const { spawn } = require('node:child_process');",
            "const { writeFileSync } = require('node:fs');",
            `spawn(process.execPath, ['-e', ${JSON.stringify(`setTimeout(() => writeFileSync(${JSON.stringify(marker)}, 'orphan'), 500)`)}], { stdio: 'ignore' });`,
            'setTimeout(() => {}, 5000);'
        ].join('');
        const execution = safeExec(node, ['-e', script], { signal: controller.signal, timeoutMs: 2_000 });
        setTimeout(() => controller.abort(), 100);
        await expect(execution).rejects.toMatchObject({ code: ErrorCode.CANCELLED });
        // Real time is required here: this verifies that the OS has not allowed the child to outlive its killed group.
        await new Promise((resolve) => setTimeout(resolve, 800));
        await expectMissing(marker);
    });
    it('rejects an already aborted signal before spawning', async () => {
        const controller = new AbortController();
        controller.abort();
        await expect(safeExec(node, ['-e', 'process.exit(0)'], { signal: controller.signal }))
            .rejects.toMatchObject({ code: ErrorCode.CANCELLED });
    });
});
