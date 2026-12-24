# Changelog

Format mengikuti [Keep a Changelog](https://keepachangelog.com/id/1.1.0/); versi mengikuti [SemVer](https://semver.org/lang/id/).

## [Unreleased]

### Ditambahkan
- Operasi khusus `image.svg_to_raster` mengonversi SVG terbatas menjadi PNG/WEBP setelah XML strict parsing dan rebuild whitelist; konten aktif/referensi eksternal diabaikan, sementara batas ukuran/dimensi divalidasi adapter dan worker.

### Diperbaiki
- Worker menyimpan `durationMs` bersama metrik job `COMPLETED` dan memakai nilai yang sama pada log `Job completed`, sehingga durasi job dapat diverifikasi dari database setelah log ter-rotate.
- Retensi output worker memakai pengaturan per-owner (termasuk preview), dengan fallback ke `OUTPUT_TTL_HOURS` saat nilainya `null`; daftar sesi hanya memuat sesi aktif dan menandai sesi saat ini dari ID autentikasi.
- Recovery code memakai HMAC-SHA-256 berkunci `SESSION_SECRET`, entropy 64 bit, verifikasi digest konstan, dan format hex baru. Kode login hanya dikonsumsi dalam transaksi yang juga membuat sesi; kegagalan pembuatan sesi membatalkan konsumsi. Enrollment tidak dapat menimpa TOTP aktif; login/settings menerima kode cadangan.

## [1.0.0] — 2026-12-21

Rilis pertama Berkasly: aplikasi web self-hosted satu owner untuk mengonversi, mengompres, dan mengelola file, dengan preview hasil sebelum unduh. Semua pekerjaan berat berjalan di worker terpisah (BullMQ + Redis), disajikan lewat Next.js, di-deploy via Docker Compose di belakang Caddy (akses Tailscale/Cloudflare Access).

### Ditambahkan
- **Dokumen → PDF** (M1): DOCX/XLSX/PPTX/TXT → PDF via Gotenberg, dengan validasi input (magic bytes), timeout, retry terbatas, dan semaphore pekerjaan berat.
- **Alat gambar** (M2): konversi JPEG/PNG/WEBP (`image.convert`, rotasi EXIF), kompresi, resize, hapus metadata, `image.to_pdf`, dan HEIC/HEIF → JPG/WEBP via `heif-convert` (teruji ARM64); perbandingan visual before/after dengan slider.
- **PDF & kompresi** (M3): `pdf.compress` (Ghostscript, preset Extreme/Recommended/High/Custom-dpi, kompres-ke-ukuran-target dengan kandidat + `TARGET_NOT_REACHED`), `pdf.merge` (2–10 file dengan pengurutan ulang di UI), `pdf.split`, `pdf.extract_pages`, `pdf.rotate`, `pdf.reorder`, `pdf.to_images`; juga `archive.zip_create`/`zip_extract`.
- **Preview & workspace** (M1–M3): preview PDF (PDF.js) dan gambar per output, riwayat job/file dengan filter, pin (retensi tanpa batas), hapus, unduh satuan atau ZIP arsip.
- **Progres SSE** (M4-06): `GET /api/jobs/:id/events` mengirim `JobDto` saat berubah dan event `end` saat terminal; klien memakai `EventSource` dengan fallback polling otomatis (ADR-0052).
- **Halaman Settings** (M4-07): pada rilis awal, output baru worker masih memakai `OUTPUT_TTL_HOURS` dan daftar sesi belum membedakan sesi aktif; keduanya diperbaiki di `[Unreleased]`. Settings mengatur retensi, menampilkan sesi, mencabut sesi lain, mengganti password (mengeluarkan sesi lain), dan menyediakan TOTP 2FA opsional; perubahan dicatat di `AuditEvent`.
- **Backup & restore** (M4-03): backup harian dengan retensi 7 hari terjadwal via systemd timer; backup pra-rollout lulus `gzip -t` dan `pg_restore --list`. Restore arsip pra-M4 diuji terpisah pada PostgreSQL 16.10 ephemeral dan data diverifikasi; salinan terenkripsi di luar VPS via `rclone` tetap opsional (ADR-0049).
- **Observabilitas** (M4-04): snapshot worker runtime mencatat antrean, kegagalan, disk, RSS/cgroup; `Job completed` memuat durasi per operasi. Query production menemukan job `pdf.compress` dengan `durationMs=611`, tetapi selesai 2026-12-21 sebelum rollout 2026-12-22; bukti durasi job pasca-rollout masih terbuka. Alert disk dan kegagalan beruntun memakai relay Telegram terbatas (ADR-0056); pesan uji diterima dan dikonfirmasi owner.
- **E2E suite** (M4-05): lima spec Playwright lulus pada stack Compose terisolasi; GitHub Actions run #24 pada `4fbdee4` meluluskan job `quality` dan `e2e` (4 test utama + 1 accessibility test).
- **Runbook** (M4-09): prosedur update/rollback, operasi harian + membaca log metrik (`jq`), runbook insiden (disk penuh, job macet, Gotenberg crash/OOM, lupa password, dugaan kebocoran) di `DEPLOYMENT.md` §7–9.

### Keamanan
- Pembatasan jaringan (M4-01): hanya terjangkau lewat Tailscale (Caddy bind IP tailnet; UFW + Oracle Security List menutup publik); header Caddy lengkap (HSTS, `Referrer-Policy`, `frame-ancestors`, `Permissions-Policy`).
- Gerbang keamanan CI (M4-02) dikonfigurasi: `gitleaks` + `pnpm audit --audit-level high` + test terpisah (`pnpm test:security`). GitHub Actions run #24 pada commit/tag `4fbdee4` meluluskan job `quality` dan `e2e`; quality mencakup secret scan, audit, lint, typecheck, build, unit tests, dan security tests.
- Autentikasi: argon2id, sesi cookie `HttpOnly; Secure; SameSite=Lax` dengan token hash di DB, CSRF double-submit, rate limit login per IP dan per akun; TOTP 2FA (RFC 6238 native `node:crypto`, vektor RFC diuji) opsional sejak M4-07.
- Isolasi proses: worker/Gotenberg `read_only`, `cap_drop: ALL`, `no-new-privileges`; semua eksekusi engine lewat `execFile` array tanpa shell; output diverifikasi sebelum job `COMPLETED`; pesan error tidak membocorkan path/stack.
- ClamAV **tidak diaktifkan** pada v1.0 — keputusan final dengan ukuran RAM (ADR-0011) beserta rencana aktivasi bila ada pengunggah non-owner.

### Keputusan arsitektur penting
Pilihan utama dan trade-off dicatat di `docs/DECISIONS.md` (ADR-0001 s.d. ADR-0056), termasuk: queue BullMQ + semaphore heavy=1, storage driver lokal siap S3/R2, retensi TTL per-role, polling→SSE (ADR-0052), TOTP native + dep `qrcode` (ADR-0053), dan relay alert Telegram terbatas (ADR-0056).

### Diketahui terbatas (dirancang untuk satu owner)
- File pengguna tidak di-backup (retensi singkat; pin = tanpa batas).
- Tanpa signup publik, tanpa billing, tanpa multi-tenant.
- ClamAV off; OCR/Rust/AI ditunda ke M5+ (lihat `docs/BACKLOG.md`).

[1.0.0]: https://github.com/Rizky0606/berkasly/tree/v1.0.0
