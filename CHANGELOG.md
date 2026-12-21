# Changelog

Format mengikuti [Keep a Changelog](https://keepachangelog.com/id/1.1.0/); versi mengikuti [SemVer](https://semver.org/lang/id/).

## [1.0.0] — 2026-12-21

Rilis pertama Berkasly: aplikasi web self-hosted satu owner untuk mengonversi, mengompres, dan mengelola file, dengan preview hasil sebelum unduh. Semua pekerjaan berat berjalan di worker terpisah (BullMQ + Redis), disajikan lewat Next.js, di-deploy via Docker Compose di belakang Caddy (akses Tailscale/Cloudflare Access).

### Ditambahkan
- **Dokumen → PDF** (M1): DOCX/XLSX/PPTX/TXT → PDF via Gotenberg, dengan validasi input (magic bytes), timeout, retry terbatas, dan semaphore pekerjaan berat.
- **Alat gambar** (M2): konversi JPEG/PNG/WEBP (`image.convert`, rotasi EXIF), kompresi, resize, hapus metadata, `image.to_pdf`, dan HEIC/HEIF → JPG/WEBP via `heif-convert` (teruji ARM64); perbandingan visual before/after dengan slider.
- **PDF & kompresi** (M3): `pdf.compress` (Ghostscript, preset Extreme/Recommended/High/Custom-dpi, kompres-ke-ukuran-target dengan kandidat + `TARGET_NOT_REACHED`), `pdf.merge` (2–10 file dengan pengurutan ulang di UI), `pdf.split`, `pdf.extract_pages`, `pdf.rotate`, `pdf.reorder`, `pdf.to_images`; juga `archive.zip_create`/`zip_extract`.
- **Preview & workspace** (M1–M3): preview PDF (PDF.js) dan gambar per output, riwayat job/file dengan filter, pin (retensi tanpa batas), hapus, unduh satuan atau ZIP arsip.
- **Progres SSE** (M4-06): `GET /api/jobs/:id/events` mengirim `JobDto` saat berubah dan event `end` saat terminal; klien memakai `EventSource` dengan fallback polling otomatis (ADR-0052).
- **Halaman Settings** (M4-07): retensi upload default per-owner (1–168 jam, `null` = bawaan server); pengaturan retensi output diterapkan saat pin/unpin, tetapi output baru yang dibuat worker tetap memakai `OUTPUT_TTL_HOURS` dari konfigurasi worker. Pengaturan juga menampilkan sesi, mencabut sesi lain, mengganti password (mengeluarkan sesi lain), dan menyediakan TOTP 2FA opsional (enroll QR via `qrcode`, 8 kode cadangan sekali pakai); perubahan dicatat di `AuditEvent`. Daftar sesi belum memfilter yang kedaluwarsa dan belum mengidentifikasi sesi saat ini secara andal.
- **Backup & restore** (M4-03): `backup-db.sh` dan systemd timer retensi 7 hari tersedia; backup manual terverifikasi, tetapi status timer aktif pada host belum dibuktikan. Restore penuh tercatat di VPS aktif (baseline `_prisma_migrations` + `migrate deploy`); pengujian terpisah di lingkungan bersih belum dibuktikan. Salinan terenkripsi di luar VPS via `rclone` opsional (ADR-0049).
- **Observabilitas** (M4-04): implementasi snapshot metrik worker tiap 5 menit (kedalaman antrean, gagal 24 jam, streak kegagalan, disk, RSS/cgroup), log `Job completed` dengan durasi per operasi, dan alert webhook generik (`ALERT_WEBHOOK_URL`) untuk disk ≥80% dan kegagalan beruntun ≥3 (ADR-0050). Verifikasi runtime dan aktivasi alert belum dibuktikan; webhook kosong menonaktifkan pengiriman.
- **E2E suite** (M4-05): Playwright spec untuk dokumen, gambar (kompres + slider), dan PDF merge serta job CI terhadap Compose profile `test` tersedia (ADR-0051). Run CI pada commit rilis gagal di Secret scan sebelum E2E; belum ada bukti E2E hijau pada rilis M4.
- **Runbook** (M4-09): prosedur update/rollback, operasi harian + membaca log metrik (`jq`), runbook insiden (disk penuh, job macet, Gotenberg crash/OOM, lupa password, dugaan kebocoran) di `DEPLOYMENT.md` §7–9.

### Keamanan
- Pembatasan jaringan (M4-01): hanya terjangkau lewat Tailscale (Caddy bind IP tailnet; UFW + Oracle Security List menutup publik); header Caddy lengkap (HSTS, `Referrer-Policy`, `frame-ancestors`, `Permissions-Policy`).
- Gerbang keamanan CI (M4-02) dikonfigurasi: `gitleaks` + `pnpm audit --audit-level high` + test terpisah (`pnpm test:security`). Run sukses terbaru yang diketahui mendahului M4; run rilis gagal di Secret scan, sehingga gerbang belum hijau pada commit rilis.
- Autentikasi: argon2id, sesi cookie `HttpOnly; Secure; SameSite=Lax` dengan token hash di DB, CSRF double-submit, rate limit login per IP dan per akun; TOTP 2FA (RFC 6238 native `node:crypto`, vektor RFC diuji) opsional sejak M4-07.
- Isolasi proses: worker/Gotenberg `read_only`, `cap_drop: ALL`, `no-new-privileges`; semua eksekusi engine lewat `execFile` array tanpa shell; output diverifikasi sebelum job `COMPLETED`; pesan error tidak membocorkan path/stack.
- ClamAV **tidak diaktifkan** pada v1.0 — keputusan final dengan ukuran RAM (ADR-0011) beserta rencana aktivasi bila ada pengunggah non-owner.

### Keputusan arsitektur penting
Pilihan utama dan trade-off dicatat di `docs/DECISIONS.md` (ADR-0001 s.d. ADR-0053), termasuk: queue BullMQ + semaphore heavy=1, storage driver lokal siap S3/R2, retensi TTL per-role, polling→SSE (ADR-0052), TOTP native + dep `qrcode` (ADR-0053).

### Diketahui terbatas (dirancang untuk satu owner)
- File pengguna tidak di-backup (retensi singkat; pin = tanpa batas).
- Tanpa signup publik, tanpa billing, tanpa multi-tenant.
- ClamAV off; OCR/Rust/AI ditunda ke M5+ (lihat `docs/BACKLOG.md`).

[1.0.0]: https://github.com/Rizky0606/berkasly/releases/tag/v1.0.0
