# PROCESSING ENGINES

Sumber kebenaran untuk format yang didukung, engine, limit, dan perilaku tiap operasi.
Angka limit/timeout adalah **titik awal**; ubah berdasarkan benchmark (`tools/bench`) dan catat di `DECISIONS.md`.

## 1. Matriks operasi

| Operasi | Input (MIME terdeteksi) | Output | Engine | Kelas | Timeout |
|---|---|---|---|---|---:|
| `doc.to_pdf` | DOCX, XLSX, PPTX, (ODT/ODS/ODP/RTF di M5), TXT | PDF | Gotenberg (LibreOffice) | heavy | 120 dtk |
| `image.convert` | JPEG, PNG, WEBP, HEIC/HEIF (+AVIF di M5) | JPEG, PNG, WEBP | Sharp; HEIC via libheif CLI | light | 60 dtk |
| `image.resize` | JPEG, PNG, WEBP, HEIC | format sama/dipilih | Sharp | light | 60 dtk |
| `image.compress` | JPEG, PNG, WEBP | format sama/dipilih | Sharp | light | 60 dtk |
| `image.strip_metadata` | JPEG, PNG, WEBP, HEIC | format sama | Sharp | light | 30 dtk |
| `image.to_pdf` | JPEG, PNG, WEBP | PDF (1 halaman/gambar) | Sharp (normalisasi) + QPDF/ pdf-lib* | light | 60 dtk |
| `pdf.compress` | PDF | PDF | Ghostscript | heavy | 180 dtk |
| `pdf.merge` | PDF ×2..N | PDF | QPDF | light | 60 dtk |
| `pdf.split` | PDF | PDF ×N (atau ZIP) | QPDF | light | 60 dtk |
| `pdf.rotate` | PDF | PDF | QPDF | light | 30 dtk |
| `pdf.extract_pages` | PDF | PDF | QPDF | light | 30 dtk |
| `pdf.reorder` | PDF | PDF | QPDF | light | 30 dtk |
| `pdf.to_images` | PDF | PNG/JPG ×N (ZIP) | Poppler `pdftoppm` | light | 120 dtk |
| `compress.target_size` | JPEG, PNG, WEBP, PDF | sama | loop di atas Sharp/Ghostscript | heavy (PDF) / light (gambar) | 240 dtk |
| `archive.zip_create` | file apa pun yang valid | ZIP | `archiver`/`yazl` (stream) | light | 120 dtk |
| `archive.zip_extract` | ZIP | file-file (disimpan sebagai output) | `yauzl` + pemeriksaan keamanan | light | 120 dtk |

\* Untuk `image.to_pdf`, bandingkan `pdf-lib` (embed JPEG/PNG tanpa re-encode) vs Sharp→PDF via LibreOffice; pilih lewat ADR di M2. Default: `pdf-lib`.

## 2. Limit (dari `config.ts`)

| Limit | Default | Berlaku untuk |
|---|---:|---|
| `MAX_UPLOAD_MB` | 100 | semua upload |
| `MAX_BATCH_FILES` | 10 | file per job |
| `MAX_PDF_PAGES` | 500 | semua operasi PDF |
| `MAX_IMAGE_MEGAPIXELS` | 100 | gambar (set `limitInputPixels` Sharp) |
| `ZIP_MAX_ENTRIES` | 1000 | ekstraksi ZIP |
| `ZIP_MAX_RATIO` | 100 | rasio total-uncompressed / compressed |
| `ZIP_MAX_TOTAL_MB` | 1024 | total ukuran terekstrak |

## 3. Detail per engine

### 3.1 Gotenberg (LibreOffice)
- Endpoint: `POST /forms/libreoffice/convert` (multipart), 1 request pada satu waktu (semaphore heavy).
- Dukungan format dan flag bergantung versi Gotenberg: **verifikasi** daftar ekstensi pada versi yang dipakai. Jika `.txt` tidak diterima, bungkus teks ke HTML sederhana dan gunakan rute Chromium (`/forms/chromium/convert/html`).
- Font: image worker/Gotenberg harus memiliki font umum (Carlito ≈ Calibri, Liberation ≈ Arial/Times/Courier, DejaVu). Font kustom dimasukkan ke volume font dan diuji dengan fixture.
- Pesan umum: dokumen terproteksi password → `PASSWORD_PROTECTED`; kegagalan konversi → `ENGINE_FAILED` (detail hanya di log).
- Excel: periksa print area/orientasi; sheet sangat lebar dapat terpotong → tampilkan catatan di UI (`FIDELITY_MAY_DIFFER`).

### 3.2 Sharp / libvips
- `sharp(input, { limitInputPixels, failOn: 'error' })`; pipeline `.rotate()` (terapkan EXIF orientation) sebelum resize/strip.
- Kompres: JPEG `mozjpeg: true`, quality default 80; WEBP quality 80; PNG `palette: true` + `compressionLevel: 9` bila diminta (lossy quantization), jika tidak lossless.
- Strip metadata: default Sharp membuang metadata; untuk mempertahankan gunakan `.keepMetadata()` (nama API bisa berbeda antarversi — cek dokumentasi versi terpasang).
- Concurrency libvips: set `sharp.concurrency(2)` dan `sharp.cache({ memory: 100 })` agar tidak menghabiskan RAM.
- **HEIC**: biner prebuilt Sharp umumnya **tidak** menyertakan decoder HEVC. Gunakan `heif-convert` (paket `libheif-examples`) → JPEG/PNG sementara → lanjut Sharp. Verifikasi paket tersedia di ARM64 pada image worker.

### 3.3 Ghostscript (kompres PDF)
Perintah dasar (via `safeExec`, tanpa shell):

```text
gs -sDEVICE=pdfwrite -dCompatibilityLevel=1.4 -dPDFSETTINGS=<preset>
   -dNOPAUSE -dBATCH -dQUIET -dSAFER
   -sOutputFile=<out.pdf> <in.pdf>
```

| Preset UI | `-dPDFSETTINGS` | Perilaku |
|---|---|---|
| Extreme | `/screen` | ~72 dpi; file paling kecil, kualitas turun terlihat |
| Recommended (default) | `/ebook` | ~150 dpi; seimbang |
| High Quality | `/printer` | ~300 dpi; penghematan kecil |
| Custom | `/default` + `-dColorImageResolution=N -dGrayImageResolution=N -dMonoImageResolution=N -dDownsample*Images=true` | N = 50–300 |

- Setelah selesai: jika `out.size >= in.size` → kembalikan file asli, peringatan `NO_SIZE_REDUCTION`.
- PDF terenkripsi → `PASSWORD_PROTECTED`. Jangan menghapus elemen (bookmark/metadata) diam-diam; dokumentasikan bahwa Ghostscript dapat menyederhanakan struktur dan form interaktif.
- Verifikasi: `qpdf --check` + jumlah halaman sama dengan input.

### 3.4 QPDF
- Merge: `qpdf --empty --pages a.pdf b.pdf -- out.pdf`
- Extract/split rentang: `qpdf in.pdf --pages . 1-3,7 -- out.pdf`
- Rotate: `qpdf in.pdf --rotate=+90:2-4 -- out.pdf`
- Reorder: `qpdf in.pdf --pages . 3,1,2,4-z -- out.pdf`
- Halaman: `qpdf --show-npages in.pdf`; validasi: `qpdf --check in.pdf`.
- Validasi rentang halaman di sisi aplikasi sebelum memanggil QPDF (angka positif, ≤ jumlah halaman, tidak ada karakter lain).

### 3.5 Poppler
- `pdftoppm -r <dpi> -png|-jpeg [-f N -l M] in.pdf prefix` (dpi 72–300, default 150); batasi jumlah halaman × dpi agar tidak memboroskan RAM/disk.
- `pdfinfo` untuk metadata (halaman, ukuran, terenkripsi).
- Thumbnail preview server-side: `pdftoppm -r 60 -f 1 -l 1`.

### 3.6 Arsip
- Buat ZIP secara stream; hindari memuat semua ke memori. Nama entri disanitasi (tanpa path absolut/`..`), duplikat diberi akhiran.
- Ekstrak: tolak entri dengan `..`, path absolut, symlink; hitung total ukuran dan rasio sebelum menulis; berhenti di batas.

## 4. Algoritma kompres ke ukuran target (`compress.target_size`)

Input: `targetBytes`, file, `minQuality` (default 40), `maxAttempts` (maks 8).

**Gambar (JPEG/WEBP)**
1. Coba kualitas 85. Jika `size <= target` → selesai.
2. Binary search kualitas di [minQuality, 85] (maks 5 iterasi) pada dimensi asli; simpan hasil terbaik yang ≤ target.
3. Jika belum tercapai di `minQuality`: kecilkan dimensi 15% per langkah (sisa iterasi), ulangi pencarian kualitas singkat.
4. Jika tidak ada hasil ≤ target: kembalikan hasil terkecil + peringatan `TARGET_NOT_REACHED` (sertakan ukuran akhir).
5. **PNG**: sarankan konversi ke WEBP/JPG; jika tetap PNG → quantization palet + penurunan dimensi.

**PDF**
1. Coba berurutan `/printer` → `/ebook` → `/screen`; berhenti pada hasil pertama ≤ target.
2. Jika belum: Custom dengan resolusi 120 → 96 → 72 → 60 dpi.
3. Jika tetap belum: kembalikan hasil terkecil + `TARGET_NOT_REACHED` (mis. dokumen dominan teks vektor atau gambar sudah minimal).
4. Pilih hasil **paling berkualitas** yang memenuhi target (bukan paling kecil), kecuali tak ada yang memenuhi.

Semua percobaan dicatat di `metrics` (`attempts`, `finalBytes`, `strategy`) dan ditampilkan ringkas di UI.

## 5. Verifikasi output

| Tipe | Pemeriksaan |
|---|---|
| PDF | `qpdf --check` lolos; `npages ≥ 1`; (kompres) npages = npages input |
| Gambar | Sharp `metadata()` berhasil; lebar/tinggi > 0; format sesuai permintaan |
| ZIP | Tes integritas (baca central directory); jumlah entri sesuai |
| Semua | `sizeBytes > 0`; MIME dari magic bytes cocok dengan yang diharapkan |

## 6. Menambah engine baru (mis. Rust/Python/OCR)

1. ADR di `DECISIONS.md`: masalah, alternatif, benchmark (waktu, RAM), dukungan ARM64, lisensi.
2. Adapter baru + test + fixture; masuk registry dengan prioritas lebih rendah dahulu (fallback), naikkan setelah terbukti.
3. Update matriks di dokumen ini dan anggaran RAM di `DEPLOYMENT.md`.
