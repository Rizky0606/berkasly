import { createRequire } from 'node:module';
import { accessSync, constants } from 'node:fs';
import { delimiter } from 'node:path';

const pathDirectories = (process.env.PATH ?? '').split(delimiter);
const requiredBinaries = ['gs', 'qpdf', 'pdftoppm', 'pdfinfo', 'heif-convert'];
const missingBinaries = requiredBinaries.filter((binary) => {
  for (const directory of pathDirectories) {
    try {
      accessSync(`${directory}/${binary}`, constants.X_OK);
      return false;
    } catch {
      continue;
    }
  }

  return true;
});
if (missingBinaries.length > 0) {
  process.stderr.write(`Missing required binaries: ${missingBinaries.join(', ')}\n`);
  process.exit(1);
}

const require = createRequire(import.meta.url);
const sharp = require('sharp') as { versions?: { vips?: string } };
const libvipsVersion = sharp.versions?.vips;
if (!libvipsVersion) {
  process.stderr.write('Sharp did not load its libvips runtime\n');
  process.exit(1);
}

const gotenbergUrl = process.env.GOTENBERG_URL;
if (gotenbergUrl === undefined) {
  process.stderr.write('Gotenberg healthcheck URL is missing\n');
  process.exit(1);
}

try {
  const response = await fetch(new URL('/health', gotenbergUrl), { signal: AbortSignal.timeout(3_000) });
  response.body?.cancel();
  if (!response.ok) throw new Error('unhealthy');
  process.stdout.write(`Worker healthy on ${process.arch}; libvips ${libvipsVersion}\n`);
} catch {
  process.stderr.write('Gotenberg is unavailable\n');
  process.exit(1);
}
