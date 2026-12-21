# CODE STRUCTURE

Monorepo **pnpm workspaces**. Arah dependensi: `apps/*` → `packages/core` → `packages/db`. Tidak boleh sebaliknya.

## 1. Struktur repo

```text
berkasly/
├── AGENTS.md  CLAUDE.md  README.md
├── .env.example
├── docker-compose.yml
├── Caddyfile
├── package.json                 # script root (lihat §3)
├── pnpm-workspace.yaml
├── tsconfig.base.json           # strict, noUncheckedIndexedAccess
├── eslint.config.mjs
├── .editorconfig  .gitignore  .gitattributes
│
├── apps/
│   ├── web/                     # Next.js: UI + route handlers (API)
│   │   ├── src/
│   │   │   ├── app/
│   │   │   │   ├── (public)/login/page.tsx
│   │   │   │   ├── (app)/
│   │   │   │   │   ├── layout.tsx            # shell + nav, guard sesi
│   │   │   │   │   ├── page.tsx              # beranda: pencarian tool, kategori
│   │   │   │   │   ├── tools/[slug]/page.tsx # ToolPage generik
│   │   │   │   │   ├── jobs/[id]/page.tsx    # result workspace (preview + download)
│   │   │   │   │   └── history/page.tsx
│   │   │   │   └── api/
│   │   │   │       ├── auth/{login,logout,me}/route.ts
│   │   │   │       ├── files/route.ts                 # POST upload
│   │   │   │       ├── files/[id]/route.ts            # PATCH pin, DELETE
│   │   │   │       ├── files/[id]/download/route.ts
│   │   │   │       ├── files/[id]/preview/route.ts
│   │   │   │       ├── jobs/route.ts                  # POST buat, GET daftar
│   │   │   │       ├── jobs/[id]/route.ts             # GET status
│   │   │   │       ├── jobs/[id]/cancel/route.ts
│   │   │   │       ├── jobs/[id]/retry/route.ts
│   │   │   │       ├── jobs/[id]/archive/route.ts     # ZIP semua output
│   │   │   │       ├── tools/route.ts                 # katalog
│   │   │   │       └── health/route.ts
│   │   │   ├── components/
│   │   │   │   ├── ui/                 # shadcn/ui
│   │   │   │   ├── upload/             # Dropzone, FileList, UploadProgress
│   │   │   │   ├── tool/               # ToolPage, OptionsForm (dari skema Zod)
│   │   │   │   ├── job/                # JobStatus, JobCard, WarningList
│   │   │   │   ├── preview/            # PdfViewer (PDF.js), ImageViewer, PageThumbs
│   │   │   │   └── compare/            # BeforeAfterSlider, SizeSummary
│   │   │   ├── lib/
│   │   │   │   ├── auth/               # sesi, csrf, rate-limit login
│   │   │   │   ├── api-client.ts
│   │   │   │   ├── http.ts             # helper respons error seragam
│   │   │   │   └── upload-stream.ts    # busboy streaming
│   │   │   ├── messages/id.ts          # teks UI Indonesia
│   │   │   └── middleware.ts
│   │   └── next.config.ts
│   │
│   └── worker/                  # proses Node terpisah
│       └── src/
│           ├── index.ts                  # bootstrap BullMQ worker(s)
│           ├── queues.ts                 # nama & konfigurasi antrean heavy/light
│           ├── processor.ts              # ambil job → registry → adapter → verifikasi
│           ├── lifecycle.ts              # transisi status, progress, error mapping
│           ├── semaphore.ts              # HEAVY_SLOTS
│           └── cleanup/
│               ├── scheduler.ts          # cron retensi
│               └── cleanup.ts            # hapus file kedaluwarsa & temp yatim
│
├── packages/
│   ├── core/                    # logika domain, tanpa dependensi UI
│   │   └── src/
│   │       ├── config.ts                 # env Zod-validated
│   │       ├── logger.ts                 # pino
│   │       ├── errors.ts                 # AppError, ErrorCode
│   │       ├── limits.ts                 # batas dari config
│   │       ├── catalog.ts                # daftar tool (slug, kategori, operasi, opsi)
│   │       ├── contracts/
│   │       │   ├── job.ts                # JobCreateInput, JobStatus, JobResult
│   │       │   ├── file.ts               # FileDto
│   │       │   └── operations/           # satu file per operasi (skema opsi Zod)
│   │       │       ├── doc-to-pdf.ts
│   │       │       ├── image-convert.ts  image-resize.ts  image-compress.ts
│   │       │       ├── pdf-compress.ts   pdf-merge.ts  pdf-split.ts ...
│   │       │       └── index.ts
│   │       ├── adapters/
│   │       │   ├── types.ts              # interface Adapter, AdapterContext
│   │       │   ├── registry.ts
│   │       │   ├── gotenberg/            # doc-to-pdf.ts, client.ts
│   │       │   ├── sharp/                # convert.ts, resize.ts, compress.ts, strip-metadata.ts
│   │       │   ├── heif/                 # heic-convert.ts (libheif CLI)
│   │       │   ├── ghostscript/          # pdf-compress.ts, presets.ts
│   │       │   ├── qpdf/                 # merge.ts, split.ts, rotate.ts, extract.ts, reorder.ts, check.ts
│   │       │   ├── poppler/              # pdf-to-images.ts, pdfinfo.ts
│   │       │   ├── archive/              # zip-create.ts, zip-extract.ts
│   │       │   └── target-size/          # image.ts, pdf.ts (loop kompres ke ukuran target)
│   │       ├── validation/
│   │       │   ├── magic.ts              # deteksi tipe dari signature
│   │       │   ├── allowlist.ts          # tipe yang diizinkan per operasi
│   │       │   └── inspect.ts            # ukuran, halaman, piksel, terenkripsi?
│   │       ├── verify/                   # verifikasi output: pdf.ts, image.ts, zip.ts
│   │       ├── storage/
│   │       │   ├── driver.ts             # interface StorageDriver
│   │       │   ├── local.ts              # implementasi lokal (path-safe)
│   │       │   └── keys.ts               # pembuatan storageKey
│   │       ├── exec/
│   │       │   └── safe-exec.ts          # execFile + timeout + batas output
│   │       ├── preview/                  # pembuat thumbnail/preview
│   │       └── jobs/
│   │           ├── service.ts            # create/cancel/retry job (dipakai API)
│   │           └── state-machine.ts
│   │
│   └── db/
│       ├── prisma/schema.prisma
│       ├── prisma/migrations/
│       └── src/{client.ts,index.ts}
│
├── infra/
│   ├── docker/
│   │   ├── web.Dockerfile
│   │   └── worker.Dockerfile         # + ghostscript, qpdf, poppler-utils, libheif-examples, fonts
│   ├── caddy/
│   └── scripts/
│       ├── backup-db.sh  restore-db.sh  disk-alert.sh  check-arm64.sh
│
├── tests/
│   ├── fixtures/                     # sample corpus (lihat TESTING.md)
│   ├── integration/                  # job end-to-end tanpa UI
│   └── e2e/                          # Playwright
│
├── tools/
│   ├── bench/                        # skrip benchmark waktu & RAM
│   └── corpus-check.ts
│
└── docs/
```

## 2. Kontrak modul

### 2.1 Adapter

```ts
// packages/core/src/adapters/types.ts
export type OperationId =
  | 'doc.to_pdf'
  | 'image.convert' | 'image.resize' | 'image.compress' | 'image.strip_metadata' | 'image.to_pdf'
  | 'pdf.compress' | 'pdf.merge' | 'pdf.split' | 'pdf.rotate' | 'pdf.extract_pages' | 'pdf.reorder' | 'pdf.to_images'
  | 'compress.target_size'
  | 'archive.zip_create' | 'archive.zip_extract';

export type ResourceClass = 'heavy' | 'light';

export interface AdapterInputFile {
  id: string;
  path: string;        // path absolut di workDir (sudah disalin/di-stream dari storage)
  mime: string;        // hasil deteksi magic bytes
  sizeBytes: number;
  originalName: string;
}

export interface AdapterContext<TOptions> {
  jobId: string;
  workDir: string;     // ${WORK_DIR}/<jobId>
  inputs: AdapterInputFile[];
  options: TOptions;   // sudah divalidasi Zod
  signal: AbortSignal; // pembatalan & timeout
  limits: Limits;
  logger: Logger;
  progress(stage: Stage, note?: string): Promise<void>;
}

export interface AdapterOutputFile {
  path: string;                 // di workDir
  mime: string;
  suggestedName: string;        // nama untuk pengguna, mis. "laporan.pdf"
  role: 'OUTPUT' | 'PREVIEW';
}

export interface AdapterResult {
  outputs: AdapterOutputFile[];
  warnings: JobWarning[];       // mis. TARGET_NOT_REACHED, NO_SIZE_REDUCTION
  metrics?: Record<string, number | string>;
}

export interface Adapter<TOptions = unknown> {
  readonly id: string;                         // mis. "gotenberg.doc_to_pdf"
  readonly operation: OperationId;
  readonly resourceClass: ResourceClass;
  readonly optionsSchema: z.ZodType<TOptions>;
  canHandle(inputs: Pick<AdapterInputFile, 'mime' | 'sizeBytes'>[]): boolean;
  run(ctx: AdapterContext<TOptions>): Promise<AdapterResult>;
}
```

### 2.2 Registry

```ts
// packages/core/src/adapters/registry.ts
registry.register(gotenbergDocToPdf);      // satu operasi bisa punya >1 adapter (prioritas + canHandle)
const adapter = registry.resolve(operation, inputs); // lempar AppError(UNSUPPORTED_TYPE) bila tak ada
```

### 2.3 StorageDriver

```ts
export interface StorageDriver {
  put(key: string, source: Readable, opts?: { maxBytes: number }): Promise<{ sizeBytes: number; sha256: string }>;
  getStream(key: string, range?: { start: number; end: number }): Promise<Readable>;
  copyToLocal(key: string, destPath: string): Promise<void>;   // untuk workDir
  putFromLocal(key: string, srcPath: string): Promise<{ sizeBytes: number; sha256: string }>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}
```

### 2.4 Alur proses job di worker

```text
processor(job)
  1. load Job + inputs dari DB → status RUNNING, stage "validating"
  2. buat workDir; salin input dari storage
  3. inspect + validasi (magic bytes, limit, terenkripsi?)
  4. resolve adapter → acquire HEAVY semaphore bila resourceClass = heavy
  5. adapter.run(ctx) dengan timeout & AbortSignal
  6. verify output (verify/*) → stage "verifying"
  7. simpan output ke storage + buat StoredFile; buat preview image/PDF ter-downscale → stage "previewing"; preview disimpan sebagai `StoredFile(PREVIEW)` dengan `sourceFileId` agar pairing tidak bergantung urutan array
  8. status COMPLETED (+ warnings)
  catch → petakan ke AppError → status FAILED (errorCode, pesan aman)
  finally → hapus workDir, lepas semaphore
```

### 2.5 Error codes

`UNSUPPORTED_TYPE`, `TYPE_MISMATCH`, `FILE_TOO_LARGE`, `TOO_MANY_FILES`, `TOO_MANY_PAGES`, `IMAGE_TOO_LARGE`, `CORRUPT_FILE`,
`PASSWORD_PROTECTED`, `ENGINE_UNAVAILABLE`, `ENGINE_FAILED`, `TIMEOUT`, `OUTPUT_INVALID`, `CANCELLED`, `NOT_FOUND`,
`UNAUTHORIZED`, `FORBIDDEN`, `RATE_LIMITED`, `VALIDATION_FAILED`, `INTERNAL`.
Peringatan (bukan error): `TARGET_NOT_REACHED`, `NO_SIZE_REDUCTION`, `FIDELITY_MAY_DIFFER`, `METADATA_NOT_REMOVED`, `FILE_FAILED`.

## 3. Script root `package.json`

```jsonc
{
  "scripts": {
    "dev": "concurrently -n web,worker \"pnpm --filter web dev\" \"pnpm --filter worker dev\"",
    "build": "pnpm -r build",
    "lint": "eslint .",
    "typecheck": "pnpm -r typecheck",
    "test": "vitest run",
    "test:e2e": "playwright test",
    "db:migrate": "pnpm --filter @berkasly/db prisma migrate dev",
    "db:deploy": "pnpm --filter @berkasly/db prisma migrate deploy",
    "db:studio": "pnpm --filter @berkasly/db prisma studio",
    "db:seed": "pnpm --filter @berkasly/db seed",
    "cleanup:run": "pnpm --filter worker cleanup:run",
    "corpus:check": "tsx tools/corpus-check.ts"
  }
}
```

## 4. Konvensi penamaan

| Hal | Konvensi | Contoh |
|---|---|---|
| ID operasi | `domain.verb_noun` | `pdf.extract_pages` |
| ID adapter | `engine.operation` | `ghostscript.pdf_compress` |
| Slug tool | kebab-case | `compress-pdf`, `word-to-pdf` |
| storageKey | `{role}/{yyyy}/{mm}/{uuid}` | `outputs/2026/12/3f2c…` |
| Env var | `UPPER_SNAKE` | `HEAVY_SLOTS` |
| Test | `*.test.ts` berdampingan; integrasi di `tests/integration` | `qpdf/merge.test.ts` |
