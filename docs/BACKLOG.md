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
- [ ] `docker compose up -d` menjalankan caddy, web, worker, postgres, redis, gotenberg; semua `healthy`.
- [ ] Image dibangun dan jalan di `linux/arm64` (diuji di VPS Oracle, bukan hanya lokal).
- [ ] Image worker menyertakan `gs`, `qpdf`, `pdftoppm`, `pdfinfo`, `heif-convert`, font umum; versi tercatat via `check-arm64.sh`.
- [ ] Hanya Caddy yang mem-publish port; postgres/redis/gotenberg tidak terjangkau dari luar (diverifikasi `ss -tlnp`).
- [ ] `mem_limit`/`cpus` per service; container non-root, `cap_drop: ALL`, `no-new-privileges` (S-09).
- [ ] `nproc` dan `free -h` VPS dicatat di `DEPLOYMENT.md`.

### M0-05 Autentikasi owner (M)
- [ ] `POST /api/auth/login|logout`, `GET /api/auth/me` sesuai `API.md`.
- [ ] Password argon2id; token sesi acak, DB menyimpan hash; cookie `HttpOnly; Secure; SameSite=Lax`.
- [ ] Rate limit 5 gagal/15 menit per IP dan akun → 429; respons gagal seragam.
- [ ] CSRF (token atau `Origin`) pada semua mutasi; `AuditEvent` untuk login sukses/gagal.
- [ ] Halaman login + guard di middleware; test: akses tanpa sesi → 401/redirect.

### M0-06 StorageDriver lokal (M)
- [ ] Interface dan implementasi lokal sesuai `CODE_STRUCTURE.md` §2.3.
- [ ] Menolak `..`, path absolut, dan symlink keluar root (unit test dengan input berbahaya, S-04).
- [ ] `put` menghitung SHA-256 dan menghentikan stream saat melebihi `maxBytes`.
- [ ] Mendukung baca dengan `Range`.

### M0-07 `safeExec` (S)
- [ ] `execFile`/`spawn` tanpa shell; argumen array; timeout; batas stdout/stderr (S-01).
- [ ] Timeout/abort membunuh seluruh grup proses; tidak ada proses yatim (test).
- [ ] Output engine mentah tidak pernah masuk pesan ke pengguna.

### M0-08 Deteksi magic bytes & allowlist (M)
- [ ] Deteksi: PDF, JPEG, PNG, WEBP, HEIC/HEIF, ZIP, DOCX/XLSX/PPTX (ZIP + isi `[Content_Types].xml`), TXT (UTF-8 valid).
- [ ] Allowlist per operasi; mismatch → `TYPE_MISMATCH`/`UNSUPPORTED_TYPE`.
- [ ] Test dengan fixture berbahaya (ekstensi menipu, EXE bernama `.pdf`).
- [ ] File 0 byte ditolak dengan pesan jelas.

### M0-09 Upload streaming API + Dropzone (M)
- [ ] `POST /api/files` memakai busboy; batas ukuran/jumlah ditegakkan saat streaming (A-05).
- [ ] Menyimpan `StoredFile(ORIGINAL)` dengan `expiresAt`; respons `FileDto`.
- [ ] UI: Dropzone (drag-drop + keyboard), progress per file, hapus file, validasi klien.
- [ ] Kasus: nama Unicode/300 karakter, koneksi putus saat upload (file parsial dibersihkan).
- [ ] Klien mengunggah per file sehingga batas body Caddy cukup `MAX_UPLOAD_MB` + margin.

### M0-10 Job service & antrean (M)
- [ ] Create/cancel/get/list job; antrean BullMQ `heavy` dan `light`.
- [ ] State machine sesuai `ARCHITECTURE.md` §5; transisi ilegal ditolak (unit test).
- [ ] Rekonsiliasi saat worker start: job `QUEUED` tanpa job BullMQ diantri ulang; `RUNNING` basi → `FAILED(TIMEOUT)`.
- [ ] Operasi `noop.copy` (hanya `NODE_ENV != production`) untuk menguji pipeline.

### M0-11 Worker pipeline (M)
- [ ] Alur `ARCHITECTURE.md`/`CODE_STRUCTURE.md` §2.4: workDir per job, adapter via registry, verifikasi, simpan output.
- [ ] `finally` selalu menghapus workDir (sukses, gagal, batal) — test untuk ketiga kasus (P-02).
- [ ] Semaphore `HEAVY_SLOTS` dan `AbortSignal` berfungsi (test concurrency 1).
- [ ] Error dipetakan ke `AppError`; pesan pengguna aman (tanpa path/stack).

### M0-12 Cleanup retensi (M)
- [ ] Cron tiap 10 menit: hapus file kedaluwarsa non-pinned, artefak job gagal > 1 jam, workDir yatim > 1 jam.
- [ ] File yang masih direferensikan job aktif tidak terhapus.
- [ ] Gagal hapus fisik → baris tetap (`deletedAt`) dan dicoba ulang.
- [ ] Test integrasi: setelah siklus, storage dan DB konsisten; metrik jumlah/volume terhapus di-log.

### M0-13 Health & logging operasional (S)
- [ ] `GET /api/health` ringan; `/api/health/deep` (DB, Redis, Gotenberg, ruang disk) hanya internal/terautentikasi.
- [ ] Healthcheck Compose memakai endpoint tersebut.
- [ ] Penolakan upload baru (`INSUFFICIENT_STORAGE`) saat sisa disk < ambang.

### M0-14 App shell UI (S)
- [ ] Layout (nav, kategori, tema terang/gelap), beranda dengan katalog kosong/placeholder.
- [ ] State loading/kosong/error untuk layout utama (U-02); `messages/id.ts` dibuat.
- [ ] Responsif di lebar 360 px; navigasi keyboard.

---

## M1 — Dokumen → PDF

**Tujuan:** alur utama end-to-end. **Exit:** DOCX 10 halaman → PDF ≤ 30 detik di VPS, preview + download berfungsi, test hijau, RAM tidak melewati batas container.

### M1-01 Adapter `doc.to_pdf` untuk DOCX via Gotenberg (M)
- [ ] Client Gotenberg dengan timeout, retry terbatas (P-08), dan semaphore heavy.
- [ ] Input DOCX valid → PDF valid (verifikasi P-03: `qpdf --check`, ≥ 1 halaman).
- [ ] DOCX terproteksi → `PASSWORD_PROTECTED`; rusak → `CORRUPT_FILE`; Gotenberg mati → `ENGINE_UNAVAILABLE` setelah retry.
- [ ] Unit + integration test dengan fixture nyata.

### M1-02 Dukungan XLSX, PPTX, TXT (M)
- [ ] XLSX dan PPTX → PDF; peringatan `FIDELITY_MAY_DIFFER` untuk sheet sangat lebar.
- [ ] TXT → PDF (Unicode/emoji tidak merusak; baris panjang dibungkus). Jika Gotenberg tidak menerima `.txt`, gunakan jalur HTML Chromium (JavaScript nonaktif).
- [ ] Daftar ekstensi yang diterima diverifikasi terhadap versi Gotenberg yang dipakai dan dicatat di `PROCESSING_ENGINES.md`.

### M1-03 Verifikasi PDF & thumbnail (S)
- [ ] Modul `verify/pdf.ts` (qpdf check + jumlah halaman + ukuran > 0).
- [ ] Thumbnail halaman 1 (`pdftoppm -r 60`) disimpan sebagai `PREVIEW`.
- [ ] Output yang tidak lolos → `OUTPUT_INVALID`, job `FAILED`.

### M1-04 Katalog & `ToolPage` generik (M)
- [ ] `catalog.ts` + `GET /api/tools`; halaman `/tools/[slug]` digerakkan katalog (U-01).
- [ ] Tool: `word-to-pdf`, `excel-to-pdf`, `powerpoint-to-pdf`, `text-to-pdf`.
- [ ] `OptionsForm` dari JSON Schema/Zod; batasan format dan ukuran terlihat sebelum proses (U-03).
- [ ] Beranda menampilkan tool dengan pencarian sederhana.

### M1-05 Result workspace `/jobs/[id]` (M)
- [ ] Polling status (1,5 dtk, backoff ke 5 dtk) dengan tahap: Memvalidasi → Memproses → Memeriksa hasil → Membuat preview.
- [ ] Menampilkan peringatan, ringkasan ukuran (awal → akhir), durasi.
- [ ] Gagal: pesan aman + saran; tombol Batalkan saat berjalan.
- [ ] `role="status"`/`aria-live`; state loading/error/sukses.

### M1-06 `PdfViewer` (PDF.js) (M)
- [ ] Navigasi halaman, zoom, thumbnail strip; lazy render.
- [ ] Berjalan dengan `isEvalSupported: false`; tidak mengeksekusi skrip PDF.
- [ ] Dokumen 100 halaman tetap responsif di mobile (batas halaman yang dimuat).

### M1-07 Endpoint download & preview (M)
- [ ] `GET /api/files/:id/download|preview` terautentikasi, streaming, dukung `Range`.
- [ ] Header: `nosniff`, `Content-Disposition` (nama aman, UTF-8), CSP sandbox untuk preview (S-05).
- [ ] File orang lain/kedaluwarsa/dihapus → 404; test keamanan di `TESTING.md` §4.

### M1-08 Multi-file dalam satu job + ZIP semua hasil (M)
- [ ] Operasi per-file memproses N input berurutan → N output; kegagalan satu file menjadi peringatan `FILE_FAILED` (nama + kode), job `FAILED` hanya bila semua gagal (P-13).
- [ ] `GET /api/jobs/:id/archive` men-stream ZIP semua output dengan nama unik.
- [ ] UI: daftar hasil per file dengan status masing-masing.

### M1-09 Font & baseline fidelity (S)
- [ ] Font umum terpasang (Carlito, Liberation, DejaVu); mekanisme menambah font kustom lewat volume terdokumentasi.
- [ ] Fixture DOCX ber-font Calibri/Arial/Times menghasilkan PDF dengan font tertanam/subtitusi metrik-kompatibel.
- [ ] Baseline benchmark durasi/RAM DOCX 1, 10, 50 halaman dicatat di `docs/bench/`.

### M1-10 Kasus tepi & pesan error (S)
- [ ] File 0 byte, nama sangat panjang/Unicode, timeout, cancel saat RUNNING — semua berakhir bersih (workDir kosong, proses mati).
- [ ] Semua kode error punya pesan Indonesia di `messages/id.ts`.
- [ ] Test regresi untuk setiap bug yang ditemukan.

---

## M2 — Alat gambar

**Tujuan:** pengolahan gambar lengkap dengan perbandingan visual. **Exit:** semua tool gambar lolos corpus; 12 MP → WEBP ≤ 5 detik; RAM stabil pada batch 10 gambar.

### M2-01 `image.convert` (M)
- [ ] JPEG/PNG/WEBP ↔ satu sama lain; kualitas opsional.
- [ ] Rotasi EXIF diterapkan; PNG transparan ke JPEG memakai latar putih dan memberi peringatan.
- [ ] Gambar > `MAX_IMAGE_MEGAPIXELS` → `IMAGE_TOO_LARGE`; GIF animasi ditolak jelas (atau hanya frame pertama dengan peringatan — putuskan, catat).
- [ ] Verifikasi `verify/image.ts` (metadata terbaca, dimensi > 0, format sesuai).

### M2-02 `image.resize` (M)
- [ ] Mode dimensi (px) dan persentase; opsi pertahankan rasio; `fit` inside/cover.
- [ ] Tidak pernah memperbesar melebihi batas piksel; peringatan bila upscale.
- [ ] UI: input dimensi dengan pratinjau ukuran hasil.

### M2-03 `image.compress` + ringkasan ukuran (M)
- [ ] Opsi kualitas (JPEG mozjpeg, WEBP, PNG palet/lossless) dan format keluaran.
- [ ] `SizeSummary` menampilkan awal → akhir, persen penghematan.
- [ ] Bila hasil ≥ asli → kembalikan asli + `NO_SIZE_REDUCTION` (P-09).

### M2-04 `ImageViewer` & `BeforeAfterSlider` (M)
- [ ] Zoom/pan (mouse dan sentuh); slider dapat dioperasikan keyboard (panah), label "Asli"/"Hasil".
- [ ] Menampilkan dimensi dan format kedua versi; alternatif teks tersedia.
- [ ] Gambar besar dimuat sebagai preview ter-downscale, bukan file penuh.

### M2-05 `image.strip_metadata` (S)
- [ ] EXIF/GPS/IPTC dibuang; rotasi EXIF diterapkan sebelum dibuang (P-12).
- [ ] Test: `exiftool`/pembaca metadata pada output tidak menemukan GPS.
- [ ] Format yang tidak bisa dibersihkan → peringatan `METADATA_NOT_REMOVED`.

### M2-06 HEIC → JPG/WEBP via libheif (M)
- [ ] `heif-convert` dipanggil lewat `safeExec`; hasil sementara dilanjutkan ke Sharp.
- [ ] Orientasi benar; foto iPhone nyata (fixture) menghasilkan JPG valid.
- [ ] Berjalan di ARM64 (diuji di VPS); jika HEIC tidak tersedia, tool disembunyikan dari katalog dengan alasan jelas.

### M2-07 `image.to_pdf` (M)
- [ ] ADR di `DECISIONS.md`: `pdf-lib` vs alternatif (kualitas, memori, ukuran).
- [ ] Satu atau banyak gambar → PDF, satu halaman per gambar, urutan sesuai pilihan pengguna.
- [ ] Opsi ukuran halaman (A4/Letter/sesuai gambar) dan margin; verifikasi PDF.

### M2-08 Batch & tuning memori (S)
- [ ] Batch 10 gambar 12 MP selesai tanpa melewati `mem_limit` worker.
- [ ] `sharp.concurrency`/`cache` disetel dari benchmark dan dicatat.
- [ ] Progress per file pada batch.

### M2-09 Benchmark gambar (S)
- [ ] `tools/bench` mencakup semua operasi gambar; hasil di `docs/bench/`.
- [ ] Baseline `baseline.json` diperbarui.

---

## M3 — PDF & kompresi

**Tujuan:** cakupan MVP lengkap. **Exit:** semua fitur MVP di `PRD.md` §3 berfungsi; kompres PDF 20 MB ≤ 60 detik; kompres-ke-ukuran-target teruji untuk target mudah/sulit/mustahil.

### M3-01 `pdf.compress` (Ghostscript) (M)
- [ ] Preset Extreme/Recommended/High dan Custom (dpi 50–300) sesuai `PROCESSING_ENGINES.md` §3.3.
- [ ] Hasil ≥ asli → kembalikan asli + `NO_SIZE_REDUCTION`; jumlah halaman output = input.
- [ ] PDF terenkripsi → `PASSWORD_PROTECTED`; timeout 180 dtk menghentikan proses bersih.
- [ ] UI: pilihan preset dengan deskripsi dampak kualitas; ringkasan ukuran.

### M3-02 `compress.target_size` untuk gambar (M)
- [ ] Algoritma §4 `PROCESSING_ENGINES.md` (binary search kualitas → kecilkan dimensi), maks 8 iterasi.
- [ ] Target tercapai → hasil dengan kualitas tertinggi yang memenuhi target.
- [ ] Target mustahil → hasil terkecil + `TARGET_NOT_REACHED` dengan ukuran akhir.
- [ ] PNG: saran konversi ke WEBP/JPG di UI; unit test dengan adapter palsu + fixture nyata.

### M3-03 `compress.target_size` untuk PDF (M)
- [ ] Urutan preset → Custom dpi turun; berhenti di hasil pertama yang memenuhi.
- [ ] Peringatan `TARGET_NOT_REACHED` bila tidak mungkin (mis. PDF teks vektor).
- [ ] `metrics.attempts/strategy` ditampilkan ringkas di UI.
- [ ] Preset tombol cepat target: 100 KB, 200 KB, 500 KB, 1 MB, 2 MB, kustom.

### M3-04 `pdf.merge` + pengurutan file (M)
- [ ] 2–10 PDF digabung sesuai urutan pengguna; urutan dapat diubah (drag/tombol naik-turun).
- [ ] PDF rusak/terproteksi dalam daftar → pesan menyebut file mana.
- [ ] Jumlah halaman total ≤ `MAX_PDF_PAGES`; verifikasi jumlah halaman = jumlah input.

### M3-05 `pdf.split` (M)
- [ ] Mode: rentang (`1-3,7`), setiap N halaman, setiap halaman.
- [ ] Validasi rentang di aplikasi (angka positif, ≤ halaman) sebelum QPDF; input tak valid → `VALIDATION_FAILED`.
- [ ] Banyak output dikemas ZIP; nama berurutan (`nama-001.pdf`).

### M3-06 `pdf.extract_pages` & `pdf.rotate` (M)
- [ ] Extract rentang halaman → satu PDF; Rotate 90/180/270 untuk semua/rentang halaman.
- [ ] Verifikasi jumlah halaman dan rotasi hasil (cek dengan `pdfinfo`).
- [ ] Preview thumbnail menunjukkan hasil.

### M3-07 `pdf.reorder` + `PageOrderEditor` (L)
- [ ] Thumbnail halaman (server-side atau PDF.js) dengan drag-drop dan tombol keyboard untuk urut/hapus/rotasi.
- [ ] Menghasilkan satu job `pdf.reorder` dengan `order` valid; dokumen 100 halaman tetap responsif.
- [ ] Dapat dioperasikan keyboard; state loading thumbnail.

### M3-08 `pdf.to_images` (M)
- [ ] PNG/JPEG, dpi 72–300 (default 150), rentang halaman opsional; hasil ZIP.
- [ ] Batas halaman × dpi dijaga agar RAM/disk aman (`LIMIT`); melebihi → `TOO_MANY_PAGES`/pesan jelas.
- [ ] Preview grid hasil.

### M3-09 `archive.zip_create` & `zip_extract` (M)
- [ ] Create: stream, nama entri disanitasi, duplikat diberi akhiran.
- [ ] Extract: tolak `..`/absolut/symlink; batas entri, rasio, total ukuran (S-12); tidak menulis di luar workDir (test traversal & zip bomb).
- [ ] Hasil ekstraksi disimpan sebagai output individual dengan retensi normal.

### M3-10 Riwayat (`/history`), pin, hapus (M)
- [ ] Daftar job dengan filter status/operasi; paginasi cursor.
- [ ] Pin/unpin (`expiresAt` null/diatur ulang); hapus file/job (termasuk massal).
- [ ] Indikator sisa waktu retensi; state kosong.

### M3-11 Benchmark & tuning concurrency (S)
- [ ] Jalankan `tools/bench` seluruh corpus di VPS; catat OCPU, peak RAM per operasi.
- [ ] Putuskan `HEAVY_SLOTS` dan concurrency `light`; catat di `DECISIONS.md`.
- [ ] Tidak ada OOM-kill pada skenario terburuk (PDF besar + DOCX bersamaan).

---

## M4 — Hardening & kualitas (rilis v1.0)

**Tujuan:** siap dipakai harian. **Exit:** checklist `SECURITY.md` §6 tercentang; backup/restore teruji; e2e hijau.

### M4-01 Pembatasan akses jaringan (S)
- [ ] Aplikasi hanya terjangkau lewat Tailscale/Cloudflare Access (atau IP allowlist); pilihan dicatat di `DECISIONS.md`.
- [ ] Header Caddy lengkap (HSTS, `Referrer-Policy`, `frame-ancestors`, `Permissions-Policy`).
- [ ] Firewall Oracle Security List + `ufw` hanya membuka yang perlu.

### M4-02 Audit keamanan (M)
- [ ] Semua butir `SECURITY.md` §6 lulus dan terbukti (tangkapan perintah/hasil di catatan).
- [ ] `gitleaks` dan `pnpm audit` berjalan di CI.
- [ ] Test keamanan `TESTING.md` §4 otomatis di CI.

### M4-03 Backup & restore DB (S)
- [ ] `backup-db.sh` terjadwal (cron/systemd timer), retensi 7 hari.
- [ ] `restore-db.sh` diuji penuh di lingkungan bersih; langkah dicatat di `DEPLOYMENT.md`.
- [ ] Salinan terenkripsi di luar VPS (opsional, putuskan).

### M4-04 Observabilitas (M)
- [ ] Log metrik: panjang antrean, durasi job per operasi, jumlah gagal, peak RAM, ruang disk.
- [ ] Alert disk (`disk-alert.sh`) dan job gagal beruntun ke kanal pilihan (email/Telegram/Uptime Kuma).
- [ ] Panduan membaca log di `DEPLOYMENT.md`.

### M4-05 E2E Playwright (M)
- [ ] Alur: login → upload → DOCX→PDF → preview → download → pin → hapus.
- [ ] Alur gambar (kompres + slider) dan PDF (merge).
- [ ] Berjalan di CI terhadap stack Compose profile `test`.

### M4-06 SSE progress (S, opsional)
- [ ] `GET /api/jobs/:id/events` (SSE) menggantikan polling; fallback polling bila gagal.
- [ ] Koneksi dibersihkan saat job selesai/tab ditutup; tidak membocorkan listener.

### M4-07 Halaman Settings (M)
- [ ] Atur retensi default (dalam batas), lihat sesi aktif, logout semua sesi, ganti password.
- [ ] TOTP 2FA opsional (QR + kode cadangan); login mewajibkan kode bila aktif.
- [ ] Perubahan tercatat di `AuditEvent`.

### M4-08 Keputusan ClamAV (S)
- [ ] ADR: jalankan daemon, `clamscan` on-demand, atau tidak sama sekali — dengan ukuran RAM terukur.
- [ ] Bila diaktifkan: file terinfeksi → `FORBIDDEN_CONTENT`, dihapus, tercatat.

### M4-09 Runbook & dokumen rilis (S)
- [ ] `DEPLOYMENT.md` memuat prosedur update, rollback, dan runbook insiden umum (disk penuh, job macet, Gotenberg crash).
- [ ] Changelog v1.0; semua dokumen sesuai perilaku aktual (Dok-01).
- [ ] Tag rilis `v1.0.0`.

### M4-10 Audit aksesibilitas (S)
- [ ] `axe`/Lighthouse tanpa isu kritis pada halaman utama; navigasi keyboard penuh.
- [ ] Kontras AA di tema terang dan gelap; `prefers-reduced-motion` dihormati.

---

## M5 — Lanjutan (setiap item diawali ADR + benchmark ARM64)

### M5-01 Evaluasi Rust (S)
- [ ] Benchmark Sharp vs kandidat Rust pada batch gambar nyata (waktu, RAM, dukungan codec).
- [ ] Keputusan tertulis di `DECISIONS.md`; hanya lanjut bila keuntungan terukur signifikan.

### M5-02 OCR → searchable PDF (L)
- [ ] ADR: OCRmyPDF/Tesseract (bahasa `ind`, `eng`) berjalan di ARM64; RAM terukur.
- [ ] Antrean heavy memakai semaphore yang sama; batas halaman OCR.
- [ ] Hasil PDF dapat dicari teksnya (uji ekstraksi teks); peringatan kualitas pada scan buruk.

### M5-03 PDF → DOCX/XLSX (L)
- [ ] ADR engine; peringatan `FIDELITY_MAY_DIFFER` selalu tampil.
- [ ] Preview hasil dan perbandingan dengan sumber (jumlah halaman/tabel).
- [ ] Batas penggunaan resource terdokumentasi.

### M5-04 PDF protect/unlock (M)
- [ ] Protect: password pengguna (+ izin dasar) via QPDF; Unlock: hanya bila pengguna memberikan password yang benar.
- [ ] Password tidak pernah di-log atau disimpan di DB/opsi job tersimpan (redact).

### M5-05 Watermark PDF (M)
- [ ] Teks watermark (posisi, opasitas, rotasi) pada semua/rentang halaman.
- [ ] Preview sebelum final; verifikasi jumlah halaman.

### M5-06 Format tambahan (S)
- [ ] ODT/ODS/ODP/RTF → PDF mengikuti dukungan Gotenberg; AVIF konversi/baca-tulis bila codec tersedia di ARM64.
- [ ] Matriks `PROCESSING_ENGINES.md` diperbarui.

### M5-07 HTML (file) → PDF (M)
- [ ] Hanya file upload (tanpa URL); JavaScript dinonaktifkan; jaringan keluar diblokir untuk Chromium.
- [ ] Sumber daya eksternal diabaikan; test dengan HTML yang mencoba memuat `http://169.254.169.254`.

### M5-08 PDF → TXT (S)
- [ ] Ekstraksi teks (Poppler `pdftotext`) dengan opsi mempertahankan layout; PDF scan → saran OCR.

### M5-09 Input SVG (S)
- [ ] SVG hanya di-raster ke PNG/WEBP di worker; script/eksternal diabaikan; tidak pernah disajikan mentah (S-06).
- [ ] Batas dimensi hasil raster.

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
