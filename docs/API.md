# API

Base path `/api`. JSON kecuali upload (multipart) dan download (stream).
Auth: cookie sesi `HttpOnly`. Semua endpoint kecuali `health` dan `auth/login` memerlukan sesi.
Mutasi (POST/PATCH/DELETE) memerlukan header `X-CSRF-Token` (dari `GET /api/auth/me`) atau `Origin` yang cocok.

## Format error (A-01)

```json
{ "error": { "code": "FILE_TOO_LARGE", "message": "Ukuran file melebihi batas yang diizinkan.", "suggestedAction": "Kecilkan file atau bagi menjadi beberapa file sebelum memulai pekerjaan baru.", "retrySafety": "safe", "retrySafetyMessage": "Aman untuk data: pekerjaan tidak mengubah file sumber. Batas ukuran tidak akan berubah; kecilkan file terlebih dahulu." } }
```

| HTTP | Kapan |
|---|---|
| 400 | `VALIDATION_FAILED`, `TYPE_MISMATCH`, `UNSUPPORTED_FORMAT`, `UNSUPPORTED_OPERATION`, `CORRUPT_FILE`, `PASSWORD_PROTECTED`, `INVALID_PASSWORD` |
| 401 | `UNAUTHORIZED` |
| 403 | `FORBIDDEN` (CSRF gagal) |
| 404 | `NOT_FOUND` |
| 409 | status tidak mengizinkan aksi (mis. cancel job yang sudah selesai), `SECRET_UNAVAILABLE` |
| 410 | `STORAGE_MISSING` (file input tersimpan untuk job tidak ada) |
| 413 | `FILE_TOO_LARGE`, `RESOURCE_LIMIT`, `TOO_MANY_FILES` |
| 422 | `ENGINE_FAILED`, `OUTPUT_INVALID` |
| 503 | `ENGINE_UNAVAILABLE` (engine sementara tidak tersedia) |
| 504 | `ENGINE_TIMEOUT` |
| 429 | `RATE_LIMITED` (header `Retry-After`) |
| 507 | `INSUFFICIENT_STORAGE` |
| 500 | `INTERNAL` (tanpa detail) |

Error API menyertakan `suggestedAction`, `retrySafety` (`safe`, `not_safe`, atau `conditional`), dan `retrySafetyMessage` untuk kode kegagalan, selain `code` dan `message`. `retrySafety` menilai keamanan data dari mengulang operasi dengan input yang sama: pekerjaan memproses salinan dan tidak mengubah file sumber. Nilai `safe` tidak berarti pengulangan akan memperbaiki kegagalan deterministik; ikuti `suggestedAction` untuk memperbaiki input atau opsi terlebih dahulu. Ini bukan kebijakan percobaan ulang infrastruktur otomatis dan bukan penentu izin endpoint ulang manual.

## Auth

### `POST /api/auth/login`
Body: `{ "email": string, "password": string, "totpCode"?: string }` → `200 { "user": { "id", "email" }, "csrfToken": string }` + `Set-Cookie`.
Rate limit: 5 gagal / 15 menit per IP dan per akun. Kredensial gagal mengembalikan respons seragam (`401 UNAUTHORIZED`) tanpa membedakan email/password; bucket yang melewati batas mengembalikan `429 RATE_LIMITED` dengan `Retry-After`. Bila TOTP aktif dan `totpCode` tidak ada/salah, login gagal `401` dengan pesan kode 2FA; kode cadangan valid sekali pakai lalu dibakar bersamaan dengan pembuatan sesi dalam transaksi.

### `POST /api/auth/logout` → `204`
### `GET /api/auth/me` → `200 { "user": {...}, "csrfToken": string }`

### `GET /api/auth/sessions` → `200 { "sessions": [{ "id", "userAgent", "ip", "createdAt", "expiresAt", "current" }] }`
Hanya sesi yang belum kedaluwarsa, diurutkan dari yang terbaru. `current` menandai ID sesi permintaan.

### `DELETE /api/auth/sessions` → `204`
Mengeluarkan semua sesi **selain** sesi saat ini. Tercatat `AuditEvent` (`sessions_revoked`).

### `PUT /api/auth/password`
Body: `{ "currentPassword": string, "newPassword": string (min 12) }` → `204`. Memverifikasi password lama, menyimpan hash argon2id baru, mengeluarkan semua sesi lain, dan mencatat `AuditEvent` (`password_changed`).

### `POST /api/auth/totp`
Body `{ "action": "enroll" }` → `200 { "secret", "otpauthUrl" }` (menghasilkan QR di UI; langkah sebelum aktif).
Body `{ "action": "enable", "code": "123456" }` → `200 { "recoveryCodes": string[8] }` (kode tampil sekali; format `XXXXXXXX-XXXXXXXX` heksadesimal, 64 bit entropy; hash HMAC-SHA-256 memakai `SESSION_SECRET`).
Body `{ "action": "disable", "code": "123456" }` → `204` (menerima kode TOTP atau kode cadangan). Enrollment ditolak bila TOTP sudah aktif; matikan dengan faktor saat ini sebelum mendaftar ulang. Semua aksi mencatat `AuditEvent`.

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
{ "operation": "noop.copy", "inputFileIds": ["<uuid>"], "options": {} }
```
→ `201 JobDto` (status `QUEUED`). M0-10 menyediakan `noop.copy` hanya saat `NODE_ENV` bukan `production`. Validasi mencakup body, UUID file, kepemilikan, role `ORIGINAL`, status belum dihapus/kedaluwarsa, dan opsi Zod.

Operasi `html.to_pdf` menerima tepat satu file HTML yang sudah diunggah (`text/html`), tanpa URL dan tanpa opsi (`options: {}`). Worker mengirimnya ke Gotenberg Chromium; JavaScript dan request HTTP(S) diblokir oleh konfigurasi renderer. HTML tidak disajikan inline; PDF hasil mengikuti verifikasi dan preview worker yang sama dengan operasi PDF lainnya.

Operasi `image.svg_to_raster` menerima tepat satu SVG maksimal 2 MiB (`image/svg+xml`) dan opsi `{ format: 'png'|'webp' }` (default `png`). XML harus terbentuk baik; DOCTYPE/entity kustom ditolak. Worker membangun ulang hanya elemen geometri primitif dan atribut aman sebelum rasterisasi; script, event handler, CSS, URL/referensi, gambar, `foreignObject`, filter/gradient/pattern, dan animasi diabaikan. Setiap sisi hasil maksimal 10.000 px dan total piksel mengikuti `MAX_IMAGE_MEGAPIXELS`. File SVG mentah ditolak oleh route download maupun preview; unduhan dan preview hanya tersedia untuk hasil raster setelah verifikasi worker.

```ts
type JobDto = {
  id: string; operation: string; status: 'QUEUED'|'RUNNING'|'COMPLETED'|'FAILED'|'CANCELLED';
  stage: string | null; options: unknown;
  inputs: FileDto[]; outputs: FileDto[]; previews: FileDto[];
  warnings: ({ code: string; message: string; details?: unknown }
    | { code: 'FILE_FAILED'; message: string; details?: unknown; suggestedAction?: string; retrySafety?: 'safe'|'not_safe'|'conditional'; retrySafetyMessage?: string })[];
  metrics?: { inputBytes?: number; outputBytes?: number; reductionPercent?: number; durationMs?: number; attempts?: number; finalBytes?: number; strategy?: string };
  error?: {
    code: string; message: string; suggestedAction: string;
    retrySafety: 'safe'|'not_safe'|'conditional'; retrySafetyMessage: string;
  };
  queuedAt: string; startedAt?: string; finishedAt?: string;
}
```

### `GET /api/jobs/:id` → `JobDto`
### `GET /api/jobs?status=&limit=20&cursor=` → `{ "jobs": [JobDto], "nextCursor": string | null }`
### `POST /api/jobs/:id/cancel` → `200 JobDto` (hanya `QUEUED|RUNNING`)
### `POST /api/jobs/:id/retry` → `201 JobDto` baru (hanya `FAILED|CANCELLED`, input masih ada)

Kelayakan retry manual tetap ditentukan oleh status job dan aturan operasi (misalnya job `pdf.protect`/`pdf.unlock` harus dibuat ulang dengan password). Field `retrySafety` hanya nasihat keamanan data untuk pengulangan input yang sama; ia tidak mengubah aturan endpoint. Warning `FILE_FAILED` untuk kegagalan per file menyertakan `suggestedAction`, `retrySafety`, dan `retrySafetyMessage` opsional; pesan dilokalkan berdasarkan kode error ternormalisasi, sedangkan konteks nama file yang disanitasi disimpan dalam `details.fileName`. Error historis saat dibaca melalui JobDto/SSE dinormalisasi memakai kode dan pesan aman yang dilokalkan; teks `errorMessage` tersimpan tidak dipercaya atau ditampilkan, dan kode historis yang tidak dikenal menjadi `INTERNAL` tanpa backfill database.
### `GET /api/jobs/:id/archive` → stream ZIP berisi semua output (nama unik)
### `GET /api/jobs/:id/events` (SSE) → `text/event-stream`
Progress Langsung (M4-06). Event `job` berisi `JobDto` penuh setiap kali berubah, `end` saat status terminal (`COMPLETED|FAILED|CANCELLED`) atau job tidak ada (`{ "status": "GONE" }`), plus heartbeat `: ping` tiap 15 detik. Stream menutup sendiri saat job selesai atau klien memutus (`request.signal`). Klien UI memakai `EventSource` dan beralih ke polling biasa bila koneksi gagal.
### `GET /api/settings` → `200 { "email", "retentionUploadHours": number|null, "retentionOutputHours": number|null, "totpEnabled": boolean }`
### `PATCH /api/settings`
Body: `{ "retentionUploadHours": number|null, "retentionOutputHours": number|null }` (1–168 jam, `null` = nilai bawaan server) → `200` settings. Tercatat `AuditEvent` (`settings_retention_changed`).

Untuk `compress.target_size` pada PDF, warning `TARGET_NOT_REACHED` berarti seluruh kandidat yang diizinkan belum memenuhi `targetBytes`; hasil kandidat terkecil tetap dikembalikan. `warnings[].details` memuat `targetBytes` dan `finalBytes`. Metrics `attempts`, `finalBytes`, dan `strategy` merangkum jumlah percobaan, ukuran hasil akhir, dan kandidat yang dipilih. `strategy` menggunakan `printer`, `ebook`, `screen`, atau `custom-<dpi>`.

`pdf.merge` menerima 2–10 PDF. Urutan `inputFileIds` pada request adalah urutan halaman hasil; UI menyediakan pengurutan ulang sebelum job dibuat. Operasi ini tidak memiliki opsi (`options: {}`). Setiap PDF diperiksa sebelum penggabungan; file rusak atau terlindungi kata sandi dilaporkan dengan nama file yang telah disanitasi. Total halaman dibatasi `MAX_PDF_PAGES`, dan jumlah halaman output harus sama dengan jumlah halaman seluruh input.

## Sistem

### `GET /api/health` (tanpa auth) → `200 { "status": "ok" }`
Pemeriksaan ringan proses hidup tanpa dependency downstream.

### `GET /api/health/deep` (memerlukan sesi) → `200|503 DeepHealthReport`
Memeriksa PostgreSQL, Redis/BullMQ, dan ruang disk pada `DATA_DIR`. Respons `503` bila salah satu pemeriksaan gagal; detail hanya berupa status, latency, error class aman, dan angka ruang disk. Gotenberg diperiksa oleh healthcheck worker, bukan endpoint deep web. Upload baru mengembalikan `507 INSUFFICIENT_STORAGE` bila ruang bebas di bawah `MIN_FREE_DISK_MB`.

### `GET /api/ops/dashboard` (memerlukan sesi) → `200 OperationalDashboard`
Dashboard operasional mengambil jumlah antrean aktual BullMQ, hitungan job `RUNNING` dan job `FAILED` dalam 24 jam milik sesi saat ini, ruang disk volume data, liveness proses worker, serta durasi rata-rata/p95 job sukses 30 hari terakhir. Kedua hitungan waktu menggunakan rentang inklusif sejak batas bawah dan eksklusif sebelum waktu permintaan (`[since, now)`). Agregasi durasi dibatasi maksimal 500 job terbaru dan memakai `metrics.durationMs` atau selisih `finishedAt - startedAt`; tanpa sampel valid, nilainya `null`. Setiap proses worker menerbitkan heartbeat Redis tiap 20 detik dengan ID acak per proses. ID punya TTL 24 jam, entri yang lebih tua dari TTL dibersihkan, heartbeat dianggap baru sampai 90 detik, dan shutdown normal menghapus hanya ID milik proses tersebut. Liveness hanya membuktikan proses masih menerbitkan heartbeat; ini bukan pemeriksaan kesiapan atau kemampuan mengonsumsi antrean. Status `unavailable` berarti tidak ada timestamp yang valid.

## Contoh opsi per operasi (ringkas)

| Operasi | Opsi |
|---|---|
| `doc.to_pdf` | `{}` (opsional: `pageSize`, `orientation` untuk TXT) |
| `image.convert` | `{ format: 'jpeg'|'png'|'webp', quality?: 1-100 }` |
| `image.svg_to_raster` | `{ format?: 'png'|'webp' }`; tepat satu SVG, sanitasi/rebuild ketat, batas 10.000 px tiap sisi dan batas total piksel konfigurasi |
| `image.resize` | `{ mode: 'dimensions'|'percent', width?, height?, percent?, keepAspect: boolean, fit?: 'inside'|'cover' }` |
| `image.compress` | `{ format?: 'same'|'jpeg'|'webp'|'png', quality: 1-100, stripMetadata: boolean }` |
| `pdf.compress` | `{ preset: 'extreme'|'recommended'|'high'|'custom', dpi?: 50-300 }` |
| `compress.target_size` | Gambar: `{ targetBytes: number, minQuality?: 1-85, maxAttempts?: 1-8 }`; PDF: `{ targetBytes: number, maxAttempts?: 1-8 }` (urutan `/printer` → `/ebook` → `/screen` → `custom-120` → `custom-96` → `custom-72` → `custom-60`, berhenti saat target tercapai) |
| `pdf.merge` | `{}`; input 2–10 PDF, digabung sesuai urutan `inputFileIds` |
| `pdf.split` | `{ mode: 'ranges'|'every_n'|'each_page', ranges?: '1-3,7', n?: number }`; `ranges` wajib untuk `ranges`, `n` bilangan positif untuk `every_n`, opsi ekstra ditolak, dan hasil selalu ZIP berisi PDF berurutan |
| `pdf.extract_pages` | `{ ranges: '1-3,7' }`; rentang berupa nomor halaman positif, tanpa overlap/duplikasi, dan tanpa halaman di luar dokumen |
| `pdf.rotate` | `{ angle: 90|180|270, ranges?: 'all'|'1-3' }`; `ranges` default `all` |
| `pdf.reorder` | `{ pages: [{ page: number, rotation?: 0|90|180|270 }] }`; halaman dapat dihapus, diurutkan, dan diputar; minimal satu halaman |
| `pdf.to_images` | `{ format: 'png'|'jpeg', dpi: 72-300, ranges?: string }`; hasil ZIP dan preview gambar per halaman |
| `archive.zip_create` | `{ level?: 0-9 }` |

Skema final adalah Zod di `packages/core/src/contracts/operations/*`; dokumen ini mengikuti kode setelah M1.
