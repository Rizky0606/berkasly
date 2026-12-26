import { open, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { DOMParser, type Document, type Element, type Node } from '@xmldom/xmldom';
import sharp from 'sharp';

import { AppError, ErrorCode, type ErrorCode as ErrorCodeType } from '../../errors.js';
import { MAX_SVG_INPUT_BYTES, MAX_SVG_RASTER_EDGE, svgToRasterOptionsSchema, type SvgToRasterOptions } from '../../contracts/operations/svg-to-raster.js';
import type { Adapter, AdapterContext, AdapterResult } from '../types.js';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const SVG_MIME = 'image/svg+xml';
const ELEMENTS: Record<string, true> = {
  svg: true, g: true, rect: true, circle: true, ellipse: true, line: true, polyline: true, polygon: true, path: true
};
const NUMBER_ATTRIBUTES: Record<string, true> = {
  x: true, y: true, cx: true, cy: true, r: true, rx: true, ry: true, width: true, height: true,
  x1: true, x2: true, y1: true, y2: true, 'stroke-width': true
};
const COMMON_ATTRIBUTES: Record<string, true> = {
  ...NUMBER_ATTRIBUTES, fill: true, stroke: true, 'fill-rule': true, 'stroke-linecap': true, 'stroke-linejoin': true,
  opacity: true, 'fill-opacity': true, 'stroke-opacity': true, points: true, d: true
};
const MAX_SVG_NODES = 10_000;
const MAX_SVG_DEPTH = 64;
const MAX_SVG_COORDINATE = 10_000_000;
const MAX_SVG_PATH_LENGTH = 32_768;
const MAX_SVG_PATH_SEGMENTS = 10_000;
const MAX_SVG_PATH_NUMBERS = MAX_SVG_PATH_SEGMENTS * 6;

function invalidSvg(code: ErrorCodeType = ErrorCode.CORRUPT_FILE): AppError {
  const message = code === ErrorCode.FILE_TOO_LARGE ? 'Ukuran SVG melebihi batas.' : 'File SVG tidak valid atau tidak didukung.';
  return new AppError(code, message);
}

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function parseNumber(value: string): number | null {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && Math.abs(parsed) <= MAX_SVG_COORDINATE ? parsed : null;
}

function parseSvgLength(value: string | null): number | null {
  if (value === null) return null;
  const match = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(px|in|cm|mm|pt|pc)?\s*$/iu.exec(value);
  if (match === null) return null;
  const number = Number(match[1]);
  if (!Number.isFinite(number) || number <= 0) return null;
  const unit = match[2]?.toLowerCase();
  const scale = unit === 'in' ? 96 : unit === 'cm' ? 96 / 2.54 : unit === 'mm' ? 96 / 25.4 : unit === 'pt' ? 96 / 72 : unit === 'pc' ? 16 : 1;
  const pixels = number * scale;
  return Number.isFinite(pixels) ? pixels : null;
}

function safePathData(value: string, state: { segments: number }): boolean {
  if (value.length > MAX_SVG_PATH_LENGTH) return false;
  const tokens = /[MmZzLlHhVvCcSsQqTtAa]|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/gy;
  let offset = 0;
  let numericTokens = 0;
  let commandTokens = 0;
  while (offset < value.length) {
    while (offset < value.length && /[\s,]/u.test(value[offset] ?? '')) offset += 1;
    if (offset >= value.length) break;
    tokens.lastIndex = offset;
    const match = tokens.exec(value);
    if (match === null) return false;
    if (!/^[MmZzLlHhVvCcSsQqTtAa]$/u.test(match[0])) {
      const number = Number(match[0]);
      numericTokens += 1;
      if (!Number.isFinite(number) || Math.abs(number) > MAX_SVG_COORDINATE || numericTokens > MAX_SVG_PATH_NUMBERS) return false;
    } else {
      commandTokens += 1;
      if (commandTokens > MAX_SVG_PATH_SEGMENTS || state.segments + commandTokens > MAX_SVG_PATH_SEGMENTS) return false;
    }
    offset = tokens.lastIndex;
  }
  state.segments += commandTokens;
  return commandTokens > 0;
}

function safeAttributeValue(name: string, value: string, state: { segments: number }): boolean {
  if (value.length > 65_536 || /[\u0000-\u001f\u007f]/u.test(value)
    || /url\s*\(|javascript:|data:|https?:|file:|@import|expression\s*\(/iu.test(value)) return false;
  if (NUMBER_ATTRIBUTES[name] === true) {
    const number = parseNumber(value.replace(/px$/iu, ''));
    return number !== null && (!['r', 'rx', 'ry', 'width', 'height', 'stroke-width'].includes(name) || number >= 0);
  }
  if (name === 'd') return safePathData(value, state);
  if (name === 'points') {
    const points = value.trim().split(/[\s,]+/u).map(Number);
    return points.length >= 4 && points.length % 2 === 0 && points.every((point) => Number.isFinite(point) && Math.abs(point) <= MAX_SVG_COORDINATE);
  }
  if (name === 'fill' || name === 'stroke') return /^(?:none|transparent|currentColor|#[\da-f]{3,8}|[a-z]{1,32}|(?:rgb|rgba)\([\d.,%\s+-]+\))$/iu.test(value.trim());
  if (name === 'fill-rule') return value === 'nonzero' || value === 'evenodd';
  if (name === 'stroke-linecap') return value === 'butt' || value === 'round' || value === 'square';
  if (name === 'stroke-linejoin') return value === 'miter' || value === 'round' || value === 'bevel';
  if (name === 'opacity' || name === 'fill-opacity' || name === 'stroke-opacity') {
    const number = parseNumber(value);
    return number !== null && number >= 0 && number <= 1;
  }
  return false;
}

function safeElement(element: Element, pathState: { segments: number }): string {
  if (element.namespaceURI !== SVG_NAMESPACE || element.prefix !== null || element.localName === null
    || ELEMENTS[element.localName] !== true) return '';
  let output = `<${element.localName}`;
  for (let index = 0; index < element.attributes.length; index += 1) {
    const attribute = element.attributes.item(index);
    if (attribute === null) continue;
    if (attribute.namespaceURI != null || attribute.prefix != null
      || COMMON_ATTRIBUTES[attribute.name] !== true || !safeAttributeValue(attribute.name, attribute.value, pathState)) continue;
    output += ` ${attribute.name}="${escapeAttribute(attribute.value)}"`;
  }
  output += '>';
  for (let child = element.firstChild; child !== null; child = child.nextSibling) {
    if (child.nodeType === 1) output += safeElement(child as Element, pathState);
  }
  return `${output}</${element.localName}>`;
}

function dimensions(root: Element): { width: number; height: number; viewBox: [number, number, number, number] } {
  const viewBoxValue = root.getAttribute('viewBox');
  let viewBox: [number, number, number, number] | null = null;
  if (viewBoxValue !== null) {
    const values = viewBoxValue.trim().split(/[\s,]+/u).map(parseNumber);
    if (values.length !== 4 || values.some((value) => value === null) || (values[2] ?? 0) <= 0 || (values[3] ?? 0) <= 0) throw invalidSvg();
    viewBox = [values[0] as number, values[1] as number, values[2] as number, values[3] as number];
  }
  const declaredWidth = parseSvgLength(root.getAttribute('width'));
  const declaredHeight = parseSvgLength(root.getAttribute('height'));
  if ((root.hasAttribute('width') && declaredWidth === null) || (root.hasAttribute('height') && declaredHeight === null)) throw invalidSvg();
  const box: [number, number, number, number] = viewBox ?? [0, 0, declaredWidth ?? 300, declaredHeight ?? 150];
  const width = declaredWidth ?? (declaredHeight === null ? box[2] : declaredHeight * box[2] / box[3]);
  const height = declaredHeight ?? (declaredWidth === null ? box[3] : declaredWidth * box[3] / box[2]);
  if (![width, height].every((value) => Number.isFinite(value) && value > 0)) throw invalidSvg();
  const rasterWidth = Math.ceil(width);
  const rasterHeight = Math.ceil(height);
  if (rasterWidth > MAX_SVG_RASTER_EDGE || rasterHeight > MAX_SVG_RASTER_EDGE) throw invalidSvg(ErrorCode.OUTPUT_INVALID);
  return { width: rasterWidth, height: rasterHeight, viewBox: box };
}

function sanitizeSvg(source: string, maxPixels: number): { markup: string; width: number; height: number } {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(source)) throw invalidSvg();
  const diagnostics: string[] = [];
  let document: Document;
  try {
    document = new DOMParser({ onError: (_level: string, message: string) => { diagnostics.push(message); } }).parseFromString(source, 'image/svg+xml');
  } catch {
    throw invalidSvg();
  }
  const root = document.documentElement;
  if (diagnostics.length > 0 || document.doctype !== null || root === null || root.localName !== 'svg'
    || root.prefix != null || root.namespaceURI !== SVG_NAMESPACE) throw invalidSvg();
  for (let index = 0; index < document.childNodes.length; index += 1) {
    const node = document.childNodes.item(index);
    if (node === root || node?.nodeType === 7 || node?.nodeType === 8) continue;
    if (node?.nodeType === 3 && node.textContent?.trim() === '') continue;
    throw invalidSvg();
  }
  let nodeCount = 0;
  const pending: Array<{ node: Node; depth: number }> = [{ node: root, depth: 1 }];
  while (pending.length > 0) {
    const item = pending.pop();
    if (item === undefined) continue;
    nodeCount += 1;
    if (nodeCount > MAX_SVG_NODES || item.depth > MAX_SVG_DEPTH) throw invalidSvg();
    if (item.node.nodeType !== 1) continue;
    for (let child = item.node.firstChild; child !== null; child = child.nextSibling) {
      if (child.nodeType === 1) pending.push({ node: child, depth: item.depth + 1 });
    }
  }
  const size = dimensions(root);
  if (size.width * size.height > maxPixels) throw invalidSvg(ErrorCode.OUTPUT_INVALID);
  const content = safeElement(root, { segments: 0 });
  if (content.length === 0) throw invalidSvg();
  return {
    markup: `<svg xmlns="${SVG_NAMESPACE}" width="${size.width}" height="${size.height}" viewBox="${size.viewBox.join(' ')}">${content.slice(content.indexOf('>') + 1, content.lastIndexOf('</svg>'))}</svg>`,
    width: size.width,
    height: size.height
  };
}

async function readBoundedSvg(path: string): Promise<string> {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.allocUnsafe(MAX_SVG_INPUT_BYTES + 1);
    let offset = 0;
    while (offset < buffer.byteLength) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.byteLength - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > MAX_SVG_INPUT_BYTES) throw invalidSvg(ErrorCode.FILE_TOO_LARGE);
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset));
  } finally {
    await handle.close();
  }
}

export const svgToRasterAdapter: Adapter<SvgToRasterOptions> = {
  id: 'image.svg-to-raster',
  operation: 'image.svg_to_raster',
  resourceClass: 'light',
  optionsSchema: svgToRasterOptionsSchema,
  canHandle: (inputs) => inputs.length === 1 && inputs[0]?.mime === SVG_MIME && inputs[0].sizeBytes <= MAX_SVG_INPUT_BYTES,
  async run(context: AdapterContext<SvgToRasterOptions>): Promise<AdapterResult> {
    if (context.signal.aborted) throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
    const input = context.inputs[0];
    if (input === undefined || input.mime !== SVG_MIME) throw invalidSvg(ErrorCode.UNSUPPORTED_FORMAT);
    if (input.sizeBytes > MAX_SVG_INPUT_BYTES) throw invalidSvg(ErrorCode.FILE_TOO_LARGE);
    const source = await readBoundedSvg(input.path);
    const safeSvg = sanitizeSvg(source, context.limits.maxImagePixels);
    const format = context.options.format;
    const mime = format === 'png' ? 'image/png' : 'image/webp';
    const destination = join(context.workDir, `svg-raster.${format}`);
    try {
      await context.progress('processing', 'Merender SVG aman menjadi gambar raster.');
      const pipeline = sharp(Buffer.from(safeSvg.markup), {
        limitInputPixels: context.limits.maxImagePixels,
        failOn: 'error'
      }).resize(safeSvg.width, safeSvg.height, { fit: 'fill' });
      const bytes = format === 'png' ? await pipeline.png().toBuffer() : await pipeline.webp().toBuffer();
      if (context.signal.aborted) throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
      await writeFile(destination, bytes, { flag: 'wx' });
      return { outputs: [{ path: destination, mime, suggestedName: `svg-raster.${format}`, role: 'OUTPUT' }], warnings: [] };
    } catch (error) {
      await rm(destination, { force: true }).catch(() => undefined);
      if (error instanceof AppError) throw error;
      throw new AppError(ErrorCode.OUTPUT_INVALID, 'SVG tidak dapat dirasterisasi.');
    }
  }
};
