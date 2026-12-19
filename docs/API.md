# API

Base path `/api`. JSON kecuali upload (multipart) dan download (stream).
Auth: cookie sesi `HttpOnly`. Semua endpoint kecuali `health` dan `auth/login` memerlukan sesi.
Mutasi (POST/PATCH/DELETE) memerlukan header `X-CSRF-Token` (dari `GET /api/auth/me`) atau `Origin` yang cocok.

## Format error (A-01)

```json
{ "error": { "code": "FILE_TOO_LARGE", "message": "Ukuran file melebihi batas 100 MB.", "details": { "maxMb": 100 } } }
```

| HTTP | Kapan |
|---|---|
| 400 | `VALIDATION_FAILED`, `TYPE_MISMATCH`, `UNSUPPORTED_TYPE` |
| 401 | `UNAUTHORIZED` |
| 403 | `FORBIDDEN` (CSRF gagal) |
| 404 | `NOT_FOUND` |
| 409 | status tidak mengizinkan aksi (mis. cancel job yang sudah selesai) |
| 413 | `FILE_TOO_LARGE`, `TOO_MANY_FILES` |
| 429 | `RATE_LIMITED` (header `Retry-After`) |
| 507 | `INSUFFICIENT_STORAGE` |
| 500 | `INTERNAL` (tanpa detail) |

## Auth

### `POST /api/auth/login`
Body: `{ "email": string, "password": string }` → `200 { "user": { "id", "email" }, "csrfToken": string }` + `Set-Cookie`.
Rate limit: 5 gagal / 15 menit per IP dan per akun; respons gagal seragam (`401 UNAUTHORIZED`) tanpa membedakan email/password.

### `POST /api/auth/logout` → `204`
### `GET /api/auth/me` → `200 { "user": {...}, "csrfToken": string }`

## Katalog

### `GET /api/tools`
```json
{ "tools": [
  { "slug": "compress-pdf", "category": "compress", "title": "Kompres PDF", "operation": "pdf.compress",
    "accepts": ["application/pdf"], "maxFiles": 1, "options": { "...JSON Schema dari Zod..." } }
] }
```
UI membangun halaman tool dan form opsi dari data ini (U-01).

## File

### `POST /api/files` (multipart/form-data, field `files`)
→ `201 { "files": [FileDto] }`. Batas ukuran/jumlah ditegakkan saat streaming.

```ts
type FileDto = {
  id: string; role: 'ORIGINAL'|'OUTPUT'|'PREVIEW'; name: string; mime: string;
  sizeBytes: number; pageCount?: number; width?: number; height?: number;
  pinned: boolean; expiresAt: string | null; createdAt: string;
}
```

### `GET /api/files/:id` → `FileDto`
### `PATCH /api/files/:id` body `{ "pinned": boolean }` → `FileDto` (pin: `expiresAt = null`; unpin: `expiresAt = now + TTL`)
### `DELETE /api/files/:id` → `204`
### `GET /api/files/:id/download`
Stream dengan `Content-Disposition: attachment; filename*=UTF-8''...`, `X-Content-Type-Options: nosniff`.
### `GET /api/files/:id/preview`
Stream inline untuk PDF/gambar; header `Content-Security-Policy: default-src 'none'; sandbox`; mendukung `Range`.
Tidak melayani SVG atau HTML.

## Job

### `POST /api/jobs`
```json
{ "operation": "pdf.compress", "inputFileIds": ["<uuid>"], "options": { "preset": "recommended" } }
```
→ `201 JobDto` (status `QUEUED`). Validasi: operasi dikenal, file milik owner dan belum kedaluwarsa, tipe cocok (registry), opsi lolos Zod, batas jumlah file.

```ts
type JobDto = {
  id: string; operation: string; status: 'QUEUED'|'RUNNING'|'COMPLETED'|'FAILED'|'CANCELLED';
  stage: string | null; options: unknown;
  inputs: FileDto[]; outputs: FileDto[]; previews: FileDto[];
  warnings: { code: string; message: string; details?: unknown }[];
  metrics?: { inputBytes?: number; outputBytes?: number; reductionPercent?: number; durationMs?: number; attempts?: number };
  error?: { code: string; message: string };
  queuedAt: string; startedAt?: string; finishedAt?: string;
}
```

### `GET /api/jobs/:id` → `JobDto`
### `GET /api/jobs?status=&limit=20&cursor=` → `{ "jobs": [JobDto], "nextCursor": string | null }`
### `POST /api/jobs/:id/cancel` → `200 JobDto` (hanya `QUEUED|RUNNING`)
### `POST /api/jobs/:id/retry` → `201 JobDto` baru (hanya `FAILED|CANCELLED`, input masih ada)
### `GET /api/jobs/:id/archive` → stream ZIP berisi semua output (nama unik)

## Sistem

### `GET /api/health` (tanpa auth) → `200 { "status": "ok" }`
Pemeriksaan ringan (proses hidup). Pemeriksaan dalam (DB, Redis, Gotenberg, disk) di `GET /api/health/deep` — **hanya dari jaringan internal/terautentikasi**.

## Contoh opsi per operasi (ringkas)

| Operasi | Opsi |
|---|---|
| `doc.to_pdf` | `{}` (opsional: `pageSize`, `orientation` untuk TXT) |
| `image.convert` | `{ format: 'jpeg'|'png'|'webp', quality?: 1-100 }` |
| `image.resize` | `{ mode: 'dimensions'|'percent', width?, height?, percent?, keepAspect: boolean, fit?: 'inside'|'cover' }` |
| `image.compress` | `{ format?: 'same'|'jpeg'|'webp'|'png', quality: 1-100, stripMetadata: boolean }` |
| `pdf.compress` | `{ preset: 'extreme'|'recommended'|'high'|'custom', dpi?: 50-300 }` |
| `compress.target_size` | `{ targetBytes: number, minQuality?: 20-80 }` |
| `pdf.split` | `{ mode: 'ranges'|'every_n'|'each_page', ranges?: '1-3,7', n?: number }` |
| `pdf.extract_pages` | `{ ranges: '1-3,7' }` |
| `pdf.rotate` | `{ angle: 90|180|270, ranges?: 'all'|'1-3' }` |
| `pdf.reorder` | `{ order: number[] }` |
| `pdf.to_images` | `{ format: 'png'|'jpeg', dpi: 72-300, ranges?: string }` |
| `archive.zip_create` | `{ level?: 0-9 }` |

Skema final adalah Zod di `packages/core/src/contracts/operations/*`; dokumen ini mengikuti kode setelah M1.
