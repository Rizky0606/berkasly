# AGENTS.md — Berkasly

Panduan untuk AI coding agent (dan kontributor manusia) yang bekerja di repo ini.
Baca file ini penuh sebelum menulis kode. Detail ada di `docs/`; file ini sengaja singkat.

## 1. Apa ini

**Berkasly** (nama kerja) adalah aplikasi web **personal self-hosted** untuk mengonversi, mengompres, dan mengelola file
(Office→PDF, gambar, PDF tools, kompresi), dengan **preview hasil sebelum download**.

- Pengguna: **satu owner** (bukan SaaS, tanpa signup publik, tanpa billing).
- Target deploy: VPS Oracle Cloud **ARM64**, RAM 12 GB, storage 180 GB (jumlah OCPU harus dicek di instance asli).
- Bahasa UI: Indonesia (siapkan i18n-ready string, jangan hardcode di komponen kompleks).

## 2. Stack (baseline — jangan ubah tanpa ADR)

| Layer | Pilihan |
|---|---|
| Web + API | Next.js (App Router) + TypeScript, route handlers sebagai API |
| UI | Tailwind CSS + shadcn/ui, React Hook Form + Zod |
| Worker | Node.js (proses terpisah) + BullMQ |
| Queue/cache | Redis |
| DB | PostgreSQL + Prisma |
| Office→PDF | Gotenberg (LibreOffice) |
| Gambar | Sharp (libvips); HEIC lewat libheif CLI |
| PDF | QPDF, Ghostscript, Poppler (`pdftoppm`) |
| Preview | PDF.js + `<img>` |
| Storage | Local private volume (interface `StorageDriver`, siap diganti S3/R2) |
| Deploy | Docker Compose, Caddy, akses dibatasi (Tailscale / Cloudflare Access) |

**Ditunda (jangan dibangun kecuali milestone-nya aktif atau ada ADR):** Rust service, Python/Docling/OCR service,
ClamAV daemon, AI features, NestJS terpisah, microservices.

## 3. Peta dokumen

| Perlu tahu | Baca |
|---|---|
| Apa yang dibangun & kenapa | `docs/PRD.md` |
| Tugas yang dikerjakan sekarang | `docs/BACKLOG.md` |
| Aturan kode, keamanan, processing | `docs/RULES.md` |
| Struktur folder & kontrak modul | `docs/CODE_STRUCTURE.md` |
| Desain sistem, alur job, adapter | `docs/ARCHITECTURE.md`, `docs/PROCESSING_ENGINES.md` |
| Skema DB | `docs/DATABASE.md` |
| Endpoint | `docs/API.md` |
| Keamanan & retensi | `docs/SECURITY.md` |
| UI/UX | `docs/UI_UX.md` |
| Test | `docs/TESTING.md` |
| Deploy & operasi | `docs/DEPLOYMENT.md` |
| Keputusan arsitektur | `docs/DECISIONS.md` |
| Prompt sesi kerja (untuk pemilik proyek) | `docs/PROMPTS.md` |

## 4. Perintah

Perintah ini adalah **kontrak**; script dibuat pada tugas `M0-01`. Jika belum ada, buat sesuai nama ini.

```bash
pnpm install               # install dependency
pnpm dev                   # web + worker mode dev (butuh docker compose up -d postgres redis gotenberg)
pnpm build                 # build semua workspace
pnpm lint                  # eslint
pnpm typecheck             # tsc --noEmit semua workspace
pnpm test                  # unit + integration (vitest)
pnpm test:e2e              # Playwright (butuh stack berjalan)
pnpm db:migrate            # prisma migrate dev
pnpm db:deploy             # prisma migrate deploy (produksi)
pnpm db:studio             # prisma studio
pnpm corpus:check          # validasi sample file di tests/fixtures
docker compose up -d       # stack lengkap
```

Sebelum menyatakan tugas selesai, **wajib hijau**: `pnpm lint && pnpm typecheck && pnpm test`.

## 5. Aturan emas (ringkas — versi lengkap di `docs/RULES.md`)

1. **Satu tugas backlog per sesi/PR.** Kerjakan item di `docs/BACKLOG.md` sesuai urutan milestone. Jangan loncat milestone.
2. **Jangan pernah menjalankan perintah lewat shell string.** Pakai `execFile`/`spawn` dengan array argumen, timeout, dan batas output (lihat `packages/core/src/exec`).
3. **Semua input tidak tepercaya**: nama file, MIME dari client, ekstensi, isi file, query/body API. Validasi dengan Zod + cek magic bytes.
4. **File asli tidak pernah ditimpa.** Output selalu file baru dengan nama UUID; nama asli hanya metadata di DB.
5. **Output wajib diverifikasi** sebelum job `COMPLETED` (ada, ukuran > 0, bisa dibuka, halaman/dimensi terbaca).
6. **Setiap job punya direktori kerja sendiri** dan dibersihkan di blok `finally`.
7. **Pekerjaan berat hanya di worker**, tidak pernah di route handler Next.js.
8. **Pesan error ke pengguna tidak membocorkan path, stack trace, atau output engine mentah.** Log detail hanya di server.
9. **Storage dilayani lewat route terautentikasi dengan streaming**, tidak pernah sebagai folder static.
10. **Tidak ada dependency baru tanpa alasan**: cek lisensi, dukungan `linux/arm64`, ukuran, dan maintenance. Catat di PR.
11. **Jangan mengarang format/engine yang didukung.** Sumber kebenaran: `docs/PROCESSING_ENGINES.md`. Jika menambah, update dokumen itu.
12. **Jika spesifikasi ambigu**, pilih opsi paling sederhana yang aman, tulis asumsi di deskripsi PR, jangan diam-diam memperluas scope.

## 6. Cara menambah operasi/tool baru

1. Tambah entri di `docs/PROCESSING_ENGINES.md` (input, output, limit, timeout, engine).
2. Tambah skema opsi (Zod) di `packages/core/src/contracts/operations/<op>.ts`.
3. Buat adapter di `packages/core/src/adapters/<engine>/<op>.ts` yang mengimplementasikan `Adapter` (lihat `CODE_STRUCTURE.md` §Kontrak).
4. Daftarkan di `packages/core/src/adapters/registry.ts`.
5. Tambah entri katalog tool (`packages/core/src/catalog.ts`) agar muncul di UI dan `GET /api/tools`.
6. Tambah halaman/konfigurasi UI memakai komponen generik (`ToolPage`) — jangan menyalin halaman.
7. Tambah fixture ke `tests/fixtures/` dan test (unit adapter + integration job + verifikasi output).
8. Pastikan Definition of Done (§8) terpenuhi.

## 7. Konvensi

- **TypeScript strict**, tanpa `any` (gunakan `unknown` + Zod). ESM. Path alias `@berkasly/core`, `@berkasly/db`.
- **Nama**: file `kebab-case.ts`, komponen React `PascalCase.tsx`, konstanta `UPPER_SNAKE_CASE`, enum Prisma `UPPER_SNAKE`.
- **Error**: gunakan `AppError` dengan `code` dari `ErrorCode` (jangan `throw new Error('...')` mentah di domain code).
- **Log**: `pino`, structured, sertakan `jobId`/`fileId`; jangan log isi file atau token.
- **Commit**: Conventional Commits (`feat(m1): docx to pdf adapter`). Satu perubahan logis per commit.
- **Branch**: `feat/m1-01-docx-to-pdf`, `fix/...`, `chore/...`.
- **Komentar**: jelaskan *mengapa*, bukan *apa*. Dokumen proyek berbahasa Indonesia; kode, identifier, dan komentar kode berbahasa Inggris.

## 8. Definition of Done (per fitur)

- [ ] Input format dan limit terdokumentasi di `PROCESSING_ENGINES.md`.
- [ ] Validasi input berjalan (magic bytes, ukuran, halaman/piksel).
- [ ] Job melewati queue → worker → adapter, status/progress terlihat di UI.
- [ ] Berjalan di Docker yang sama dengan produksi (termasuk ARM64 bila mengubah image).
- [ ] Output diverifikasi; preview tersedia bila format mendukung.
- [ ] Download terautentikasi; temp file dibersihkan (cek kasus gagal dan dibatalkan).
- [ ] Pesan error aman dan berbahasa Indonesia yang jelas.
- [ ] Unit test adapter + integration test job + fixture ditambahkan.
- [ ] Acceptance criteria item backlog tercentang; dokumen terkait diperbarui.

## 9. Batasan yang tidak boleh dilanggar

- Jangan expose port PostgreSQL, Redis, Gotenberg ke host publik.
- Jangan menyimpan secret di repo; gunakan `.env` (gitignored) dan `.env.example`.
- Jangan menyajikan file upload sebagai HTML/SVG mentah (selalu `Content-Disposition` dan `X-Content-Type-Options: nosniff`; SVG dirender ke raster).
- Jangan menjalankan engine berat paralel melebihi batas concurrency (lihat `RULES.md` P-04).
- Jangan menghapus atau melemahkan test agar build hijau.
- Jangan commit file sample berukuran besar (>2 MB) tanpa Git LFS.

## 10. Saat mulai bekerja

1. Baca item backlog + dokumen yang direferensikan.
2. Tulis rencana singkat (file yang disentuh, asumsi) sebelum mengubah kode.
3. Implementasi kecil → test → jalankan lint/typecheck/test.
4. Ringkas hasil: apa yang berubah, cara menguji, risiko/asumsi, dokumen yang diperbarui.
