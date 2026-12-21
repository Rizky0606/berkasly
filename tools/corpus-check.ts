import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

interface FixtureEntry {
  name: string;
  type: string;
  purpose: string;
  expectation: string;
}

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FIXTURE_DIR = join(ROOT, 'tests', 'fixtures');
const MANIFEST_PATH = join(FIXTURE_DIR, 'manifest.json');
const MAX_FIXTURE_BYTES = 2 * 1024 * 1024;

function parseManifest(value: unknown): FixtureEntry[] {
  if (!Array.isArray(value)) throw new Error('Manifest fixture harus berupa array.');
  return value.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null) throw new Error(`Entri fixture ke-${index + 1} tidak valid.`);
    const item = entry as Record<string, unknown>;
    const fields = ['name', 'type', 'purpose', 'expectation'] as const;
    for (const field of fields) {
      if (typeof item[field] !== 'string' || item[field].length === 0) {
        throw new Error(`Entri fixture ke-${index + 1} memiliki ${field} yang tidak valid.`);
      }
    }
    return {
      name: item.name as string,
      type: item.type as string,
      purpose: item.purpose as string,
      expectation: item.expectation as string
    };
  });
}

const manifest = parseManifest(JSON.parse(await readFile(MANIFEST_PATH, 'utf8')) as unknown);
const names = new Set<string>();
for (const fixture of manifest) {
  if (basename(fixture.name) !== fixture.name || fixture.name.includes('..')) {
    throw new Error(`Nama fixture tidak aman: ${fixture.name}`);
  }
  if (names.has(fixture.name)) throw new Error(`Fixture duplikat: ${fixture.name}`);
  names.add(fixture.name);
  const file = await stat(join(FIXTURE_DIR, fixture.name));
  if (!file.isFile()) throw new Error(`Fixture bukan file biasa: ${fixture.name}`);
  if (file.size === 0) throw new Error(`Fixture kosong: ${fixture.name}`);
  if (file.size >= MAX_FIXTURE_BYTES) throw new Error(`Fixture melebihi 2 MB: ${fixture.name}`);
}

console.log(`Corpus OK: ${manifest.length} fixture, semua di bawah 2 MB.`);
