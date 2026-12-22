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

## ADR-0011 — ClamAV tidak aktif secara default (final M4-08)
**Status:** Diterima · 2026-12-19, difinalkan dengan ukuran RAM 2026-12-21 (M4-08)
**Konteks:** File hanya diunggah owner lewat Tailscale/Cloudflare Access, lalu diproses di container `read_only`, `cap_drop: ALL`, `no-new-privileges`. Pertanyaan M4-08: daemon `clamd`, `clamscan` on-demand, atau tidak sama sekali — dengan ukuran RAM terukur.
**Ukuran (ClamAV 1.5.4, Ubuntu 24.04, 2 vCPU, diukur pihak ketiga 2026-11; ARM64 sama beratnya karena dominasi data signature, bukan arsitektur):**
- `clamd` idle **±990 MB** (hampir seluruhnya signature di RAM), puncak **±1.146 MB** saat memindai, reload signature **±1.959 MB** secara default atau **±1.015 MB** dengan `ConcurrentDatabaseReload no` (scan lambat sampai 17 s saat reload).
- `clamscan` on-demand memuat seluruh database per eksekusi: **±600 MB–1 GB RSS per pemindaian**, kecepatan ±5–6 MB/s per thread — menambah detik hingga menit per upload dan mengusir page cache worker.
**Anggaran host:** RAM 11 GiB (terverifikasi di DEPLOYMENT.md), batas compose berjalan ±7,3 GiB (web 512m + worker 3g + gotenberg 2,5g + postgres 768m + redis 256m + caddy 128m) sesuai aturan ≤75% RAM. Menambah `clamd` = +0,99–1,15 GiB konstan → melewati anggaran; harus memangkas `gotenberg`/`worker` yang justru membutuhkan headroom saat render. `clamscan` on-demand menambah lonjakan ±1 GB di host yang sama dengan peak worker.
**Keputusan:** **Tidak diaktifkan pada v1.0.** Pertahanan tetap: allowlist magic bytes + ekstensi nyata, container terisolasi tanpa jaringan keluar untuk worker, retensi singkat, akses hanya owner. Risiko (file berbahaya milik owner sendiri diproses lalu hasilnya diunduh balik) diterima sadar untuk skenario single-owner.
**Pemicu peninjauan (aktifkan bila salah satu terjadi):** ada pengunggah selain owner, instance terbuka ke internet publik, atau fitur berbagi file ke pihak lain. Saat itu: jalankan `clamd` sebagai service Compose dengan `ConcurrentDatabaseReload no` dan `mem_limit: 1500m`, scan via `INSTREAM` sebelum job masuk antrean; file terinfeksi → respons `FORBIDDEN_CONTENT` (kode error baru), file dihapus langsung, `AuditEvent` `malware_detected` berisi nama ancaman (bukan path). Threshold RAM untuk mengaktifkan: ≥2 GiB `available` setelah stack berjalan penuh (`free -h`), di luar anggaran 75%.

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

## ADR-0047 — Akses aplikasi hanya melalui Tailscale
**Status:** Diterima · 2026-12-21
**Konteks:** Berkasly adalah aplikasi single-owner pada satu VPS. Membuka Caddy ke IP publik menambah permukaan serangan dan Cloudflare Access membutuhkan domain/policy eksternal yang belum tersedia.
**Alternatif:** Cloudflare Access ditolak untuk milestone ini karena memerlukan konfigurasi provider dan policy di luar repo. IP allowlist Caddy ditolak karena IP owner dapat berubah. Firewall saja ditolak sebagai satu-satunya kontrol karena Docker dapat melewati jalur UFW untuk port yang dipublish.
**Keputusan:** Gunakan Tailscale sebagai jalur akses aplikasi. `CADDY_BIND_IP` wajib diisi dengan IPv4 `tailscale0` dan Compose mengikat port Caddy hanya ke alamat tersebut. Oracle Security List tidak membuka 80/443 publik; UFW hanya mengizinkan aplikasi melalui `tailscale0` dan SSH dari CIDR admin yang eksplisit.
**Konsekuensi:** Aplikasi tidak dapat diakses tanpa konektivitas Tailscale. Operator harus memperbarui `CADDY_BIND_IP` jika alamat Tailscale VPS berubah dan memverifikasi listener setelah deploy. SSH publik tetap dapat dipakai hanya dari CIDR admin yang diberikan ke skrip firewall.
**Bukti:** `docker-compose.yml`, `Caddyfile`, `infra/scripts/configure-firewall.sh`, dan prosedur verifikasi di `docs/DEPLOYMENT.md`.

## ADR-0049 — Aktivasi Tailscale-only pada VPS produksi
**Status:** Diterima · 2026-12-21
**Konteks:** Repository sudah menyiapkan binding Caddy ke `CADDY_BIND_IP`, tetapi VPS masih menjalankan Nginx pada `0.0.0.0:80/443` dan Compose lama mem-publish Caddy pada `0.0.0.0:8080/8443`. Akses SSH melalui Tailscale harus dibuktikan sebelum firewall diubah.
**Alternatif:** Mempertahankan Nginx/port publik ditolak karena tidak memenuhi kebijakan M4. Mengunci UFW sebelum SSH Tailscale terverifikasi ditolak karena dapat memutus akses recovery.
**Keputusan:** Gunakan VPS `100.103.3.116` dan laptop owner `100.94.142.106` melalui Tailscale. Deploy checkout `/home/ubuntu/berkasly-m4-01`, set `APP_DOMAIN=servernic.tailaa8fc7.ts.net`, bind Caddy ke `100.103.3.116:80/443`, disable Nginx, dan jalankan UFW default-deny dengan SSH hanya dari `100.94.142.106/32` serta HTTP/HTTPS hanya pada `tailscale0`.
**Konsekuensi:** Aplikasi hanya tersedia saat perangkat owner terhubung ke tailnet. Sertifikat `tls internal` Caddy memerlukan root CA Caddy yang dipercaya di perangkat owner; verifikasi HTTP dilakukan dengan `curl -k` sampai CA dipasang. Perubahan alamat Tailscale memerlukan pembaruan `.env` dan UFW.
**Bukti:** SSH Tailscale melaporkan source `100.94.142.106`; `infra/scripts/check-network.sh` lulus; Compose build dan recreate lulus; `ss` hanya menunjukkan `100.103.3.116:80/443` untuk Caddy; semua service healthy; `/api/health` mengembalikan `{"status":"ok"}`; public HTTP/HTTPS timeout; `nginx` disabled. Ingress rules Security List VCN diverifikasi di OCI Console (2026-12-21): rule TCP 80 dan 443 dari `0.0.0.0/0` dihapus; sisa ingress hanya TCP 22, ICMP 3/3 & 3/4, dan dua port service non-Berkasly (TCP 20128, 9119) milik service lain di VPS yang sama; `/api/health` lewat Tailscale tetap OK setelah perubahan.

## ADR-0040 — PDF gambar dengan pdf-lib
**Status:** Diterima · 2026-12-20
**Konteks:** M2-07 membutuhkan satu PDF dari satu atau beberapa JPEG, PNG, atau WEBP, dengan orientasi EXIF, ukuran halaman, margin, verifikasi, dan dukungan worker `linux/arm64` tanpa engine tambahan.
**Alternatif:** PDFKit juga berlisensi MIT, sekitar 4,83 MB unpacked, dan lebih aktif dipelihara, tetapi membawa dependency lebih banyak serta alur embedding yang tidak sesederhana kontrak ini. Sharp→PDF melalui LibreOffice/Gotenberg ditolak karena memerlukan engine heavy dan berpotensi mengubah kualitas/layout; normalisasi WEBP memang tetap diperlukan karena pdf-lib tidak meng-embed WEBP secara langsung.
**Keputusan:** Gunakan `pdf-lib@1.17.1` (MIT, sekitar 19,46 MB unpacked) untuk membuat halaman dan embed JPEG/PNG secara langsung. Sharp menormalkan WEBP menjadi JPEG dan menerapkan `.rotate()` sebelum embedding. Dependency pure JavaScript sehingga kompatibel dengan ARM64 melalui runtime Node; tidak menambah binary native atau service. Output diperiksa adapter (non-empty dan jumlah halaman) lalu worker menjalankan `qpdf --check`, `qpdf --show-npages`, dan membuat preview Poppler.
**Konsekuensi:** pdf-lib memakai lebih banyak ruang package dan seluruh output/normalisasi dapat berada di memori selama satu job; batas `MAX_BATCH_FILES`, `MAX_PDF_PAGES`, megapixel, dan timeout worker tetap wajib. JPEG/PNG tidak di-re-encode setelah normalisasi yang diperlukan, sehingga kualitas terjaga; PDFKit tetap dapat dipertimbangkan bila benchmark memori nyata menunjukkan kebutuhan. Lisensi MIT berlaku untuk dependency dan tidak mengubah lisensi aplikasi.
**Bukti:** `packages/core/src/adapters/pdf/image-to-pdf.test.ts`, `apps/worker/src/processor.test.ts`, dan metadata dependency di `pnpm-lock.yaml`. ARM64/native `heif-convert` tidak diverifikasi pada workstation ini; deployment wajib menjalankan checklist ARM64 dan smoke job HEIC sebelum mengaktifkan capability.

## ADR-0041 — Packaging workspace untuk image worker
**Status:** Diterima · 2026-12-20
**Konteks:** Worker image menjalankan output TypeScript monorepo melalui `pnpm deploy`, tetapi package workspace sebelumnya mengekspor `src/index.ts`; Node produksi menolak type stripping di bawah `node_modules` dan worker restart loop.
**Keputusan:** `packages/core` dan `packages/db` dibangun ke `dist` serta mengekspor `dist/index.js` untuk import runtime. Dockerfile worker membangun kedua package sebelum build worker. Entry point worker memakai jalur monorepo hasil `rootDir` (`dist/apps/worker/src/index.js`).
**Konsekuensi:** Build image wajib menjalankan build ketiga workspace; source tetap diekspor melalui kondisi `types` untuk TypeScript.
**Bukti:** Build image ARM64 berhasil; worker sehat setelah image direkreasi dengan `heif-convert` dan dependency runtime yang diperlukan.

## ADR-0042 — Validasi HEIC dan batch image di VPS ARM64
**Status:** Diterima · 2026-12-20
**Konteks:** M2-06 dan M2-08 membutuhkan bukti runtime ARM64, orientasi foto iPhone nyata, cleanup temporary `heif-convert`, serta batas memori worker yang terukur dari Docker cgroup. Mock unit test dan benchmark workstation tidak cukup untuk acceptance.
**Alternatif:** Mengaktifkan HEIC hanya dari fixture/mock ditolak karena tidak membuktikan decoder ARM64 atau orientasi nyata. Mengandalkan RSS aplikasi ditolak karena tidak mewakili limit container; metrik cgroup dipakai.
**Keputusan:** `libheif-examples` menyediakan `heif-convert` pada worker ARM64. Untuk HEIF, `heif-convert` menghasilkan JPEG dengan dimensi pixel upright dan EXIF orientation yang dipertahankan; pipeline tidak memanggil `.rotate()` kedua pada input HEIF, sementara format lain tetap menerapkan `.rotate()`. Batch image diproses sequential dengan limit worker 3 GiB dan `SHARP_CONCURRENCY=2`/cache 100 MB.
**Konsekuensi:** Smoke portrait nyata menghasilkan JPG dan WEBP 3024×4032 melalui login → upload → queue → worker → download. File asli tetap tidak berubah. Temporary `*-heif.jpg` tidak tersisa setelah job selesai. Batch 10 file 12 MP menyelesaikan 10/10 output dalam 36 detik; cgroup `memory.max` 3,221,225,472 byte, `memory.peak` 948,649,984 byte, `OOMKilled=false`, sehingga pengukuran berada di bawah limit container. Bukti deployment bersifat snapshot VPS dan perlu diulang bila image, host, atau konfigurasi resource berubah.
**Bukti:** Worker image `linux/arm64`; `uname -m=aarch64`; Node `v26.15.1`/`arm64`; `heif-convert 1.15.1`; smoke final 2026-12-20 menghasilkan JPEG `image/jpeg` 871,930 byte dan WEBP `image/webp` 679,226 byte, keduanya Sharp-valid dengan dimensi 3024×4032 dan HTTP download 200. SHA-256 input `d916c9b24aa6877a69690fe07382e122e99931f0c8f690cc07798a313fb17c83` sama sebelum/sesudah. Temporary helper, raw override, fixture, database rows, dan storage artifacts dihapus setelah verifikasi.

## ADR-0043 — Kompres PDF Ghostscript dan ukuran target gambar
**Status:** Diterima · 2026-12-20
**Konteks:** M3-01 dan M3-02 membutuhkan kompresi PDF dan gambar di worker tanpa mengubah file asli, dengan batas proses dan verifikasi output yang sudah ditetapkan.
**Keputusan:** `pdf.compress` memakai adapter Ghostscript resource class `heavy`, memanggil `gs` melalui `safeExec` dengan argumen terpisah, serta memakai qpdf/pdfinfo untuk validasi input dan jumlah halaman. Candidate yang tidak lebih kecil diganti salinan baru dari input dengan warning `NO_SIZE_REDUCTION`. `compress.target_size` memakai Sharp resource class `light`, mempertahankan MIME input, membatasi maksimal delapan candidate, memilih kualitas tertinggi yang memenuhi target, dan mengembalikan candidate terkecil dengan warning `TARGET_NOT_REACHED` jika target mustahil. PNG tetap PNG dengan palette quantization dan penurunan dimensi; UI memberi saran WEBP/JPG untuk foto.
**Konsekuensi:** Kompresi PDF membutuhkan Ghostscript dan qpdf pada worker image produksi. Pencarian ukuran target dapat mengubah dimensi gambar saat pencarian kualitas minimum belum cukup. Metrics menyimpan attempts, finalBytes, strategy, inputBytes, outputBytes, dan durationMs.
**Bukti:** Unit adapter dan processor tests M3, lint, typecheck, dan test workspace.

## ADR-0044 — PDF target-size dan merge
**Status:** Diterima · 2026-12-20
**Konteks:** M3-03 membutuhkan kompresi PDF menuju batas byte tanpa menimpa input, sedangkan M3-04 membutuhkan penggabungan 2–10 PDF dalam urutan pilihan pengguna. Keduanya harus berjalan melalui worker, memakai engine yang dipanggil tanpa shell, dan menghasilkan PDF yang dapat diverifikasi.
**Alternatif:** Untuk target-size, pencarian kualitas/dimensi seperti gambar ditolak karena Ghostscript PDF dikendalikan oleh preset/resolusi dan PDF teks vektor dapat berhenti di atas target; urutan kandidat Ghostscript yang terbatas lebih dapat diprediksi. Untuk merge, implementasi parser PDF atau library JavaScript ditolak karena menambah kompleksitas dan penggunaan memori; QPDF sudah menjadi engine manipulasi PDF yang dipakai proyek.
**Keputusan:** `compress.target_size` untuk PDF memakai urutan `/printer`, `/ebook`, `/screen`, lalu `custom-120`, `custom-96`, `custom-72`, `custom-60`, dibatasi `maxAttempts` (default dan maksimum 8), dan berhenti pada kandidat pertama yang memenuhi `targetBytes`. Jika tidak ada yang memenuhi, kandidat terkecil dikembalikan bersama `TARGET_NOT_REACHED`. Metrics menyimpan `attempts`, `finalBytes`, dan `strategy`; setiap kandidat dan hasil akhir diverifikasi dengan qpdf serta jumlah halaman harus tetap.

`pdf.merge` menerima 2–10 PDF; `inputFileIds`/`job.inputs.position` menjadi urutan argumen QPDF dan urutan halaman hasil. Setiap input diperiksa dengan `qpdf --check` dan `qpdf --show-npages` sebelum merge. Error korup atau password menyebut basename asli yang telah disanitasi tanpa path server atau output engine. Total halaman diperiksa terhadap `MAX_PDF_PAGES` sebelum QPDF dijalankan; output harus non-empty, lolos `qpdf --check`, dan jumlah halamannya sama dengan total input.
**Konsekuensi:** PDF target-size tetap resource class `heavy` dan dapat menjalankan hingga tujuh kandidat Ghostscript berurutan (dibatasi `maxAttempts`); merge tetap `light` tetapi melakukan validasi semua input sebelum satu proses QPDF. File asli tidak pernah ditimpa, kandidat sementara dibersihkan pada jalur sukses maupun gagal, dan pesan pengguna tidak membocorkan path atau detail engine. `TARGET_NOT_REACHED` adalah hasil valid yang perlu ditampilkan sebagai peringatan, bukan kegagalan job.
**Bukti:** Kontrak Zod, adapter Ghostscript/QPDF, unit test adapter, processor aggregate branch, katalog tool, form preset target (100 KB, 200 KB, 500 KB, 1 MB, 2 MB, kustom), serta kontrol reorder drag/tombol naik-turun. Verifikasi runtime engine Docker/ARM64 deployment tetap merupakan pemeriksaan operasional terpisah.

## ADR-0045 — PDF split, extract, dan rotate melalui QPDF
**Status:** Diterima · 2026-12-20
**Konteks:** M3-05/M3-06 membutuhkan manipulasi halaman yang aman, output ZIP yang dapat diunduh, preview, dan verifikasi hasil tanpa menimpa input.
**Alternatif:** Parser PDF baru atau shell command string ditolak karena menambah risiko dan kompleksitas. Validasi yang diserahkan sepenuhnya ke QPDF ditolak karena pesan/error kurang aman dan rentang invalid baru diketahui setelah proses berjalan.
**Keputusan:** Adapter memanggil QPDF melalui command-array `safeExec` tanpa shell. Aplikasi memvalidasi mode, rentang, angka positif, batas halaman, sudut 90/180/270, dan opsi sebelum QPDF. Split mengemas hasil berurutan dalam ZIP dengan nama `<stem>-NNN.pdf`; extract menghasilkan satu PDF; rotate diverifikasi jumlah halaman dan metadata rotasi dengan `pdfinfo`. Output dan thumbnail selalu file privat baru.
**Konsekuensi:** Banyak output memerlukan verifikasi ZIP dan konsumsi storage tambahan, tetapi tidak memuat seluruh arsip ke memori. Pesan pengguna aman (`VALIDATION_FAILED` untuk input invalid), path dan output engine tidak bocor. WorkDir dibersihkan pada sukses/gagal/batal dan input tidak pernah ditimpa. Runtime QPDF/Poppler belum diverifikasi pada Windows; pembuktian Docker/ARM64 tetap diperlukan.

## ADR-0046 — Concurrency konservatif sampai benchmark VPS M3-11
**Status:** Diterima · 2026-12-20
**Konteks:** Worker dibatasi 3 GiB dan 2 CPU; operasi heavy (Ghostscript dan Gotenberg) dapat memakai lonjakan memori yang besar bila berjalan paralel. M3-11 mensyaratkan pengukuran corpus di VPS ARM64, peak RAM per operasi, serta stress `pdf.compress` + `doc.to_pdf` bersamaan. Benchmark corpus dan stress concurrency dijalankan pada VPS ARM64 2026-12-20 menggunakan PDF asli 100 MB dan DOCX 50 halaman.
**Alternatif:** Menaikkan `HEAVY_SLOTS` atau `LIGHT_CONCURRENCY` berdasarkan perkiraan ditolak karena berisiko OOM dan tidak dapat menggantikan pengukuran cgroup. Menonaktifkan concurrency light seluruhnya ditolak karena operasi QPDF/Poppler/Sharp lebih kecil dan worker queue memang memisahkan kelas resource.
**Keputusan:** Pertahankan `HEAVY_SLOTS=1`, `LIGHT_CONCURRENCY=2`, `SHARP_CONCURRENCY=2`, dan `SHARP_CACHE_MEMORY_MB=100`. Corpus orchestration dan stress `pdf.compress` + `doc.to_pdf` sudah dijalankan pada VPS dengan `WORKER_CONTAINER_ID`; tidak ada alasan berbasis benchmark untuk menaikkan concurrency. Angka baseline workstation tidak boleh dipromosikan menjadi bukti deployment.
**Konsekuensi:** Heavy jobs serial di setiap worker process; light jobs dapat memanfaatkan dua slot dengan batas Sharp tetap rendah. Throughput mungkin lebih rendah daripada konfigurasi agresif, tetapi margin memori lebih aman dan perubahan dapat dibalik setelah benchmark cgroup menunjukkan headroom. Laporan dated JSON/Markdown disimpan di `docs/bench/` oleh orchestrator/stress tool, tanpa menulis hasil ketika service atau fixture wajib tidak tersedia.
**Bukti:** Corpus check berhasil untuk 9 fixture. Orchestrator VPS menghasilkan 2 OCPU, arsitektur `arm64`, worker sampler peak `297481011` bytes, image benchmark 25 entri (20 terukur), dan tiga benchmark DOCX dengan peak `333237453`–`336173466` bytes. Stress 2026-12-20 menggunakan PDF `/home/ubuntu/100mb.pdf` (104970204 bytes) dan DOCX 50 halaman; kedua job `COMPLETED` dalam 49379 ms. Docker stats worker peak `163472998` bytes dari 95 sampel; cgroup `memory.peak=409206784` dan `memory.max=3221225472`. Worker, Gotenberg, dan web tetap `OOMKilled=false` dengan `RestartCount=0`; event hanya healthcheck normal. Evidence tersimpan di `docs/bench/2026-12-20-orchestration.json`, `docs/bench/2026-12-20-orchestration.md`, `docs/bench/2026-12-20-image-vps.md`, `docs/bench/2026-12-20-docx-vps.md`, dan `docs/bench/2026-12-20-stress.json`/`.md`.

## ADR-0048 — Override Effect transitive untuk audit keamanan
**Status:** Diterima · 2026-12-21
**Konteks:** `pnpm audit --audit-level high` menemukan ReDoS GHSA-7589-6fvf-x4pw pada `effect@3.20.0`, yang ditarik oleh `@prisma/config@7.10.1`. Prisma 7.10.1 adalah versi stabil yang dipilih ADR-0016 dan tidak memiliki patch release 7.10.2–7.15.0 di registry saat verifikasi.
**Alternatif:** Upgrade ke Prisma 8 release candidate ditolak karena perubahan major/RC tidak diperlukan untuk M4. Membiarkan temuan high tetap terbuka ditolak karena CI audit harus menjadi gerbang keamanan.
**Keputusan:** Override pnpm root memaksa `effect@3.22.1`, versi patched, tanpa mengganti Prisma. Dependency graph, lint, typecheck, build, test, security test, dan audit threshold diverifikasi setelah perubahan.
**Konsekuensi:** Prisma tetap memakai dependency API yang kompatibel pada jalur konfigurasi yang diuji. Audit masih melaporkan satu temuan low pada `esbuild` untuk dev server Windows; CI hanya memblokir high/critical sesuai kebijakan M4.
**Bukti:** `pnpm why effect`, `pnpm list effect`, `pnpm audit --audit-level high`, `pnpm install --frozen-lockfile`, dan `pnpm-lock.yaml`.

## ADR-0049 — Backup/restore DB lewat script host + systemd timer
**Status:** Diterima · 2026-12-21
**Konteks:** M4-03 mensyaratkan backup PostgreSQL harian retensi 7 hari dan restore yang diuji penuh. Tidak ada tool backup tambahan yang diinginkan; Docker Compose adalah satu-satunya runtime di VPS dan host tidak punya Node/psql.
**Alternatif:** `pg_dump` dari host ditolak karena host tidak punya klien postgres dan port DB tidak boleh diekspos. Tool pihak ketiga (restic menyasar DB langsung, ds.) ditolak karena dependency baru untuk kebutuhan yang dipenuhi `pg_dump -Fc`. `prisma migrate deploy` dari image web ditolak karena image web standalone tidak memuat pnpm/Prisma CLI.
**Keputusan:** `backup-db.sh` menjalankan `pg_dump -Fc` di dalam container `postgres` via `docker compose exec` (auth unix socket trust image resmi; password tidak pernah keluar), pipa `gzip`, retensi 7 hari via `find -mtime +7`. `restore-db.sh` berhenti bila `web`/`worker` masih jalan, konfirmasi interaktif, `pg_restore --clean --if-exists` dari stdin, lalu baseline `_prisma_migrations` dengan `prisma migrate resolve --applied` untuk tiap migrasi (pg_dump tidak menyertakan tabel itu) dan `migrate deploy`. Prisma CLI + schema diikutkan ke image worker (build-time `npm install --no-save prisma dotenv` di `packages/db`) karena runtime container tidak punya egress jaringan. Jadwal memakai systemd timer (`infra/systemd/berkasly-backup.timer`, 03:00 UTC, `Persistent=true`). Salinan terenkripsi di luar VPS tetap opsional (default off); dokumentasi `rclone` satu paragraf tanpa secret di repo.
**Konsekuensi:** Restore menuntut downtime web/worker sejenak (diterima: operasi jarang dan owner tunggal). Image worker bertambah ~40 MB untuk Prisma CLI. `_prisma_migrations` yang hilang dari dump dibaseline ulang otomatis, sehingga restore ke DB kosong maupun ke DB bersejarah sama-sama idempoten.
**Bukti:** VPS 2026-12-21 — backup menghasilkan `berkasly-20261221T092306Z.dump.gz` (5.257 byte), `pg_restore --list` memuat 6 tabel + data, restore penuh + baseline + `migrate deploy` lulus, stack kembali 6/6 healthy, `/api/health` `{"status":"ok"}`, data (1 User, 4 StoredFile) utuh.

## ADR-0050 — Observabilitas: metrik log terstruktur + alert webhook generik
**Status:** Diterima · 2026-12-21
**Konteks:** M4-04 mensyaratkan log metrik (queue depth, durasi job, jumlah gagal, peak RAM, disk) dan alert disk + job gagal beruntun ke kanal pilihan, tanpa menambah service monitoring baru.
**Alternatif:** Prometheus/Grafana/Alertmanager ditolak karena menambah 2–3 service pada host 12 GB dan owner tunggal tidak membutuhkan dashboard kontinu. Kanal spesifik (bot Telegram langsung) ditolak karena mengikat provider dan menyimpan token.
**Keputusan:** Scheduler metrik di worker (`apps/worker/src/metrics/`, pola scheduler cleanup) mencatat `Metrics snapshot` tiap `METRICS_INTERVAL_MINUTES` (default 5): depth per antrean via `Queue.getJobCounts()` (metode `counts()` baru di `JobQueues`), gagal 24 jam + streak dari DB, disk via `statfs`, RSS proses + cgroup `memory.peak` (fallback v1, absen = null). `Job completed` dicatat di processor dengan `durationMs` (sukses sebelumnya tidak di-log sama sekali). Alert = evaluasi lokal (disk ≥ `DISK_ALERT_PCT`, streak ≥ `ALERT_CONSECUTIVE_FAILURES`) → POST JSON `{content,text}` ke `ALERT_WEBHOOK_URL` (kosong = mati). Telegram delivery memakai relay terbatas tanpa dependency aplikasi tambahan (ADR-0056); host disk alert melewati loopback relay dan mempertahankan debounce 1 jam. Relay dan worker mengautentikasi dengan bearer token; Telegram bot token tidak dipasang pada web/worker.
**Konsekuensi:** Metrik hanya hidup di log (tidak ada retensi deret waktu); agregasi manual via `jq` (panduan di DEPLOYMENT §8.1). Worker menghitung alert sendiri sehingga alert tidak jalan saat worker mati — diterima karena worker mati terlihat dari `docker compose ps` dan healthcheck.
**Bukti:** Unit test `metrics.test.ts` mencakup snapshot, streak, threshold, webhook body, dan siklus scheduler. Runtime VPS 2026-12-22 mencatat snapshot antrean heavy/light, failed 24h/streak, disk (`80%`, `35.500 MB` free), RSS, dan cgroup peak. Durasi `Job completed` belum diverifikasi pada job production pasca-rollout; delivery alert Telegram diuji dan dikonfirmasi owner (ADR-0056).


## ADR-0051 — E2E Playwright di CI dengan overlay Compose profile `test`
**Status:** Diterima · 2026-12-21
**Konteks:** M4-05 mensyaratkan E2E Playwright untuk alur utama (login → upload → DOCX→PDF → preview → download → pin → hapus; gambar kompres + slider; PDF merge) yang berjalan di CI terhadap stack Compose profile `test`. Stack produksi memakai Caddy dengan bind IP Tailscale dan database produksi; runner CI tidak punya keduanya.
**Alternatif:** Menjalankan E2E terhadap stack produksi penuh termasuk Caddy ditolak karena Caddy memerlukan `CADDY_BIND_IP` Tailscale dan TLS internal yang tidak ada di runner. Mock/localhost dev server (`pnpm dev`) ditolak karena tidak menguji image produksi. Menambah service Playwright ke Compose produksi ditolak karena mencampur peran host.
**Keputusan:** Overlay `docker-compose.e2e.yml` (profile `test`) menurunkan stack yang sama dengan produksi — image web/worker/gotenberg yang sama, database terpisah `berkasly_test`, port web/postgres di-publish ke `127.0.0.1` runner, tanpa Caddy. CI menambah job `e2e` (bergantung job `quality`): build + up stack, `prisma migrate deploy` via image worker, seed owner via `e2e/seed.mjs` (argon2id profil sama dengan `hashOwnerPassword`), lalu `playwright test` (workers=1, chromium). Tes merge PDF memakai PDF minimal deterministik yang dibangun di test (tanpa fixture biner baru); browser di-install `--with-deps` per run; laporan Playwright diunggah sebagai artefak saat gagal; stack dibongkar `down -v` di akhir.
**Konsekuensi:** Job E2E menambah durasi CI (build image + LibreOffice di runner amd64). Owner tunggal + `workers: 1` menghindari interferensi data antar-alur. Database E2E bukan produksi; `docker-compose.e2e.yml` tidak pernah direferensikan di DEPLOYMENT §3 produksi.
**Bukti:** Stack Compose test terisolasi `berkasly-m4-e2e` menjalankan lima spec Chromium (DOCX→PDF lifecycle, image compression/slider, PDF merge, axe/keyboard accessibility, TOTP enrollment/login/recovery) hingga `5 passed (32.5s)` pada 2026-12-22. CI run #15 pada SHA `9901712` meluluskan `quality`, tetapi `e2e` gagal menunggu web health sebelum Playwright berjalan; CI pada commit target rilis masih harus hijau.

## ADR-0052 — Progres SSE via poll-di-dalam-route, tanpa pub/sub
**Status:** Diterima · 2026-12-21
**Konteks:** M4-06 meminta progres job real-time. Repo tidak punya Redis pub/sub; worker hanya menulis ke Postgres.
**Alternatif:** Menambah Redis pub/sub di worker + subscriber di web ditolak: perubahan di dua proses + infrastruktur baru untuk satu owner. WebSocket/Socket.IO ditolak: dependency + sticky session, padahal arah data satu arah.
**Keputusan:** `GET /api/jobs/:id/events` (route Next.js Node runtime) membuka `ReadableStream` SSE, mem-poll baris job milik sesi tiap 1,5 s per koneksi, dan mengirim event `job` hanya saat serialisasi `JobDto` berubah. Status terminal mengirim `end` lalu menutup stream; `request.signal` menutup saat klien memutus; heartbeat `: ping` tiap 15 s menjaga proxy tetap hidup. Klien (`JobWorkspace`) memakai `EventSource` dan kembali ke polling bila koneksi gagal.
**Konsekuensi:** Beban DB bertambah 1 query ringan per koneksi per 1,5 s — wajar untuk 1 pengguna dengan sedikit tab. Skala multi-user akan butuh pub/sub; catat saat itu terjadi.

## ADR-0053 — TOTP RFC 6238 native + QR via `qrcode`
**Status:** Diterima · 2026-12-21
**Konteks:** M4-07 meminta TOTP 2FA opsional dengan QR dan kode cadangan. Aturan repo: dependency baru butuh alasan (lisensi, arm64, ukuran).
**Alternatif:** `otplib`/`speakeasy` ditolak: dependency runtime penuh untuk ~60 baris kode yang bisa diaudit. QR encoder ditulis sendiri ditolak: spesifikasi QR besar dan rawan salah.
**Keputusan:** TOTP (SHA-1, 6 digit, langkah 30 s, toleransi ±1 langkah) dan base32 diimplementasi native di `packages/core/src/settings.ts` dengan `node:crypto`; vektor RFC 6238 diuji. Delapan kode cadangan berformat `XXXXXXXX-XXXXXXXX` heksadesimal (64 bit entropy), dibakar sekali pakai; hash HMAC-SHA-256 memakai `SESSION_SECRET` eksplisit, tanpa fallback statis, dan verifikasi digest memakai `timingSafeEqual`. Enrollment hanya mengubah secret saat TOTP belum aktif; aktivasi memakai update bersyarat pada status/secret agar enrollment konkuren tidak mengaktifkan secret yang berbeda. Penggantian perangkat dilakukan dengan mematikan TOTP menggunakan faktor saat ini lalu enrollment ulang. Kode cadangan yang diterbitkan versi sebelumnya tidak cocok dengan format/kunci baru; pengguna dengan TOTP aktif tetap dapat mematikannya memakai TOTP lalu mengaktifkannya kembali untuk memperoleh kode baru. QR dibangun di server dari `otpauth://` URI dengan `qrcode` (MIT, pure-JS, aman arm64, hanya dipakai di `apps/web`). Rahasia disimpan plaintext di kolom `User.totpSecret` — same-trust-boundary dengan hash password di DB yang sama; enkripsi kolom menyusul bila dibutuhkan.
**Konsekuensi:** Satu dependency baru (`qrcode` + `@types/qrcode` dev) dengan alasan di atas. Perubahan skema: migrasi `0003_user_settings_totp`.

## ADR-0054 — Rollout M4 production dan bukti runtime
**Status:** Diterima · 2026-12-22
**Konteks:** M4 menambah metrik worker, TOTP opsional, serta backup/alert terjadwal; rollout production mengubah skema DB dan image aplikasi.
**Keputusan:** Ambil backup database baru dan verifikasi dengan `gzip -t` + `pg_restore --list` sebelum deploy; simpan tag image web/worker lama untuk rollback. Terapkan migration additive, lalu recreate hanya web/worker candidate ARM64. TOTP tetap opt-in; jangan aktifkan pada owner tanpa persetujuan terpisah. E2E dijalankan hanya pada Compose project/database/volume terisolasi `berkasly-m4-e2e`.
**Konsekuensi:** Pada rollout awal 2026-12-22 migration `0003_user_settings_totp` applied, web/worker sehat, seluruh service production healthy, endpoint `/api/health` → 200; unauthenticated TOTP endpoint → 401. Runtime metrics snapshot mencakup queue, failure, disk/RSS. Backup/disk timers aktif. Pada saat snapshot ini, alert disk masih log-local karena webhook kosong; aktivasi relay Telegram setelahnya dicatat di ADR-0056. E2E terisolasi lulus lima spec; CI pada commit target, job-duration production pasca-rollout, dan login/aktivasi TOTP owner belum diverifikasi.
**Bukti:** Backup `/var/backups/berkasly/berkasly-20261221T234942Z.dump.gz` lulus pemeriksaan integritas; image rollback `berkasly-web:m4-predeploy-20261222` dan `berkasly-worker:m4-predeploy-20261222`; candidate Linux ARM64; runner E2E exit 0.

## ADR-0055 — Override mysql2 transitive Prisma untuk advisory GHSA-f763-mv98-7rv9
**Status:** Diterima · 2026-12-22
**Konteks:** `pnpm audit --audit-level high` menemukan SQL injection advisory GHSA-f763-mv98-7rv9 pada `mysql2@3.24.4` yang ditarik Prisma 7.10.1; affected versions `<=3.24.6`, patched `>=3.25.0`.
**Alternatif:** Mengabaikan advisory transitive atau mengganti Prisma major ditolak; kedua jalur lebih berisiko daripada pembaruan patch mysql2.
**Keputusan:** Pakai workspace override `mysql2: 3.25.0` dan regenerasi `pnpm-lock.yaml` menggunakan pnpm 12.30.1. Registry menyatakan Node `>=8.0`; pnpm audit high threshold lulus setelah override.
**Konsekuensi:** Prisma tetap pada versi 7.10.1 dan graph memakai patched mysql2. Satu temuan low tetap ada di dependency tree; gerbang audit CI hanya memblokir high/critical. Build/redeploy dibutuhkan agar production image menerima lockfile patch setelah gerbang CI commit rilis lulus.
**Bukti:** `pnpm audit --audit-level high` menghasilkan satu temuan low tanpa high; lockfile memuat `mysql2@3.25.0`.

## ADR-0056 — Relay Telegram terbatas untuk alert eksternal
**Status:** Diterima · 2026-12-22
**Konteks:** Bot Telegram memerlukan format `sendMessage` dan koneksi internet keluar. Worker mengolah file tak tepercaya dan harus tetap berada pada jaringan tanpa egress; host disk alert juga harus dapat mengirim alert tanpa membuka port relay ke jaringan.
**Alternatif:** Mengirim langsung dari worker ditolak karena memberi egress umum ke worker. Menyimpan bot token di `.env` utama ditolak karena nilai itu akan diwariskan ke web/worker. Membuka port relay pada semua interface ditolak karena tidak diperlukan.
**Keputusan:** Service relay kecil Node stdlib berada pada jaringan egress khusus dan jaringan `alert-link` internal yang hanya menghubungkan worker/relay; relay mengautentikasi bearer token minimal 32 karakter, membatasi body dan panjang pesan, lalu menelepon endpoint Telegram tetap `sendMessage`. Host hanya mengakses port yang di-bind ke loopback. Bot token/chat ID berada di `.telegram-relay.env` mode `0600`, terpasang hanya di relay; token relay dipasang pada worker/relay dan dibaca host untuk disk alerts. Worker menekan alert aktif menjadi paling banyak satu per jenis per jam; disk host tetap memakai debounce satu jam.
**Konsekuensi:** Alert Telegram memerlukan service tambahan dan akses internet relay; worker tetap tanpa egress. Token relay memberi hak mengirim alert ke chat terkonfigurasi; bot token tidak terpapar ke worker/web. Keberhasilan healthcheck bukan bukti delivery; kanal dinyatakan aktif hanya setelah pesan nyata diterima.
**Bukti:** Unit tests mencakup autentikasi, format Telegram, form-urlencoded host alert, payload batas, dan kegagalan Telegram. Pada 2026-12-22, relay production `healthy`, host binding `127.0.0.1:12781`; Bot API menerima relay test, worker-container bearer test, dan host disk-script bearer test, dan owner mengonfirmasi pesan-pesan terlihat di chat Telegram. Worker image lama dipertahankan sebagai `berkasly-worker:m4-pre-alerts-20261222`; web dan service lain tidak direcreate. Disk host terukur `81%` pada threshold `80%`.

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
