# BACKLOG — Berkasly

Cara membaca:

- **ID** `Mx-yy` unik; kerjakan berurutan dalam milestone kecuali ada catatan dependensi.
- **Ukuran:** S ≈ ≤ 0,5 hari · M ≈ 1–2 hari · L ≈ 3–5 hari (kerja fokus; perkiraan kasar).
- Centang `[x]` setiap acceptance criteria (AC) yang terpenuhi. Item selesai bila semua AC tercentang **dan** Definition of Done di `AGENTS.md` §8 terpenuhi.
- Aturan masuk fitur baru ke build: pernah benar-benar dibutuhkan + memenuhi DoD. Selebihnya tetap di §Parkir.
- Rujukan aturan: `RULES.md` (S-, P-, C-, A-, D-, U-, T-, G-).

## Ringkasan milestone

| Milestone | Tema | Item | Hasil yang bisa dipakai |
|---|---|---|---|
| M0 | Fondasi | 14 | Login, upload, job dummy, cleanup berjalan di VPS ARM64 |
| M1 | Dokumen → PDF | 10 | DOCX/XLSX/PPTX/TXT → PDF dengan preview & download |
| M2 | Alat gambar | 9 | Konversi, resize, kompres, HEIC, EXIF, gambar→PDF |
| M3 | PDF & kompresi | 11 | Kompres PDF, ukuran target, merge/split/dll, ZIP, riwayat |
| M4 | Hardening | 10 | Aman, ter-backup, teramati, e2e — siap dipakai harian (v1.0) |
| M5 | Lanjutan | 9 | OCR, PDF→Office, proteksi, watermark, dll. |
| M6 | AI (opsional) | 4 | Ringkasan/Q&A/terjemahan dengan persetujuan |

---

## M0 — Fondasi

**Tujuan:** kerangka lengkap berjalan di VPS asli. **Exit:** upload file → job `noop` → status terlihat di UI → file kedaluwarsa terhapus otomatis; semua service healthy di ARM64.

### M0-01 Inisialisasi monorepo (S)
- [ ] `pnpm install`, `lint`, `typecheck`, `test` hijau pada repo baru.
- [x] Struktur folder mengikuti `CODE_STRUCTURE.md`; script root tersedia sesuai `AGENTS.md` §4.
- [x] `tsconfig.base.json` strict + `noUncheckedIndexedAccess`; alias `@berkasly/core`, `@berkasly/db`.
- [x] CI (GitHub Actions) menjalankan lint, typecheck, test pada PR.
- [x] `.gitignore` mengecualikan `.env`, `data/`, `node_modules`.

### M0-02 Config, logger, errors (S)
- [x] Env divalidasi Zod di `config.ts`; aplikasi gagal start dengan pesan jelas jika env tidak valid.
- [x] `AppError` + `ErrorCode` sesuai `CODE_STRUCTURE.md` §2.5.
- [x] `logger` pino terstruktur; field sensitif (cookie, password) di-redact.
- [x] Unit test untuk config dan pemetaan error.

### M0-03 Skema DB & migrasi awal (M)
- [x] Model sesuai `DATABASE.md` termasuk indeks (D-03); migrasi di-commit.
- [x] `pnpm db:migrate` dan `db:deploy` berjalan dari nol.
- [x] Seed idempotent membuat user owner dari env.
- [x] Test integrasi dasar (create/read Job & StoredFile).

### M0-04 Docker Compose & image ARM64 (M)
- [x] `docker compose up -d` menjalankan caddy, web, worker, postgres, redis, gotenberg; semua `healthy` pada smoke test VPS (Caddy diuji dengan mapping sementara `8080:80`/`8443:443` karena nginx host memakai 80/443).
- [x] Image dibangun dan jalan di `linux/arm64` (diuji di VPS Oracle).
- [x] Image worker menyertakan `gs`, `qpdf`, `pdftoppm`, `pdfinfo`, `heif-convert`, font umum; versi tercatat via `check-arm64.sh`.
- [x] Hanya Caddy yang mem-publish port; postgres/redis/gotenberg tidak terjangkau dari luar (diverifikasi `ss -tlnp`).
- [x] `mem_limit`/`cpus` per service; container non-root, `cap_drop: ALL`, `no-new-privileges` (S-09).
- [x] `nproc` dan `free -h` VPS dicatat di `DEPLOYMENT.md`.

### M0-05 Autentikasi owner (M)
- [x] `POST /api/auth/login|logout`, `GET /api/auth/me` sesuai `API.md`.
- [x] Password argon2id; token sesi acak, DB menyimpan hash; cookie `HttpOnly; Secure; SameSite=Lax`.
- [x] Rate limit 5 gagal/15 menit per IP dan akun → 429; respons gagal seragam.
- [x] CSRF (token atau `Origin`) pada semua mutasi; `AuditEvent` untuk login sukses/gagal.
- [x] Halaman login + guard di middleware; test: akses tanpa sesi → 401/redirect.

### M0-06 StorageDriver lokal (M)
- [x] Interface dan implementasi lokal sesuai `CODE_STRUCTURE.md` §2.3.
- [x] Menolak `..`, path absolut, dan symlink keluar root (unit test dengan input berbahaya, S-04).
- [x] `put` menghitung SHA-256 dan menghentikan stream saat melebihi `maxBytes`.
- [x] Mendukung baca dengan `Range`.

### M0-07 `safeExec` (S)
- [x] `execFile`/`spawn` tanpa shell; argumen array; timeout; batas stdout/stderr (S-01).
- [x] Timeout/abort membunuh seluruh grup proses; tidak ada proses yatim (test).
- [x] Output engine mentah tidak pernah masuk pesan ke pengguna.

### M0-08 Deteksi magic bytes & allowlist (M)
- [x] Deteksi: PDF, JPEG, PNG, WEBP, HEIC/HEIF, ZIP, DOCX/XLSX/PPTX (ZIP + isi `[Content_Types].xml`), TXT (UTF-8 valid).
- [x] Allowlist per operasi; mismatch → `TYPE_MISMATCH`/`UNSUPPORTED_TYPE`.
- [x] Test dengan fixture berbahaya (ekstensi menipu, EXE bernama `.pdf`).
- [x] File 0 byte ditolak dengan pesan jelas.

### M0-09 Upload streaming API + Dropzone (M)
- [x] `POST /api/files` memakai busboy; batas ukuran/jumlah ditegakkan saat streaming (A-05).
- [x] Menyimpan `StoredFile(ORIGINAL)` dengan `expiresAt`; respons `FileDto`.
- [x] UI: Dropzone (drag-drop + keyboard), progress per file, hapus file, validasi klien.
- [x] Kasus: nama Unicode/300 karakter, koneksi putus saat upload (file parsial dibersihkan).
- [x] Klien mengunggah per file sehingga batas body Caddy cukup `MAX_UPLOAD_MB` + margin.

### M0-10 Job service & antrean (M)
- [x] Create/cancel/get/list job; antrean BullMQ `heavy` dan `light`.
- [x] State machine sesuai `ARCHITECTURE.md` §5; transisi ilegal ditolak (unit test).
- [x] Rekonsiliasi saat worker start: job `QUEUED` tanpa job BullMQ diantri ulang; `RUNNING` basi → `FAILED(TIMEOUT)` (ambang 30 menit).
- [x] Operasi `noop.copy` (hanya `NODE_ENV != production`) terdaftar untuk menguji kontrak pipeline; pemrosesan output termasuk M0-11.

### M0-11 Worker pipeline (M)
- [x] Alur `ARCHITECTURE.md`/`CODE_STRUCTURE.md` §2.4: workDir per job, adapter via registry, verifikasi, simpan output.
- [x] `finally` selalu menghapus workDir (sukses, gagal, batal) — test untuk ketiga kasus (P-02).
- [x] Semaphore `HEAVY_SLOTS` dan `AbortSignal` berfungsi (test concurrency 1).
- [x] Error dipetakan ke `AppError`; pesan pengguna aman (tanpa path/stack).

### M0-12 Cleanup retensi (M)
- [x] Cron tiap 10 menit: hapus file kedaluwarsa non-pinned, artefak job gagal > 1 jam, workDir yatim > 1 jam.
- [x] File yang masih direferensikan job aktif tidak terhapus.
- [x] Gagal hapus fisik → baris tetap (`deletedAt`) dan dicoba ulang.
- [x] Test integrasi: setelah siklus, storage dan DB konsisten; metrik jumlah/volume terhapus di-log.

### M0-13 Health & logging operasional (S)
- [x] `GET /api/health` ringan; `/api/health/deep` (DB, Redis, ruang disk) hanya terautentikasi. Probe Gotenberg dijalankan dari healthcheck worker.
- [x] Healthcheck Compose memeriksa endpoint ringan web; worker memeriksa Gotenberg serta biner/runtime yang dibutuhkan.
- [x] Penolakan upload baru (`INSUFFICIENT_STORAGE`) saat sisa disk < ambang.

### M0-14 App shell UI (S)
- [x] Layout (nav, kategori, tema terang/gelap), beranda dengan katalog kosong/placeholder.
- [x] State loading/kosong/error untuk layout utama (U-02); `messages/id.ts` dibuat.
- [x] Responsif di lebar 360 px; navigasi keyboard.

---

## M1 — Dokumen → PDF

**Tujuan:** alur utama end-to-end. **Exit:** DOCX 10 halaman → PDF ≤ 30 detik di VPS, preview + download berfungsi, test hijau, RAM tidak melewati batas container.

### M1-01 Adapter `doc.to_pdf` untuk DOCX via Gotenberg (M)
- [x] Client Gotenberg dengan timeout, retry terbatas (P-08), dan semaphore heavy.
- [x] Input DOCX valid → PDF valid (verifikasi P-03: `qpdf --check`, ≥ 1 halaman).
- [x] DOCX terproteksi → `PASSWORD_PROTECTED`; rusak → `CORRUPT_FILE`; Gotenberg mati → `ENGINE_UNAVAILABLE` setelah retry.
- [x] Unit + integration test dengan fixture nyata.

### M1-02 Dukungan XLSX, PPTX, TXT (M)
- [x] XLSX dan PPTX → PDF; peringatan `FIDELITY_MAY_DIFFER` untuk sheet sangat lebar.
- [x] TXT → PDF (Unicode/emoji tidak merusak; baris panjang dibungkus). Jika Gotenberg tidak menerima `.txt`, gunakan jalur HTML Chromium (JavaScript nonaktif).
- [x] Daftar ekstensi yang diterima diverifikasi terhadap versi Gotenberg yang dipakai dan dicatat di `PROCESSING_ENGINES.md`.

### M1-03 Verifikasi PDF & thumbnail (S)
- [x] Modul `verify/pdf.ts` menjalankan `qpdf --check` dan `qpdf --show-npages`, menolak file non-regular/kosong, serta menegakkan `MAX_PDF_PAGES`.
- [x] Thumbnail halaman 1 (`pdftoppm -r 60 -f 1 -l 1 -singlefile -png`) disimpan sebagai `StoredFile(PREVIEW)` setelah verifikasi PNG.
- [x] Kegagalan verifikasi PDF atau pembuatan thumbnail dipetakan ke `OUTPUT_INVALID`, job `FAILED`, dan workDir dibersihkan.

### M1-04 Katalog & `ToolPage` generik (M)
- [x] `catalog.ts` + `GET /api/tools`; halaman `/tools/[slug]` digerakkan katalog (U-01).
- [x] Tool: `word-to-pdf`, `excel-to-pdf`, `powerpoint-to-pdf`, `text-to-pdf`.
- [x] `OptionsForm` dirender dari JSON Schema serializable katalog; batasan format dan ukuran terlihat sebelum proses (U-03).
- [x] Beranda menampilkan tool dengan pencarian sederhana.

### M1-05 Result workspace `/jobs/[id]` (M)
- [x] Polling status (1,5 dtk, backoff ke 5 dtk) dengan tahap: Memvalidasi → Memproses → Memeriksa hasil → Membuat preview.
- [x] Menampilkan peringatan, ringkasan ukuran (awal → akhir), durasi.
- [x] Gagal: pesan aman + saran; tombol Batalkan saat berjalan.
- [x] `role="status"`/`aria-live`; state loading/error/sukses.

### M1-06 `PdfViewer` (PDF.js) (M)
- [x] Navigasi halaman, zoom, thumbnail strip; lazy render.
- [x] Berjalan dengan `isEvalSupported: false`; tidak mengeksekusi skrip PDF.
- [x] Dokumen 100 halaman tetap responsif di mobile (batas halaman yang dimuat).

### M1-07 Endpoint download & preview (M)
- [x] `GET /api/files/:id/download|preview` terautentikasi, streaming, dukung `Range`.
- [x] Header: `nosniff`, `Content-Disposition` (nama aman, UTF-8), CSP sandbox untuk preview (S-05).
- [x] File orang lain/kedaluwarsa/dihapus → 404; test keamanan di `TESTING.md` §4.

### M1-08 Multi-file dalam satu job + ZIP semua hasil (M)
- [x] Operasi per-file memproses N input berurutan → N output; kegagalan satu file menjadi peringatan `FILE_FAILED` (nama + kode), job `FAILED` hanya bila semua gagal (P-13).
- [x] `GET /api/jobs/:id/archive` men-stream ZIP semua output dengan nama unik.
- [x] UI: daftar hasil per file dengan status masing-masing.

### M1-09 Font & baseline fidelity (S)
- [x] Font umum terpasang (Carlito, Liberation, DejaVu); mekanisme menambah font kustom lewat volume terdokumentasi.
- [x] Fixture DOCX ber-font Calibri/Arial/Times menghasilkan PDF dengan font tertanam/subtitusi metrik-kompatibel.
- [x] Baseline benchmark durasi/RAM DOCX 1, 10, 50 halaman dicatat di `docs/bench/`.

### M1-10 Kasus tepi & pesan error (S)
- [x] File 0 byte, nama sangat panjang/Unicode, timeout, cancel saat RUNNING — semua berakhir bersih (workDir kosong, proses mati).
- [x] Semua kode error punya pesan Indonesia di `messages/id.ts`.
- [x] Test regresi untuk setiap bug yang ditemukan.

---

## M2 — Alat gambar

**Tujuan:** pengolahan gambar lengkap dengan perbandingan visual. **Exit:** semua tool gambar lolos corpus; 12 MP → WEBP ≤ 5 detik; RAM stabil pada batch 10 gambar.

### M2-01 `image.convert` (M)
- [x] JPEG/PNG/WEBP ↔ satu sama lain; kualitas opsional.
- [x] Rotasi EXIF diterapkan; PNG transparan ke JPEG memakai latar putih dan memberi peringatan.
- [x] Gambar > `MAX_IMAGE_MEGAPIXELS` → `IMAGE_TOO_LARGE`; GIF animasi ditolak jelas (atau hanya frame pertama dengan peringatan — putuskan, catat).
- [x] Verifikasi `verify/image.ts` (metadata terbaca, dimensi > 0, format sesuai).

### M2-02 `image.resize` (M)
- [x] Mode dimensi (px) dan persentase; opsi pertahankan rasio; `fit` inside/cover.
- [x] Tidak pernah memperbesar melebihi batas piksel; peringatan bila upscale.
- [x] UI: input dimensi dengan pratinjau ukuran hasil.

### M2-03 `image.compress` + ringkasan ukuran (M)
- [x] Opsi kualitas (JPEG mozjpeg, WEBP, PNG palet/lossless) dan format keluaran.
- [x] `SizeSummary` menampilkan awal → akhir, persen penghematan.
- [x] Bila hasil ≥ asli → kembalikan asli + `NO_SIZE_REDUCTION` (P-09).

### M2-04 `ImageViewer` & `BeforeAfterSlider` (M)
- [x] Zoom/pan (mouse dan sentuh); slider dapat dioperasikan keyboard (panah), label "Asli"/"Hasil".
- [x] Menampilkan dimensi dan format kedua versi; alternatif teks tersedia.
- [x] Gambar besar dimuat sebagai preview ter-downscale, bukan file penuh.

### M2-05 `image.strip_metadata` (S)
- [x] EXIF/GPS/IPTC dibuang; rotasi EXIF diterapkan sebelum dibuang (P-12).
- [x] Test: `exiftool`/pembaca metadata pada output tidak menemukan GPS.
- [x] Format yang tidak bisa dibersihkan → peringatan `METADATA_NOT_REMOVED`.

### M2-06 HEIC → JPG/WEBP via libheif (M)
- [x] `heif-convert` dipanggil lewat `safeExec`; hasil sementara dilanjutkan ke Sharp.
- [x] Orientasi benar; sample publik foto iPhone 12 mini nyata (bukan fixture repository) menghasilkan JPG dan WEBP valid berukuran 3024×4032; input tetap tidak berubah dan temporary `heif-convert` bersih.
- [x] Berjalan di ARM64 (diuji di VPS); `heif-convert` 1.15.1 tersedia dan smoke API/queue/worker lulus.

### M2-07 `image.to_pdf` (M)
- [x] ADR di `DECISIONS.md`: `pdf-lib` vs alternatif (kualitas, memori, ukuran).
- [x] Satu atau banyak gambar → PDF, satu halaman per gambar, urutan sesuai pilihan pengguna.
- [x] Opsi ukuran halaman (A4/Letter/sesuai gambar) dan margin; verifikasi PDF.

### M2-08 Batch & tuning memori (S)
- [x] Batch 10 gambar 12 MP selesai dalam 36 detik dengan 10/10 output; Docker cgroup `memory.max` 3,221,225,472 byte, sampled peak 924,897,280 byte, `memory.peak` 948,649,984 byte, dan `OOMKilled=false`.
- [x] `sharp.concurrency`/`cache` dikonfigurasi eksplisit (`SHARP_CONCURRENCY=2`, `SHARP_CACHE_MEMORY_MB=100`) dengan default aman worker 3 GB dan didokumentasikan.
- [x] Progress per file pada batch disimpan di `Job.metrics.fileProgress` dan ditampilkan di workspace.

### M2-09 Benchmark gambar (S)
- [x] `tools/bench` mencakup semua operasi gambar; hasil di `docs/bench/`.
- [x] Baseline `baseline.json` diperbarui melalui `pnpm bench:image` pada 2026-12-20; HEIC tetap dicatat `not measured` karena native decoder tidak tersedia di lingkungan ini.

---

## M3 — PDF & kompresi

**Tujuan:** cakupan MVP lengkap. **Exit:** semua fitur MVP di `PRD.md` §3 berfungsi; kompres PDF 20 MB ≤ 60 detik; kompres-ke-ukuran-target teruji untuk target mudah/sulit/mustahil.

### M3-01 `pdf.compress` (Ghostscript) (M)
- [x] Preset Extreme/Recommended/High dan Custom (dpi 50–300) sesuai `PROCESSING_ENGINES.md` §3.3.
- [x] Hasil ≥ asli → kembalikan asli + `NO_SIZE_REDUCTION`; jumlah halaman output = input.
- [x] PDF terenkripsi → `PASSWORD_PROTECTED`; timeout 180 dtk menghentikan proses bersih.
- [x] UI: pilihan preset dengan deskripsi dampak kualitas; ringkasan ukuran.

### M3-02 `compress.target_size` untuk gambar (M)
- [x] Algoritma §4 `PROCESSING_ENGINES.md` (binary search kualitas → kecilkan dimensi), maks 8 iterasi.
- [x] Target tercapai → hasil dengan kualitas tertinggi yang memenuhi target.
- [x] Target mustahil → hasil terkecil + `TARGET_NOT_REACHED` dengan ukuran akhir.
- [x] PNG: saran konversi ke WEBP/JPG di UI; unit test dengan adapter palsu + fixture nyata.

### M3-03 `compress.target_size` untuk PDF (M)
- [x] Urutan preset → Custom dpi turun; berhenti di hasil pertama yang memenuhi.
- [x] Peringatan `TARGET_NOT_REACHED` bila tidak mungkin (mis. PDF teks vektor).
- [x] `metrics.attempts/strategy` ditampilkan ringkas di UI.
- [x] Preset tombol cepat target: 100 KB, 200 KB, 500 KB, 1 MB, 2 MB, kustom.

### M3-04 `pdf.merge` + pengurutan file (M)
- [x] 2–10 PDF digabung sesuai urutan pengguna; urutan dapat diubah (drag/tombol naik-turun).
- [x] PDF rusak/terproteksi dalam daftar → pesan menyebut file mana.
- [x] Jumlah halaman total ≤ `MAX_PDF_PAGES`; verifikasi jumlah halaman = jumlah input.

### M3-05 `pdf.split` (M)
- [x] Mode: rentang (`1-3,7`), setiap N halaman, setiap halaman. Adapter dan worker diuji dengan executor ter-injeksi; runtime QPDF belum tersedia di workstation Windows.
- [x] Validasi rentang di aplikasi (angka positif, ≤ halaman) sebelum QPDF; input tak valid → `VALIDATION_FAILED`. Diuji pada adapter dan worker sebelum transformasi.
- [x] Banyak output dikemas ZIP; nama berurutan (`nama-001.pdf`). ZIP dan persistence worker diuji; runtime engine belum diuji di workstation Windows.

### M3-06 `pdf.extract_pages` & `pdf.rotate` (M)
- [x] Extract rentang halaman → satu PDF; Rotate 90/180/270 untuk semua/rentang halaman. Adapter dan worker diuji dengan executor ter-injeksi.
- [x] Verifikasi jumlah halaman dan rotasi hasil melalui `pdfinfo`/QPDF diuji dengan executor ter-injeksi.
- [x] Runtime Poppler/QPDF pada workstation Windows diverifikasi portable: QPDF 12.4.3 dan Poppler 26.09.0 lulus smoke test adapter serta worker persistence/preview.
- [x] Preview thumbnail menunjukkan hasil. Persistence output dan preview PDF diuji pada worker.

### M3-07 `pdf.reorder` + `PageOrderEditor` (L)
- [x] Thumbnail halaman PDF.js dengan drag-drop dan tombol keyboard untuk urut/hapus/rotasi; minimal satu halaman dipertahankan.
- [x] Menghasilkan satu job `pdf.reorder` dengan `pages` valid; subset halaman dihapus dan rotasi diterapkan melalui QPDF; dokumen dibatasi 100 halaman di editor.
- [x] Dapat dioperasikan keyboard; state loading, error, dan retry thumbnail tersedia.

### M3-08 `pdf.to_images` (M)
- [x] PNG/JPEG, dpi 72–300 (default 150), rentang halaman opsional; hasil ZIP berurutan.
- [x] Batas halaman × dpi, piksel, dan estimasi ukuran raster dijaga sebelum render; melebihi batas menghasilkan pesan validasi.
- [x] Preview grid hasil dengan preview gambar per halaman.

### M3-09 `archive.zip_create` & `zip_extract` (M)
- [x] Create: stream, nama entri disanitasi, duplikat diberi akhiran.
- [x] Extract: tolak `..`/absolut/symlink; batas entri, rasio, total ukuran (S-12); tidak menulis di luar workDir (test traversal & zip bomb).
- [x] Hasil ekstraksi disimpan sebagai output individual dengan retensi normal.

### M3-10 Riwayat (`/history`), pin, hapus (M)
- [x] Daftar job dengan filter status/operasi; paginasi cursor.
- [x] Pin/unpin (`expiresAt` null/diatur ulang); hapus file/job (termasuk massal).
- [x] Indikator sisa waktu retensi; state kosong.

### M3-11 Benchmark & tuning concurrency (S)
- [x] Jalankan `tools/bench` seluruh corpus di VPS ARM64 pada 2026-12-20; host memiliki 2 OCPU. Hasil image (20 operasi terukur dari 25) dan DOCX tersimpan di `docs/bench/2026-12-20-orchestration.json`, `docs/bench/2026-12-20-image-vps.md`, dan `docs/bench/2026-12-20-docx-vps.md`; peak per operasi tercatat di laporan.
- [x] Putuskan `HEAVY_SLOTS=1` dan `LIGHT_CONCURRENCY=2` secara konservatif; keputusan dicatat di ADR-0046.
- [x] Tidak ada OOM-kill pada skenario terburuk (PDF besar + DOCX bersamaan). Stress VPS ARM64 2026-12-20 menyelesaikan kedua job sebagai `COMPLETED`; worker `OOMKilled=false` dan `RestartCount=0`. Bukti tersimpan di `docs/bench/2026-12-20-stress.json` dan `docs/bench/2026-12-20-stress.md`.


---

## M4 — Hardening & kualitas (rilis v1.0)

**Tujuan:** siap dipakai harian. **Exit:** checklist `SECURITY.md` §6 tercentang; backup/restore teruji; e2e hijau.

### M4-01 Pembatasan akses jaringan (S)
- [x] Aplikasi hanya terjangkau lewat Tailscale/Cloudflare Access (atau IP allowlist); pilihan dicatat di `DECISIONS.md`. VPS 2026-12-21 memakai Tailscale-only: Caddy bind `100.103.3.116:80/443`, Nginx disabled, dan public HTTP/HTTPS timeout.
- [x] Header Caddy dikonfigurasi di `Caddyfile` (HSTS, `Referrer-Policy`, `frame-ancestors`, `Permissions-Policy`); diverifikasi runtime pada `/api/health` dan `/login` melalui Caddy: HSTS, `nosniff`, `no-referrer`, CSP `frame-ancestors 'none'`, `X-Frame-Options: DENY`, dan `Permissions-Policy` hadir.
- [x] Firewall Oracle Security List + `ufw` hanya membuka yang perlu. UFW VPS default deny dengan SSH `100.94.142.106/32` serta 80/443 hanya pada `tailscale0`. Ingress Security List VCN diverifikasi di OCI Console (2026-12-21): TCP 80/443 dari `0.0.0.0/0` dihapus; sisa rule TCP 22, ICMP, dan dua port service non-Berkasly (20128, 9119). Health Tailscale tetap OK setelah perubahan.

### M4-02 Audit keamanan (M)
- [x] Semua butir `SECURITY.md` §6 lulus dan terbukti. GitHub Actions run #24 pada `4fbdee4` meluluskan `quality` (termasuk Gitleaks, audit dependency, lint, typecheck, build, test, dan security tests) serta `e2e`; bukti runtime network, backup/restore, dan alert tetap berlaku. Verifikasi `durationMs` pasca-rollout adalah gate M4-04 terpisah.
- [x] `gitleaks` dan `pnpm audit` dikonfigurasi di CI. Run #24 pada commit `4fbdee4` meluluskan job `quality` dan `e2e`; langkah quality mencakup secret scan dan dependency audit. Tag `v1.0.0` menunjuk commit `4fbdee4`. Source deployment terisolasi tanpa `.env` juga lulus Gitleaks; `pnpm audit --audit-level high` sebelumnya tidak menemukan high/critical.
- [x] Test keamanan `TESTING.md` §4 dikonfigurasi otomatis di CI. Workflow menjalankan `pnpm test:security`; run #24 pada `4fbdee4` meluluskan job `quality`, termasuk security tests.

### M4-03 Backup & restore DB (S)
- [x] `backup-db.sh` terjadwal (systemd timer), retensi 7 hari. `berkasly-backup.timer` aktif; arsip terbaru `berkasly-20261222T030004Z.dump.gz` lulus `gzip -t` dan `pg_restore --list` pada 2026-12-22.
- [x] `restore-db.sh` diuji penuh di lingkungan bersih; langkah dicatat di `DEPLOYMENT.md`. Pada 2026-12-21, arsip pra-M4 dipulihkan lewat skrip ke PostgreSQL ephemeral di Compose terisolasi; dua migrasi awal dibaseline (sebelum `0003_user_settings_totp`), `migrate deploy` melaporkan tidak ada migrasi tertunda, dan data hasil restore terhitung 1 user, 4 file, 1 job. Project dan volume test dibersihkan.
- [x] Salinan terenkripsi di luar VPS (opsional, putuskan). (ADR-0049: opsional, default off; panduan `rclone` di DEPLOYMENT §6)

### M4-04 Observabilitas (M)
- [ ] Log metrik: panjang antrean, durasi job per operasi, jumlah gagal, peak RAM, ruang disk. Snapshot production pasca-rollout mencatat antrean heavy/light, gagal 24 jam/streak, disk, RSS, dan cgroup peak. Worker dengan persistensi `metrics.durationMs` dideploy 2026-12-22 14:28 UTC (image ARM64 `sha256:e96becfe70a3d65411402b8c8b128fb2d7941c949dc105d3ee9487a13eaf3a56`, healthy). Query sesudah rollout belum menemukan job sukses baru; tidak ada file input production saat pemeriksaan. Gate kini hanya menunggu job production nyata yang selesai setelah rollout dan mempunyai `finishedAt` serta `durationMs`; jangan buat data sintetis. Prosedur verifikasi ada di `DEPLOYMENT.md` §8.1.
- [x] Alert disk (`disk-alert.sh`) dan job gagal beruntun ke kanal pilihan (email/Telegram/Uptime Kuma). Relay produksi healthy pada 2026-12-22, terikat ke loopback host; relay langsung, worker bearer route, dan host disk-alert script masing-masing mengirim test yang dijawab `ok: true` oleh Telegram Bot API ke chat terkonfigurasi. Owner mengonfirmasi pesan relay, alert disk worker/host, dan worker route terlihat di chat Telegram. Worker tetap tanpa egress umum. Saat disk host mencapai 81% (threshold 80%), hanya BuildKit cache lama dipangkas (`docker builder prune --force --filter until=24h`): 37.17 GB direklamasi; disk turun ke 61%, images dan volumes tetap, service Berkasly healthy.
- [x] Panduan membaca log di `DEPLOYMENT.md`. (§8.1 log metrik + contoh `jq`, §8.2 alert)

### M4-05 E2E Playwright (M)
- [x] Alur: login → upload → DOCX→PDF → preview → download → pin → hapus. Playwright Chromium lulus pada stack Compose terisolasi `berkasly-m4-e2e` (2026-12-22).
- [x] Alur gambar (kompres + slider) dan PDF (merge). Kedua Playwright Chromium lulus pada stack Compose terisolasi yang sama (2026-12-22).
- [x] Berjalan di CI terhadap stack Compose profile `test`. GitHub Actions run #24 pada commit target/tag `4fbdee4` sukses: job `quality` dan `e2e` hijau; Playwright melaporkan 4 test utama dan 1 test accessibility lulus.

### M4-06 SSE progress (S, opsional)
- [x] `GET /api/jobs/:id/events` (SSE) menggantikan polling; fallback polling bila gagal. (`JobWorkspace` memakai `EventSource` dulu; route test meliputi stream/terminal/auth; runtime belum diverifikasi)
- [x] Koneksi dibersihkan saat job selesai/tab ditutup tanpa kebocoran listener. Klien menutup `EventSource`; `close()` server membersihkan timer dan melepas listener `request.signal` saat selesai normal maupun abort (route test).

### M4-07 Halaman Settings (M)
- [x] Atur retensi default, lihat sesi aktif, logout semua sesi lain, ganti password. Retensi output owner dipakai worker (termasuk preview; `null` fallback env), sesi kedaluwarsa difilter, dan sesi saat ini ditandai dari ID sesi terautentikasi; unit test untuk alur terkait.
- [x] TOTP 2FA opsional (QR + kode cadangan); login mewajibkan kode bila aktif. Playwright di stack terisolasi lulus enrollment/QR, penolakan password-only, login TOTP, dan disable via recovery code; migration `0003_user_settings_totp` dan web/worker image M4 aktif di production. Fitur opt-in dan belum diaktifkan pada akun owner.
- [x] Perubahan tercatat di `AuditEvent`. (`settings_retention_changed`, `sessions_revoked`, `password_changed`, `totp_*`, `login_failed` meta `totp_required`)

### M4-08 Keputusan ClamAV (S)
- [x] ADR: jalankan daemon, `clamscan` on-demand, atau tidak sama sekali — dengan ukuran RAM terukur. (ADR-0011 difinalkan: tidak diaktifkan; clamd ±990 MB idle / ±1.96 GB reload default vs anggaran ≤75% dari 11 GiB yang sudah terpakai ±7,3 GiB)
- [x] Bila diaktifkan, file terinfeksi harus menghasilkan `FORBIDDEN_CONTENT`, dihapus, dan tercatat. Tidak berlaku pada v1.0 karena ADR-0011 memutuskan ClamAV tidak aktif; perilaku ini masih berupa rencana, bukan implementasi.

### M4-09 Runbook & dokumen rilis (S)
- [x] `DEPLOYMENT.md` memuat prosedur update, rollback, dan runbook insiden umum (disk penuh, job macet, Gotenberg crash). (§7 Pembaruan + rollback, §8 operasi harian + log metrik/alert, §9 runbook insiden — ditulis sejak M3/M4-04, diverifikasi ulang M4-09)
- [x] Changelog v1.0 dan dokumen perilaku sinkron. Catatan koreksi implementasi M4 tercantum di `[Unreleased]`; kontrak sesi, retensi, dan recovery TOTP diperbarui di `API.md`, `DATABASE.md`, serta ADR-0053. Catatan historis v1.0 tetap menggambarkan rilis awal.
- [ ] Tag rilis `v1.0.0` ada dan objek GitHub Release dibuat dari tag. Tag dan `main` sama-sama menunjuk `4fbdee4`; halaman `/releases` masih kosong per 2026-12-22 dan `/releases/new` mengalihkan ke login. Verifikasi setelah penerbitan dengan `gh release view v1.0.0 --repo Rizky0606/berkasly` atau pastikan `v1.0.0` tampil di halaman Releases; keberadaan tag di halaman Tags saja tidak cukup. Gerbang tetap terbuka sampai release object terverifikasi.

### M4-10 Audit aksesibilitas (S)
- [x] `axe` tanpa isu WCAG A/AA, termasuk kontras, pada halaman login, beranda, settings, history, dan tool; navigasi keyboard diuji pada beranda desktop/mobile. Playwright Chromium terisolasi lulus 2026-12-22 (`a11y.spec.ts`).
- [x] Tema terang/gelap dan `prefers-reduced-motion` diuji; axe dan assertion transition 0s lulus pada test yang sama.

---

## M5 — Lanjutan (setiap item diawali ADR + benchmark ARM64)

### M5-01 Evaluasi Rust (S)
- [x] Benchmark Sharp vs kandidat Rust pada 10 foto nyata di VPS ARM64 (waktu, peak RSS, uji decode JPEG/PNG/WebP dan encode/round-trip); hasil dan provenance di `docs/bench/2026-12-22-rust-image.md`.
- [x] Keputusan tertulis di ADR-0057: pertahankan Sharp; benchmark tidak menunjukkan keuntungan Rust yang cukup untuk migrasi.

### M5-02 OCR → searchable PDF (L)
- [x] ADR-0058; image worker kandidat ARM64 memakai OCRmyPDF/Tesseract lokal, bahasa `ind` dan `eng` tersedia; adapter diuji pada input bilingual 3 halaman. Cgroup `memory.peak` 175,388 KiB (171,3 MiB) pada kandidat lengkap; detail/limit di `bench/2026-12-22-ocr.md`.
- [x] Operasi `pdf.ocr` memakai antrean `heavy`/semaphore worker bersama; test memastikan slot terpakai saat OCR berjalan dan kembali setelahnya. Batas efektif `min(MAX_PDF_PAGES, 50)` dibuktikan test.
- [x] PDF hasil smoke ARM64 lulus ekstraksi English + Indonesian dan pemeriksaan tiga halaman. `LOW_OCR_TEXT` memberi peringatan yang aman bila teks hasil ekstraksi sedikit; test OCR sparse-text memverifikasi warning, bukan diagnosis kualitas/akurasi scan.

### M5-03 PDF → DOCX/XLSX (L)
- [x] ADR engine; warning `FIDELITY_MAY_DIFFER` tersimpan dan ditampilkan. Kandidat, Python runtime, kontrak serta kewajiban warning dicatat di ADR-0059; persistensi dan tampilan diverifikasi lewat test worker/UI.
- [x] Preview hasil dan perbandingan sumber/hasil (jumlah halaman dan tabel/sheet). Pipeline preview dan metrik diverifikasi lewat test worker; tampilan kedua viewer, jumlah, dan warning diperiksa pada layar job.
- [x] Batas penggunaan resource diterapkan dan didokumentasikan. Batas halaman efektif `min(MAX_PDF_PAGES, 50)`, output 100 MiB, watchdog 10 menit, kelas `heavy`/semaphore diuji dan dicatat di `PROCESSING_ENGINES.md`.

### M5-04 PDF protect/unlock (M)
- [x] Protect: password pengguna dengan enkripsi AES-256 dan izin cetak/modifikasi/ekstraksi; unlock memakai password benar. Output diverifikasi dan preview tersedia.
- [x] Password transient di Redis (TTL 24 jam, dikonsumsi sekali), tidak disimpan di DB/opsi/respons/payload/log/argv; file QPDF privat mode `0600`. Retry ditolak; kehilangan secret gagal tertutup.

### M5-05 Watermark PDF (M)
- [x] Teks watermark (posisi, opasitas, rotasi) pada semua/rentang halaman.
- [x] Preview hasil worker tersedia sebelum download; jumlah halaman diverifikasi tetap sama.
- [x] Smoke test runtime pada worker image ARM64 terisolasi: job selesai dalam 1.157 dtk; output satu halaman lolos `qpdf --check`, memuat teks watermark, dan memiliki preview.

### M5-06 Format tambahan (S)
- [x] ODT/ODS/ODP/RTF → PDF mengikuti dukungan Gotenberg; AVIF opt-in dan hanya aktif setelah worker ARM64 berhasil encode serta decode. Uji runtime terisolasi pada ARM64 mengonversi semua format menjadi PDF satu halaman (PDF lolos `qpdf --check`, teks fixture terbaca); AVIF berhasil dikonversi ke WebP 2×2 dan output terdekode.
- [x] Matriks `PROCESSING_ENGINES.md` diperbarui.

### M5-07 HTML (file) → PDF (M)
- [x] Hanya file upload (tanpa URL); JavaScript dinonaktifkan; jaringan keluar diblokir untuk Chromium.
- [x] Sumber daya eksternal diabaikan; uji runtime Docker/ARM64 dengan HTML yang mencoba memuat `http://169.254.169.254`.
- Bukti runtime terisolasi: PDF memuat `STATIC_RENDER_CONTENT`, tidak memuat `JAVASCRIPT_EXECUTED_SENTINEL`; request metadata dicatat Gotenberg sebagai diblokir oleh Chromium deny-list, dan preview satu halaman tersedia.

### M5-08 PDF → TXT (S)
- [x] Ekstraksi teks PDF lewat Poppler `pdftotext`; opsi `preserveLayout` mempertahankan tata letak.
- [x] PDF scan/teks minim menghasilkan saran OCR (`OCR_SUGGESTED`); OCR tidak dijalankan otomatis.
- Bukti smoke test worker Docker ARM64 (2026-12-23, commit `41b0f8d`): adapter memproses PDF dua kolom dan mengekstrak kedua penanda dengan jarak kolom; PDF gambar-saja menghasilkan TXT valid tanpa karakter huruf/angka dan warning `OCR_SUGGESTED`. Kedua output memakai nama `.txt`; status lulus.

### M5-09 Input SVG (S)
- [x] Operasi khusus `image.svg_to_raster` menerima satu SVG maksimal 2 MiB dan hanya output PNG/WEBP; allowlist menolak SVG untuk `noop.copy`, ZIP, dan operasi lain.
- [x] XML ketat menolak malformed XML, DOCTYPE/entity kustom, dan merebuild geometri primitif; script, event, CSS, URL/referensi, `foreignObject`, filter, gradient, pattern, image, dan animasi diabaikan tanpa melewatkan sumber ke Sharp. SVG mentah tidak dipreview/disajikan.
- [x] Sisi output dibatasi 10.000 px dan total piksel mengikuti konfigurasi; worker memverifikasi ulang dimensi sebelum persistence.
- [ ] ARM64 build/runtime smoke dan benchmark belum dilakukan; local automated tests tidak menggantikan bukti ARM64.

---

## M6 — AI (opsional, setelah inti stabil)

### M6-01 Consent & abstraksi provider (M)
- [ ] Fitur nonaktif default; persetujuan per dokumen menampilkan provider dan teks yang akan dikirim.
- [ ] Kunci API di env; tidak pernah di-log; batas biaya/token per hari.
- [ ] Audit `AuditEvent` untuk setiap pengiriman ke provider.

### M6-02 Ringkasan dokumen (M)
- [ ] Ekstraksi teks (PDF/DOCX) → ringkasan; panjang dan gaya dapat dipilih.
- [ ] Menampilkan sumber potongan; peringatan bahwa hasil AI perlu diperiksa.

### M6-03 Tanya-jawab dokumen (L)
- [ ] Chunking + retrieval sederhana; jawaban menyertakan rujukan halaman.
- [ ] Sesi dan konteks dihapus bersama dokumen (retensi).

### M6-04 Terjemahan dokumen (M)
- [ ] Terjemahan teks hasil ekstraksi ke bahasa pilihan; layout tidak dijanjikan.
- [ ] Output sebagai TXT/DOCX/PDF sederhana dengan peringatan fidelity.

---

## Parkir (ide, belum dijadwalkan)

Video/audio converter · integrasi Google Drive/Dropbox · share link sementara · PWA installable · OCR gambar → teks · edit teks PDF · tanda tangan PDF · compare dua PDF · AI file assistant · penyimpanan S3/R2 · multi-user.

Pindahkan ke milestone hanya bila: ada kebutuhan nyata, tidak melanggar scope personal-use, dan muat di anggaran resource VPS.
