# DECISIONS (ADR Log)

Format: **Status** (Diusulkan / Diterima / Digantikan) · **Konteks** · **Keputusan** · **Konsekuensi**.
Tambahkan ADR baru di bagian bawah; jangan menghapus yang lama (tandai *Digantikan oleh ADR-xxxx*).

---

## ADR-0001 — Monorepo pnpm workspaces
**Status:** Diterima · 2026-12-19
**Konteks:** Web, worker, dan logika domain berbagi kontrak (Zod, tipe, adapter). Pengembang tunggal.
**Keputusan:** Satu repo dengan `apps/web`, `apps/worker`, `packages/core`, `packages/db`.
**Konsekuensi:** Tipe dan kontrak dibagi tanpa publish package; build/test dikelola dari satu root. Arah dependensi dijaga (C-09).

## ADR-0002 — Next.js saja untuk web + API (tanpa NestJS terpisah)
**Status:** Diterima · 2026-12-19
**Konteks:** Aplikasi single-owner dengan API kecil; NestJS menambah service dan boilerplate.
**Keputusan:** Route handler Next.js (runtime Node) sebagai API; logika domain di `packages/core` sehingga mudah dipindah ke service terpisah.
**Konsekuensi:** Lebih sedikit container. Jika API membesar atau butuh proses terpisah, ekstrak `packages/core` ke service tanpa mengubah kontrak.

## ADR-0003 — BullMQ + Redis untuk antrean
**Status:** Diterima · 2026-12-19
**Konteks:** Konversi berat tidak boleh berjalan di request web; butuh retry, concurrency, dan pembatalan.
**Keputusan:** BullMQ dengan dua antrean (`heavy`, `light`) dan semaphore in-process untuk engine berat.
**Alternatif:** `pg-boss` (tanpa Redis). Dipertimbangkan bila ingin menghapus Redis; Redis tetap dipakai untuk rate limit.
**Konsekuensi:** Satu service tambahan (ringan). Rekonsiliasi DB↔antrean diperlukan saat start (M0-10).

## ADR-0004 — Sharp untuk gambar; Rust ditunda
**Status:** Diterima · 2026-12-19
**Konteks:** libvips (di balik Sharp) sudah cepat dan memiliki dukungan codec luas. Rust menambah toolchain, build ARM64, dan service.
**Keputusan:** Gunakan Sharp. Adapter berbasis interface memungkinkan Rust ditambahkan nanti hanya bila benchmark (M5-01) menunjukkan keuntungan terukur.
**Konsekuensi:** Stack lebih sederhana. Jika ingin belajar Rust, lakukan sebagai proyek terpisah/eksperimen, bukan syarat MVP.

## ADR-0005 — PDF: Ghostscript + QPDF + Poppler (tanpa PDFium/Rust)
**Status:** Diterima · 2026-12-19
**Konteks:** Kebutuhan MVP: kompres, merge/split/rotate/extract/reorder, render ke gambar, thumbnail.
**Keputusan:** Ghostscript (kompres), QPDF (manipulasi & validasi), Poppler `pdftoppm`/`pdfinfo` (render & info). Preview di klien memakai PDF.js.
**Konsekuensi:** Semua tersedia sebagai paket Debian/Ubuntu ARM64. **Lisensi:** Ghostscript AGPL — aman untuk penggunaan pribadi; tinjau ulang bila layanan dibuka untuk pihak lain (G-05).

## ADR-0006 — Gotenberg untuk Office → PDF
**Status:** Diterima · 2026-12-19
**Konteks:** LibreOffice headless sulit dikelola langsung (profil, hang, konkurensi).
**Keputusan:** Gotenberg (image resmi multi-arch) sebagai service internal, 1 request bersamaan, restart periodik LibreOffice.
**Konsekuensi:** Kualitas fidelity bergantung font terpasang; dokumen font kustom (M1-09). Daftar format/flag diverifikasi pada versi yang dipakai.

## ADR-0007 — Penyimpanan lokal di balik `StorageDriver`
**Status:** Diterima · 2026-12-19
**Konteks:** Single VPS, retensi singkat, tanpa kebutuhan CDN.
**Keputusan:** Volume lokal privat; semua akses lewat interface `StorageDriver` dengan perlindungan path traversal.
**Konsekuensi:** Sederhana dan privat. Migrasi ke S3/R2 hanya implementasi driver baru.

## ADR-0008 — HEIC lewat libheif CLI
**Status:** Diterima (verifikasi ARM64 di M2-06) · 2026-12-19
**Konteks:** Biner prebuilt Sharp umumnya tidak membawa decoder HEVC (HEIC) karena isu paten/lisensi.
**Keputusan:** `heif-convert` (`libheif-examples`) mengonversi HEIC ke JPEG/PNG sementara, lalu Sharp melanjutkan.
**Konsekuensi:** Satu paket tambahan di image worker; wajib diuji di ARM64. Bila tidak tersedia, tool HEIC disembunyikan.

## ADR-0009 — Autentikasi single-owner dengan sesi cookie
**Status:** Diterima · 2026-12-19
**Konteks:** Satu pengguna; tidak perlu OAuth/multi-tenant.
**Keputusan:** Email + password (argon2id), sesi DB-backed (hash token), CSRF, rate limit; akses jaringan dibatasi Tailscale/Cloudflare Access; TOTP opsional di M4.
**Konsekuensi:** Sederhana dan kuat untuk threat model personal. Tabel `User` dipertahankan agar relasi bersih.

## ADR-0010 — Polling status job (SSE opsional)
**Status:** Diterima · 2026-12-19
**Konteks:** Job berdurasi detik–menit; UI sederhana lebih penting.
**Keputusan:** Polling 1,5 dtk dengan backoff; SSE dipertimbangkan di M4-06.
**Konsekuensi:** Implementasi paling sederhana dan tahan proxy; sedikit lebih banyak request.

## ADR-0011 — ClamAV tidak aktif secara default
**Status:** Diusulkan (diputuskan final di M4-08) · 2026-12-19
**Konteks:** Daemon ClamAV memakai ±1 GB RAM atau lebih; file hanya diunggah oleh owner dan diproses dalam sandbox.
**Keputusan sementara:** Tidak diaktifkan; pertahanan utama = validasi magic bytes, isolasi container, tanpa shell, retensi singkat. Opsi `clamscan` on-demand disiapkan.
**Konsekuensi:** Hemat RAM. Risiko diterima secara sadar untuk skenario personal; ditinjau ulang bila ada pengunggah lain.

## ADR-0012 — Multi-file dalam satu job, kegagalan parsial sebagai peringatan
**Status:** Diterima · 2026-12-19
**Konteks:** Batch konversi/kompresi 10 file; satu file rusak tidak boleh menggagalkan semuanya.
**Keputusan:** Operasi per-file memproses N input dalam satu job → N output; kegagalan per file dicatat sebagai peringatan `FILE_FAILED`; job `FAILED` hanya bila semua gagal (P-13).
**Konsekuensi:** UI menampilkan status per file; `/archive` mengemas output yang berhasil.

## ADR-0013 — Kompres ke ukuran target sebagai operasi tersendiri
**Status:** Diterima · 2026-12-19
**Konteks:** Portal pendaftaran/instansi sering membatasi ukuran upload (mis. 200 KB).
**Keputusan:** Operasi `compress.target_size` dengan loop terbatas (maks 8 iterasi), memilih hasil berkualitas tertinggi yang memenuhi target; peringatan `TARGET_NOT_REACHED` bila mustahil.
**Konsekuensi:** Fitur bernilai tinggi tanpa AI; perlu benchmark agar tidak menghabiskan CPU (kelas heavy untuk PDF).

---

## ADR-0014 — Baseline toolchain M0-01
**Status:** Diterima · 2026-12-19
**Konteks:** M0-01 membutuhkan monorepo yang dapat di-install, dilint, di-typecheck, dan diuji pada target Node.js ARM64 tanpa menambah dependency fitur.
**Keputusan:** Mengunci Node.js v26.15.1 (latest LTS pada halaman rilis resmi Node.js), pnpm v12.30.1, TypeScript v7.1.2, Next.js v16.5.3, React v19.3.1, Vitest v5.1.2, ESLint v10.17.0, `@eslint/js` v10.0.1, `concurrently` v10.1.0, serta paket tipe `@types/node` v26.6.12, `@types/react` v19.3.4, dan `@types/react-dom` v19.3.0. Versi aplikasi dipin di manifest dan lockfile; Node.js/pnpm juga dicatat di `.node-version`, `engines`, dan `packageManager`.
**Alasan dan dependency baru:**

| Dependency | Alasan | Lisensi | Dukungan `linux/arm64` | Ukuran unpacked | Aktivitas maintainer |
|---|---|---|---:|---:|---|
| Next.js, React, React DOM | Kerangka web App Router minimal sesuai baseline | MIT | Next.js menyediakan SWC `linux-arm64-gnu/musl`; React pure JS | Next.js ~199 MB; React ~0.18 MB; React DOM ~8.1 MB | Rilis registry: 18–19 Des 2026 |
| TypeScript | Compiler strict workspace | Apache-2.0 | Pure JS; berjalan pada Node ARM64 | ~4.3 MB | Rilis 17 Des 2026 |
| Vitest | Runner smoke test | MIT | Pure JS dan esbuild menyediakan binary `linux-arm64` | ~2.9 MB | Rilis 16 Des 2026 |
| ESLint, `@eslint/js` | Lint flat config untuk konfigurasi JavaScript | MIT | Pure JS; tidak memakai binary platform | ~3.0 MB + ~0.02 MB | Rilis registry: 11 Des dan 10 Jul 2026 |
| `concurrently` | Menjalankan web dan worker dari script `dev` kontrak | MIT | Pure JS; engine Node >=22 | ~0.43 MB | Rilis 2 Des 2026 |
| `@types/node`, `@types/react`, `@types/react-dom` | Deklarasi tipe untuk typecheck | MIT | Paket tipe murni, tidak platform-specific | ~2.6 MB + ~0.41 MB + ~0.03 MB | Rilis 10, 14, dan 4 Des 2026 |

`linux/arm64` diverifikasi dari metadata registry: Next.js memiliki optional SWC ARM64, dan esbuild yang dipakai Vitest memiliki optional package `@esbuild/linux-arm64`; dependency lain adalah JavaScript/types. Tidak ada engine atau fitur produk yang diimplementasikan pada M0-01. Workspace package tidak saling bergantung pada tahap ini; arah impor yang diwajibkan tetap `apps/*` → `packages/core` → `packages/db` saat kontrak tersebut mulai diimplementasikan.
**Konsekuensi:** TypeScript source tetap diverifikasi oleh `tsc --noEmit`; ESLint M0-01 hanya memuat konfigurasi JavaScript karena parser TypeScript resmi yang tersedia belum mendukung TypeScript v7. Node.js v26 adalah target runtime minimum; CI memakai runner Ubuntu dan Node versi yang sama. Ukuran yang dicatat adalah ukuran unpacked package registry, bukan ukuran final image.
## ADR-0015 — Config, logger, dan error domain M0-02
**Status:** Diterima · 2026-12-19
**Konteks:** Modul aplikasi membutuhkan satu kontrak validasi environment, error yang aman untuk pengguna, dan log terstruktur tanpa secret sebelum API/worker dibangun.
**Keputusan:** `packages/core` memakai Zod v4.6.7 untuk `loadConfig(environment)`, Pino v10.4.0 untuk logger terstruktur, serta `AppError`/`ErrorCode` bersama. Config menerima environment eksplisit agar mudah diuji, tetapi default-nya `process.env`; pemanggil bootstrap wajib memanggilnya sekali sebelum aplikasi berjalan. Pesan validasi hanya menyebut nama field, bukan nilainya. Logger me-redact password, cookie, authorization, token, session secret, API key, dan nested header sensitif.
**Dependency baru:** Zod (MIT, ~6.1 MB unpacked, pure JavaScript, berjalan di `linux/arm64`, registry terakhir diperbarui 12 Des 2026) memvalidasi env dan menginfer tipe config. Pino (MIT, ~0.7 MB unpacked, pure JavaScript, berjalan di `linux/arm64`, registry terakhir diperbarui 2 Okt 2026) menghasilkan JSON log dan memakai dependency stream yang tidak membutuhkan binary platform. Keduanya dipin di manifest dan lockfile; tidak ada engine atau dependency besar baru.
**Konsekuensi:** Kontrak environment kini menolak hash argon2id yang bukan format PHC v=19, URL database/Redis/Gotenberg yang salah skema, angka non-positif, dan secret sesi kurang dari 32 karakter. Placeholder hash pada `.env.example` hanya sintaktis dan bukan password yang dapat dipakai. Pemanggil bootstrap yang belum ada akan mengadopsi `loadConfig()` pada item aplikasi/worker terkait.
**Bukti:** Unit test `packages/core/src/config.test.ts`, `errors.test.ts`, dan `logger.test.ts`; metadata versi/lisensi/ukuran dari npm registry.

**Bukti:** Node.js Releases resmi (`https://nodejs.org/en/about/previous-releases`) menandai v26.15.1 sebagai LTS; versi paket diambil dari npm registry pada sesi implementasi.

## ADR-0016 — Skema PostgreSQL M0-03 dengan Prisma 7
**Status:** Diterima · 2026-12-19
**Konteks:** M0 membutuhkan skema relational terketik, migrasi yang di-commit, dan seed owner yang idempotent pada PostgreSQL; runtime target Linux ARM64.
**Keputusan:** Gunakan Prisma ORM 7.10.1 stable (Apache-2.0) dengan generator `prisma-client` ke source generated yang di-ignore, driver adapter `@prisma/adapter-pg` + `pg`, Prisma config TypeScript, dan migrasi SQL awal hasil schema diff. Model mengikuti `docs/DATABASE.md`, termasuk UUID/timestamptz, relasi cascade/restrict/set-null, dan indeks D-03. Seed CLI memvalidasi env melalui `loadConfig()` lalu memakai helper `upsert` berdasar email; rerun memperbarui hash password dari env sesuai kontrak deployment.
**Dependency baru:** `prisma` (~42.0 MB unpacked, Apache-2.0), `@prisma/client` (~74.5 MB, Apache-2.0), `@prisma/adapter-pg` (~0.07 MB, Apache-2.0), `pg` (~0.10 MB, MIT), `dotenv` (~0.05 MB, BSD-2-Clause), dan `tsx` (~0.43 MB, MIT). Prisma 7 memakai driver adapter JS; Postgres adapter dan pg tidak memakai binary native; Prisma CLI/engine mendukung Linux ARM64 sesuai matriks system requirements resmi. Versi paket dicek di npm registry; metadata Prisma 7.10.1 dan `@prisma/client` 7.10.1 bertanggal 10 dan 18 Des 2026, adapter 10 Des, pg 8.23.1 30 Sep, dotenv 18.0.10 9 Nov, dan tsx 4.21.0 12 Des 2026. pnpm `allowBuilds` hanya menyetujui script `prisma`, `@prisma/engines`, dan `esbuild` yang dibutuhkan Prisma/generator.
**Konsekuensi:** Prisma 7 mewajibkan URL koneksi di `prisma.config.ts` dan driver adapter saat runtime. Generated client perlu dibuat sebelum TypeScript DB workspace; script `build`/`typecheck` mengerjakannya. Integration test hanya memakai `TEST_DATABASE_URL` khusus dan skip bila tidak diatur.
**Bukti:** Dokumentasi resmi Prisma v7 PostgreSQL quickstart/config/system requirements (`https://www.prisma.io/docs/v7/prisma-orm/quickstart/postgresql`, `https://www.prisma.io/docs/orm/v7/reference/prisma-config-reference`, `https://www.prisma.io/docs/orm/v7/reference/system-requirements`) menyebut dukungan Linux ARM64 dan ketergantungan runtime OpenSSL, zlib, libgcc, libc. Prisma npm registry; `migrate deploy` dan integration test aktif lolos terhadap Prisma Dev Postgres ephemeral. `migrate dev` memakai `SHADOW_DATABASE_URL` bila environment menyediakan database shadow terpisah; migrasi SQL committed tidak membuat schema karena database PostgreSQL standar sudah menyediakan `public`.

## Template ADR

```markdown
## ADR-00NN — Judul singkat
**Status:** Diusulkan | Diterima | Digantikan oleh ADR-00MM · YYYY-MM-DD
**Konteks:** Masalah dan batasan (resource, ARM64, lisensi, keamanan).
**Alternatif:** Opsi lain dan alasan ditolak.
**Keputusan:** Apa yang dipilih.
**Konsekuensi:** Dampak positif/negatif, tindak lanjut, cara membalikkan.
**Bukti:** Benchmark / tautan hasil uji (bila ada).
```
