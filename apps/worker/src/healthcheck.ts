import { createRequire } from 'node:module';
import { accessSync, constants } from 'node:fs';
import { delimiter } from 'node:path';

if (process.arch !== 'arm64') {
  process.stderr.write(`Expected arm64 runtime, got ${process.arch}\n`);
  process.exit(1);
}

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

process.stdout.write(`Worker healthy on ${process.arch}; libvips ${libvipsVersion}\n`);
