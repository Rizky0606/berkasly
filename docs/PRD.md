# PRD — Berkasly

**Status:** Draft v1 · **Pemilik:** Rizky · **Mode:** personal self-hosted · **Terakhir diperbarui:** 2026-12-19

## 1. Latar belakang dan tujuan

Pekerjaan sehari-hari sering membutuhkan konversi dan pengecilan file (Word→PDF, foto→WEBP, PDF besar→di bawah batas upload portal).
Layanan online gratis memaksa upload file ke pihak ketiga, penuh iklan, dan membatasi ukuran.
Berkasly adalah satu aplikasi privat yang menjalankan semuanya di server sendiri.

**Tujuan**

1. Menyelesaikan tugas file harian dalam satu alur: upload → pilih tool → proses → preview → download.
2. File tidak keluar dari server milik sendiri (kecuali fitur AI opsional di fase akhir, dengan persetujuan eksplisit).
3. Hasil bisa diperiksa sebelum diunduh.
4. Ringan dan stabil di VPS ARM64 12 GB.

**Bukan tujuan (non-goals)**

- SaaS publik, multi-user, billing, public API.
- Editor dokumen di browser.
- Video/audio converter (sampai inti stabil).
- Menjamin hasil PDF→Word/Excel identik dengan sumber.
- Local LLM di VPS.

## 2. Pengguna dan skenario

**Persona tunggal:** owner (developer mandiri, pengguna harian di desktop dan mobile).

| # | Skenario | Hasil yang diharapkan |
|---|---|---|
| S1 | Mengubah laporan DOCX menjadi PDF untuk dikirim | PDF dengan layout dan font setia, preview sebelum download |
| S2 | Mengecilkan scan PDF agar < 500 KB untuk portal pendaftaran | PDF ≤ target, kualitas masih terbaca, peringatan jika target tak tercapai |
| S3 | Mengonversi 30 foto ke WEBP dan mengecilkan dimensinya | Batch selesai, ZIP hasil, ringkasan penghematan |
| S4 | Menggabungkan beberapa PDF lalu memutar/menghapus halaman tertentu | PDF baru dengan urutan sesuai pilihan |
| S5 | Foto HEIC dari iPhone dijadikan JPG | JPG valid dengan orientasi benar |
| S6 | Melihat kembali hasil kemarin | Riwayat 24 jam, bisa di-pin agar tidak terhapus |

## 3. Ruang lingkup fungsional

Status: **MVP** (M0–M4), **Next** (M5), **Optional** (M6). Detail dan acceptance criteria per fitur ada di `BACKLOG.md`.

### 3.1 Dokumen

| Fitur | Status | Catatan |
|---|---|---|
| DOCX/XLSX/PPTX → PDF | MVP | Gotenberg/LibreOffice; font umum terpasang |
| TXT → PDF | MVP | Template dasar monospace/proporsional |
| ODT/ODS/ODP/RTF → PDF | Next | Mengikuti dukungan LibreOffice |
| HTML (file) → PDF | Next | Hanya file upload; URL ditunda (risiko SSRF) |
| PDF → TXT | Next | Ekstraksi teks |
| PDF → DOCX/XLSX | Next | Dengan peringatan fidelity |

### 3.2 Gambar

| Fitur | Status | Catatan |
|---|---|---|
| Konversi JPG/PNG/WEBP | MVP | Sharp |
| Resize (dimensi/persentase) | MVP | Mempertahankan rasio default |
| Kompres gambar (kualitas) | MVP | Perbandingan sebelum/sesudah |
| Hapus metadata (EXIF) | MVP | Terapkan rotasi EXIF sebelum dihapus |
| HEIC → JPG/WEBP | MVP | libheif CLI (Sharp prebuilt tidak membaca HEVC) |
| Gambar → PDF | MVP | Satu atau banyak gambar |
| AVIF | Next | Cek dukungan codec di ARM64 |
| SVG input | Next | Hanya di-raster ke PNG/WEBP, tidak pernah disajikan mentah |

### 3.3 PDF

| Fitur | Status |
|---|---|
| Kompres PDF (preset Extreme/Recommended/High + custom) | MVP |
| Merge, Split, Rotate, Extract halaman, Reorder | MVP |
| PDF → gambar (PNG/JPG, per halaman, ZIP) | MVP |
| OCR → searchable PDF | Next |
| Protect/Unlock, Watermark | Next |

### 3.4 Kompresi

| Fitur | Status | Catatan |
|---|---|---|
| **Kompres ke ukuran target** (gambar & PDF) | MVP | Loop terbatas, hasil terbaik + peringatan |
| Buat/ekstrak ZIP | MVP | Batas rasio dan ukuran untuk cegah zip bomb |

### 3.5 Pengalaman umum

- Upload drag-and-drop, multi-file terbatas, validasi di klien dan server.
- Progress job dan status yang jelas; batalkan job.
- Preview PDF (PDF.js) dan gambar; **compare slider** untuk gambar; kartu "ukuran awal → akhir (−x%)".
- Download tunggal atau ZIP semua hasil.
- Riwayat dengan retensi default 24 jam, opsi **pin**.
- Responsif desktop dan mobile.

### 3.6 Opsional (setelah inti stabil)

AI ringkasan/tanya-jawab/terjemahan lewat provider eksternal dengan persetujuan per dokumen. Lihat M6.

## 4. Kebutuhan non-fungsional

| Area | Kebutuhan |
|---|---|
| Keamanan | Single-owner auth, validasi magic bytes, storage privat, sandbox container, rate limit login. Lihat `SECURITY.md` |
| Privasi | Tidak ada telemetry pihak ketiga; log tanpa isi file; retensi otomatis |
| Keandalan | Job idempotent, retry terbatas, cleanup menjamin tidak ada sisa temp, output diverifikasi |
| Performa (target awal, diukur di VPS asli) | DOCX 10 hlm → PDF ≤ 30 dtk; gambar 12 MP → WEBP ≤ 5 dtk; kompres PDF 20 MB ≤ 60 dtk |
| Resource | Idle ≤ ~4 GB RAM; lonjakan job berat tidak OOM; concurrency berat = 1 |
| Kompatibilitas | Chrome/Edge/Firefox/Safari terbaru; mobile responsif |
| Aksesibilitas | Navigasi keyboard, label form, kontras WCAG AA, status via teks (bukan warna saja) |
| Observabilitas | Log terstruktur, metrik antrean/durasi, health endpoint, alert disk |
| Portabilitas | Semua service tersedia `linux/arm64`; `StorageDriver` dapat diganti ke S3/R2 |

## 5. Batas dan limit awal

| Parameter | Default | Env |
|---|---:|---|
| Ukuran file maks | 100 MB | `MAX_UPLOAD_MB` |
| File per batch | 10 | `MAX_BATCH_FILES` |
| Halaman PDF maks | 500 | `MAX_PDF_PAGES` |
| Piksel gambar maks | 100 MP | `MAX_IMAGE_MEGAPIXELS` |
| Retensi output | 24 jam | `OUTPUT_TTL_HOURS` |
| Retensi upload asli | 24 jam | `UPLOAD_TTL_HOURS` |
| Rasio ekstraksi ZIP maks | 100× / 1 GB total | `ZIP_MAX_RATIO`, `ZIP_MAX_TOTAL_MB` |

Semua angka adalah titik awal dan disetel setelah benchmark di VPS.

## 6. Metrik keberhasilan

- ≥ 95% job MVP `COMPLETED` pada sample corpus.
- 0 temp file tersisa setelah siklus cleanup (dicek otomatis).
- Peak RAM saat job berat tidak melewati 80% batas container.
- Satu alur utama (DOCX→PDF dengan preview) dapat dilakukan < 30 detik oleh pengguna baru.
- Aplikasi dipakai nyata oleh owner minimal mingguan dalam sebulan setelah M3.

## 7. Risiko dan asumsi

| Risiko/asumsi | Mitigasi |
|---|---|
| Layout DOCX→PDF berbeda karena font tidak ada | Pasang Carlito/Liberation; dokumentasikan font kustom |
| OOM saat LibreOffice/Ghostscript | Concurrency berat 1, `mem_limit`, batas halaman/ukuran |
| Kompresi PDF membuat file lebih besar | Kembalikan file asli + beri tahu |
| Akses publik ke app privat | Tailscale/Cloudflare Access + login + rate limit |
| File berbahaya | Validasi, sandbox, non-root, tanpa shell, scan opsional |
| Lisensi (Ghostscript AGPL, dll.) | Penggunaan pribadi; audit ulang bila dibagikan |
| Jumlah OCPU belum diketahui | Cek `nproc` di VPS; setel concurrency dari hasil benchmark |

## 8. Rilis dan milestone

| Milestone | Isi | Hasil bisa dipakai |
|---|---|---|
| M0 | Fondasi: repo, Compose ARM64, auth, upload, job, cleanup | Upload & job dummy |
| M1 | Dokumen → PDF + preview + download | DOCX→PDF end-to-end |
| M2 | Alat gambar | Konversi, resize, kompres gambar |
| M3 | Kompres PDF, ukuran target, PDF tools, ZIP | Cakupan MVP lengkap |
| M4 | Hardening, backup, observabilitas, e2e | Siap dipakai harian |
| M5 | OCR, PDF→Office, protect/watermark, HTML→PDF | Fitur lanjutan |
| M6 | AI opsional | Ringkasan/Q&A |

## 9. Pertanyaan terbuka

1. Jumlah OCPU VPS aktual? (menentukan concurrency)
2. Akses via Tailscale, Cloudflare Access, atau IP allowlist?
3. Perlu PWA/installable di mobile?
4. Perlu fitur "share link" sementara? (default: tidak)
5. Nama final dan domain.
