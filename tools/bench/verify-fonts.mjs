import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { inflateRawSync } from 'node:zlib';
import { basename, resolve } from 'node:path';
import { argv, exit, stderr, stdout } from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';

const expected = new Map([
  ['Calibri', ['Carlito', 'Calibri', 'Liberation Sans']],
  ['Arial', ['Arial', 'Liberation Sans']],
  ['Times New Roman', ['Times New Roman', 'Liberation Serif']]
]);
const COMMAND_TIMEOUT_MS = 15_000;

function zipEntries(buffer) {
  const entries = new Map();
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const name = buffer.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
    const data = buffer.subarray(offset + 30 + nameLength + extraLength, offset + 30 + nameLength + extraLength + compressedSize);
    entries.set(name, method === 8 ? inflateRawSync(data).toString('utf8') : data.toString('utf8'));
    offset += 30 + nameLength + extraLength + compressedSize;
  }
  return entries;
}

function fontDeclarations(xml) {
  const found = new Set();
  for (const match of xml.matchAll(/w:rFonts[^>]*w:(?:ascii|hAnsi|cs)="([^"]+)"/gu)) {
    const name = match[1];
    if (name !== undefined) found.add(name);
  }
  return found;
}

function normalizeFontName(name) {
  return name.replace(/^[A-Z]{6}\+/u, '').replaceAll(/[\s-]+/gu, '').toLowerCase();
}

function run(command, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let errorOutput = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`${command} timed out`));
    }, COMMAND_TIMEOUT_MS);
    child.stdout.on('data', (chunk) => {
      output = `${output}${chunk.toString()}`.slice(0, 256 * 1024);
    });
    child.stderr.on('data', (chunk) => {
      errorOutput = `${errorOutput}${chunk.toString()}`.slice(0, 4096);
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`${command} exited ${code ?? signal}: ${errorOutput}`));
      else resolvePromise(output);
    });
  });
}

function parsePdffonts(output) {
  const names = new Set();
  const embedded = new Set();
  for (const line of output.split(/\r?\n/u).slice(2)) {
    const fields = line.trim().split(/\s+/u);
    if (fields.length < 4 || fields[0] === undefined) continue;
    const name = fields[0];
    names.add(name);
    if (fields[2] === 'yes') embedded.add(name);
  }
  return { names, embedded };
}

function parsePdfObjects(pdf) {
  const objects = new Map();
  for (const match of pdf.matchAll(/(?:^|\r?\n)(\d+)\s+\d+\s+obj\b([\s\S]{0,32768}?)\bendobj\b/gu)) {
    const objectId = match[1];
    const body = match[2];
    if (objectId !== undefined && body !== undefined) objects.set(objectId, body);
  }
  const names = new Set();
  const embedded = new Set();
  for (const body of objects.values()) {
    const descriptorId = /\/FontDescriptor\s+(\d+)\s+\d+\s+R/u.exec(body)?.[1];
    const descriptor = descriptorId === undefined ? body : objects.get(descriptorId) ?? '';
    const isEmbedded = /\/FontFile(?:2|3)?\b/u.test(descriptor);
    for (const match of body.matchAll(/\/BaseFont\s*\/([A-Za-z0-9+_-]+)/gu)) {
      const name = match[1];
      if (name === undefined) continue;
      const normalized = name.replace(/^[A-Z]{6}\+/u, '');
      names.add(normalized);
      if (isEmbedded) embedded.add(normalized);
    }
  }
  if (names.size === 0) {
    for (const match of pdf.matchAll(/\/BaseFont\s*\/([A-Za-z0-9+_-]+)/gu)) {
      const name = match[1];
      if (name !== undefined) names.add(name.replace(/^[A-Z]{6}\+/u, ''));
    }
  }
  return { names, embedded };
}

async function pdfFontInfo(pdfPath, pdf) {
  try {
    const parsed = parsePdffonts(await run('pdffonts', [pdfPath]));
    if (parsed.names.size > 0) return parsed;
  } catch {
    // Fall back to bounded PDF object parsing when Poppler is unavailable.
  }
  return parsePdfObjects(pdf);
}

const [docxPath, pdfPath] = argv.slice(2);
if (docxPath === undefined || pdfPath === undefined) {
  stderr.write('Usage: node tools/bench/verify-fonts.mjs <input.docx> <output.pdf>\n');
  exit(2);
}
const docx = zipEntries(await readFile(resolve(docxPath))).get('word/document.xml');
if (docx === undefined) {
  stderr.write(`Missing word/document.xml in ${basename(docxPath)}\n`);
  exit(1);
}
const declared = fontDeclarations(docx);
const pdf = (await readFile(resolve(pdfPath))).toString('latin1');
const outputInfo = await pdfFontInfo(resolve(pdfPath), pdf);
const outputFonts = outputInfo.names;
const embeddedFonts = outputInfo.embedded;
const missing = [];
for (const sourceFont of declared) {
  const substitutes = expected.get(sourceFont);
  if (substitutes === undefined) {
    missing.push(`${sourceFont}: not covered by verifier`);
    continue;
  }
  const matchingFonts = [...outputFonts].filter((font) => substitutes.some((candidate) => normalizeFontName(font).includes(normalizeFontName(candidate))));
  if (matchingFonts.length === 0) {
    missing.push(`${sourceFont}: no expected embedded/substitute font in ${[...outputFonts].join(', ')}`);
  } else if (!matchingFonts.some((font) => embeddedFonts.has(font))) {
    missing.push(`${sourceFont}: expected font is not embedded (${matchingFonts.join(', ')})`);
  }
}
if (missing.length > 0) {
  stderr.write(`${missing.join('\n')}\n`);
  exit(1);
}
stdout.write(`${JSON.stringify({ input: basename(docxPath), output: basename(pdfPath), declaredFonts: [...declared], pdfFonts: [...outputFonts], embeddedFonts: [...embeddedFonts], status: 'ok' }, null, 2)}\n`);
