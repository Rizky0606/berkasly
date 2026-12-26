# PROCESSING ENGINES

Sumber kebenaran untuk format yang didukung, engine, limit, dan perilaku tiap operasi.
Angka limit/timeout adalah **titik awal**; ubah berdasarkan benchmark (`tools/bench`) dan catat di `DECISIONS.md`.

## 1. Matriks operasi

| Operasi | Input (MIME terdeteksi) | Output | Engine | Kelas | Timeout |
|---|---|---|---|---|---:|
| `doc.to_pdf` | DOCX (M1-01); XLSX/PPTX/TXT (M1-02); ODT/ODS/ODP/RTF (M5) | PDF | Gotenberg (LibreOffice) | heavy | `TIMEOUT_DOC_TO_PDF_S` (120 dtk) |
| `html.to_pdf` | HTML (tepat 1 file upload, M5-07) | PDF | Gotenberg (Chromium) | heavy | `TIMEOUT_DOC_TO_PDF_S` (120 dtk) |
| `image.convert` | JPEG, PNG, WEBP (M2-01); HEIC/HEIF (M2-06); AVIF (M5) | JPEG, PNG, WEBP | Sharp; HEIC via libheif CLI | light | 60 dtk |
| `image.resize` | JPEG, PNG, WEBP (M2-02); HEIC/HEIF (M2-06) | format sama | Sharp | light | 60 dtk |
| `image.compress` | JPEG, PNG, WEBP | format sama/dipilih | Sharp | light | 60 dtk |
| `image.strip_metadata` | JPEG, PNG, WEBP, HEIC, GIF | format sama | Sharp (HEIC/GIF pass-through) | light | 30 dtk |
| `image.to_pdf` | JPEG, PNG, WEBP | PDF (1 halaman/gambar) | Sharp (normalisasi) + QPDF/ pdf-lib* | light | 60 dtk |
| `image.svg_to_raster` | SVG (tepat 1 file, maksimal 2 MiB) | PNG atau WEBP | Parser XML ketat + rebuild elemen primitif + Sharp/libvips | light | 60 dtk |
| `pdf.compress` | PDF | PDF | Ghostscript | heavy | 180 dtk |
| `pdf.merge` | PDF ×2–10 | PDF | QPDF | light | 60 dtk |
| `pdf.split` | PDF | ZIP berisi PDF ×N | QPDF | light | 60 dtk |
| `pdf.rotate` | PDF | PDF | QPDF | light | 60 dtk |
| `pdf.watermark` | PDF | PDF | `pdf-lib@1.17.1` (Helvetica) | light | `TIMEOUT_IMAGE_S` (60 dtk) |
| `pdf.extract_pages` | PDF | PDF | QPDF | light | 60 dtk |
| `pdf.reorder` | PDF | PDF | QPDF | light | 30 dtk |
| `pdf.protect`, `pdf.unlock` (M5-04) | PDF (tepat 1) | PDF | QPDF | light | 60 dtk |
| `pdf.to_images` | PDF | PNG/JPG ×N (ZIP) | Poppler `pdftoppm` | light | 120 dtk |
| `pdf.ocr` | PDF | PDF searchable | OCRmyPDF + Tesseract (Bookworm ARM64) | heavy | `TIMEOUT_PDF_OCR_S` (600 dtk) |
| `pdf.to_docx` | PDF | DOCX | `docx-from-pdf==0.1.8` | heavy | 600 dtk |
| `pdf.to_xlsx` | PDF | XLSX | `camelot-py==2.3.0` (lattice only) + `openpyxl==3.1.5` | heavy | 600 dtk |
| `compress.target_size` | JPEG, PNG, WEBP, PDF | sama | loop di atas Sharp/Ghostscript | heavy (PDF) / light (gambar) | 240 dtk |
| `archive.zip_create` | file apa pun yang valid | ZIP | Node.js `fs` + `zlib` (bounded streaming) | light | 120 dtk |
| `archive.zip_extract` | ZIP | file-file (disimpan sebagai output) | Node.js ZIP parser + `fs`/`zlib`, pemeriksaan keamanan | light | 120 dtk |

\* Untuk `image.to_pdf`, bandingkan `pdf-lib` (embed JPEG/PNG tanpa re-encode) vs Sharp→PDF via LibreOffice; pilih lewat ADR di M2. Default: `pdf-lib`.

## 2. Limit (dari `config.ts`)

| Limit | Default | Berlaku untuk |
|---|---:|---|
| `MAX_UPLOAD_MB` | 100 | setiap file upload (batas per-file) |
| `MAX_BATCH_FILES` | 10 | file per job |
| `MAX_PDF_PAGES` | 500 | batas umum operasi PDF dan verifikasi output PDF |
| Batas halaman OCR | `min(MAX_PDF_PAGES, 50)` | input dan output `pdf.ocr` |
| Batas halaman PDF→Office | `min(MAX_PDF_PAGES, 50)` | input PDF dan preview PDF `pdf.to_docx`, `pdf.to_xlsx` |
| Batas ukuran output PDF→Office | 100 MiB | `pdf.to_docx`, `pdf.to_xlsx` |
| Watchdog PDF→Office | 600 dtk | `pdf.to_docx`, `pdf.to_xlsx` |
| `MAX_IMAGE_MEGAPIXELS` | 100 | gambar (set `limitInputPixels` Sharp) |
| Batas raster SVG | 10.000 px per sisi; total tetap dibatasi `MAX_IMAGE_MEGAPIXELS` | `image.svg_to_raster` |
| `ZIP_MAX_ENTRIES` | 1000 | ekstraksi ZIP |
| `ZIP_MAX_RATIO` | 100 | rasio uncompressed / compressed untuk setiap entri saat ekstraksi ZIP |
| `ZIP_MAX_TOTAL_MB` | 1024 | total ukuran terekstrak; juga membatasi total input pada pembuatan arsip |

## 3. Detail per engine

### 3.1 Gotenberg (LibreOffice dan Chromium)
- Image yang dipakai dipin ke `gotenberg/gotenberg:9.16.0`; Compose membangun image `berkasly-gotenberg:9.16.0-fonts`.
- M1-02 mengaktifkan `.docx`, `.xlsx`, `.pptx`, dan `.txt`; M5-06 menambah `.odt`, `.ods`, `.odp`, dan `.rtf` melalui route LibreOffice yang sama. Ekstensi diperiksa terhadap dukungan Gotenberg dan diterima adapter berdasarkan MIME hasil deteksi magic bytes; runtime konversi tetap perlu diverifikasi di Docker/ARM64.
- Endpoint: `POST /forms/libreoffice/convert` dengan multipart field `files` dan nama file asli sebagai filename.
- Client memakai timeout request 120 detik secara default, maksimal dua attempt total; retry hanya network error dan HTTP 408, 429, 502, 503, atau 504. Queue worker memakai kelas resource `heavy` dan semaphore `HEAVY_SLOTS`.
- Response PDF diverifikasi worker dengan magic bytes, `qpdf --check`, dan `qpdf --show-npages`; jumlah halaman harus bilangan positif dan tidak boleh melebihi `MAX_PDF_PAGES`.
- Setelah PDF lolos verifikasi, worker membuat preview halaman pertama dengan `pdftoppm -r 60 -f 1 -l 1 -png <pdf> <prefix>`. File `${prefix}-1.png` harus regular dan non-empty, lalu diverifikasi sebagai PNG sebelum disimpan sebagai `StoredFile` role `PREVIEW` pada namespace `previews`.
- Kegagalan qpdf, output kosong/non-regular, jumlah halaman tidak valid, atau thumbnail yang gagal dibuat dipetakan ke `OUTPUT_INVALID`; jumlah halaman di atas `MAX_PDF_PAGES` dipetakan ke `RESOURCE_LIMIT`. `ENGINE_UNAVAILABLE`, `ENGINE_TIMEOUT`, dan pembatalan tetap dipertahankan; job tidak pernah dipersist sebagian dan workDir dibersihkan di `finally`.
- Pemetaan error aman: HTTP 400/422 → `CORRUPT_FILE`, indikasi password/enkripsi dari response → `PASSWORD_PROTECTED`, engine tidak tersedia setelah retry → `ENGINE_UNAVAILABLE`, timeout → `ENGINE_TIMEOUT`.
- Endpoint: `POST /forms/libreoffice/convert` (multipart), 1 request pada satu waktu (semaphore heavy).
- Format LibreOffice yang digunakan: Word processing `.txt`, `.odt`, `.rtf`; spreadsheets `.xlsx`, `.ods`; presentations `.pptx`, `.odp`. Runtime direct conversion tetap perlu dijalankan di Docker/ARM64 deployment.
- TXT memakai route LibreOffice langsung. HTML tidak masuk ke `doc.to_pdf`; ia memakai operasi terpisah `html.to_pdf`, satu file upload dengan MIME `text/html`, tanpa URL atau opsi, dan endpoint `POST /forms/chromium/convert/html` dengan multipart `files` bernama tetap `index.html`.
- `html.to_pdf` memakai kelas `heavy` dan timeout `TIMEOUT_DOC_TO_PDF_S` (120 detik). Adapter hanya menerima tepat satu file HTML, membatasi request satu kali tanpa retry, dan menghasilkan PDF baru. Worker memverifikasi format/struktur PDF dan membuat preview privat lewat pipeline PDF umum; workDir dibersihkan pada semua jalur.
- Compose menonaktifkan JavaScript Chromium, menolak request `http://`/`https://` melalui deny-list sambil mempertahankan aturan bawaan `file:`, menolak IP privat dan publik, dan menempatkan Gotenberg pada network internal `renderer` yang hanya dipakai worker dan Gotenberg. Web tidak bergabung ke network itu. Konfigurasi ini belum menjadi bukti runtime bahwa request metadata/cloud diblokir; smoke test terisolasi di Docker/ARM64 masih diperlukan.
- Image `infra/docker/gotenberg.Dockerfile` menyediakan `fonts-crosextra-carlito`, `fonts-liberation`/`fonts-liberation2`, dan `fonts-dejavu` di container LibreOffice. Compose memasang volume read-only `custom-fonts` ke `/usr/local/share/fonts/custom`; fontconfig memindai direktori itu saat startup dengan cache sementara di `/tmp/fontconfig`. Fixture TXT menguji Unicode/emoji dan baris panjang; LibreOffice melakukan wrapping sesuai layout halaman.
- Calibri, Arial, dan Times New Roman tidak didistribusikan ke repository karena lisensi Microsoft. `tools/bench/generate-docx.mjs` membuat DOCX uji yang mendeklarasikan ketiga keluarga tersebut. Verifikasi output menerima nama font sumber atau pengganti metrik-kompatibel (`Carlito`, `Liberation Sans`, `Liberation Serif`) melalui `tools/bench/verify-fonts.mjs`.
- Benchmark DOCX 1, 10, dan 50 halaman dijalankan dengan `pnpm bench:docx`; hasil aktual disimpan di `docs/bench/<tanggal>.md`. Skrip gagal jika Gotenberg tidak tersedia dan tidak membuat angka palsu; peak RSS container disampling dengan `docker stats` bila container terdeteksi.
- Pesan umum: dokumen terproteksi password → `PASSWORD_PROTECTED`; kegagalan konversi → `ENGINE_FAILED` (detail hanya di log).
- Excel: adapter membaca metadata worksheet XML secara bounded tanpa dependency baru. Bila `dimension`/referensi sel menunjukkan kolom di atas **256 kolom**, hasil tetap diproses tetapi diberi warning `FIDELITY_MAY_DIFFER`; ini bukan error.
- LibreOffice tidak menjamin layout identik dengan Microsoft Office; print area/orientasi dan font tetap dapat mengubah pagination.

### 3.2 Sharp / libvips
- AVIF baca/tulis dinonaktifkan secara default (`AVIF_ENABLED=false`). Worker hanya mengaktifkannya pada ARM64 setelah probe Sharp berhasil meng-encode AVIF dengan brand `avif`/`avis` dan mendekode kembali piksel; hasil capability disimpan di Redis dengan TTL 60 detik dan UI/API menutup akses bila status hilang atau Redis gagal. Probe harus dijalankan pada image worker ARM64 produksi sebelum AVIF diaktifkan.
- `sharp(input, { limitInputPixels, failOn: 'error' })`; pipeline `.rotate()` (terapkan EXIF orientation) sebelum resize/strip.
- M2-01 menerima JPEG, PNG, dan WEBP berdasarkan magic bytes. GIF (termasuk GIF animasi) terdeteksi tetapi ditolak dengan `UNSUPPORTED_TYPE`; sistem tidak mengambil frame pertama. `image.strip_metadata` menerima GIF untuk pass-through byte-identik dengan warning `METADATA_NOT_REMOVED`, mempertahankan seluruh animasi.
- M2-02 menerima JPEG, PNG, dan WEBP berdasarkan magic bytes. HEIC/HEIF tetap ditunda ke M2-06 karena memerlukan `heif-convert`; GIF tidak termasuk allowlist resize. `image.strip_metadata` menerima HEIC sebagai pass-through byte-identik dengan warning `METADATA_NOT_REMOVED`; file tidak dikonversi dan tetap mengikuti batasan M2-06.
- Konversi PNG transparan ke JPEG memakai `.flatten({ background: '#ffffff' })` dan memberi warning `TRANSPARENCY_FLATTENED`. Output image diverifikasi ulang dengan `metadata()` serta dimensi positif sebelum dipersist.
- Kompres M2-03: JPEG memakai `.jpeg({ quality, mozjpeg: true })`, WEBP memakai quality 1–100 (default 80), dan PNG memilih `lossless` (`compressionLevel: 9`) atau `palette` (`palette: true`, `compressionLevel: 9`). Format keluaran dapat dipilih JPEG, PNG, atau WEBP.
- Setelah candidate selesai ditulis dan diverifikasi, worker membandingkan byte candidate dengan input. Jika candidate tidak lebih kecil (`>=`), candidate dihapus, input disalin ke output baru, MIME/ekstensi asli dipertahankan, dan warning `NO_SIZE_REDUCTION` dicatat. Metrics `inputBytes`, `outputBytes`, dan `durationMs` disimpan untuk `SizeSummary`.
- `image.strip_metadata` meng-encode ulang JPEG, PNG, dan WEBP; pipeline `.rotate()` menerapkan EXIF orientation lebih dulu, lalu default Sharp membuang EXIF, GPS, IPTC, dan XMP. GIF dan HEIC disalin byte-identik ke output baru dengan warning `METADATA_NOT_REMOVED`, tanpa mengubah animasi atau mengklaim pembersihan metadata. Output yang di-encode ulang harus terbaca dengan dimensi positif dan format sama seperti input.
- HEIC decode/konversi tetap scope M2-06; pada `image.strip_metadata`, HEIC hanya disalin byte-for-byte sebagai output baru dan diberi warning `METADATA_NOT_REMOVED`.
- Concurrency libvips dikonfigurasi saat worker start dari `SHARP_CONCURRENCY` dan `SHARP_CACHE_MEMORY_MB`; default aman untuk worker 3 GB adalah `sharp.concurrency(2)` dan `sharp.cache({ memory: 100 })` (MB). Jangan menaikkan nilai tanpa benchmark karena setiap job image dapat memakai buffer decode sementara.
- Batch image diproses berurutan. Input disalin ke workDir per file tanpa menggabungkan buffer penuh; adapter `image.to_pdf` membaca dan menormalisasi satu gambar per iterasi, lalu segera melanjutkan ke gambar berikutnya. Progress disimpan di `Job.metrics.fileProgress` sebagai JSON string berisi `{index,fileId,name,status}` dengan status `pending`, `processing`, `completed`, atau `failed`.
- **SVG (`image.svg_to_raster`)**: satu file SVG maksimal 2 MiB, diterima hanya oleh operasi rasterisasi khusus dan ditulis ulang dari whitelist elemen geometri primitif serta atribut numerik/warna aman. Parser menolak XML rusak, DOCTYPE, dan entity kustom; script, handler event, CSS, referensi, `foreignObject`, image, filter, gradient, pattern, serta animasi tidak diteruskan ke Sharp. Lebar dan tinggi keluaran masing-masing dibatasi 10.000 piksel serta total piksel `MAX_IMAGE_MEGAPIXELS`; worker memeriksa ulang kedua dimensi. SVG sumber tidak dipreview atau disajikan mentah.
- **HEIC**: biner prebuilt Sharp umumnya **tidak** menyertakan decoder HEVC. Gunakan `heif-convert` (paket `libheif-examples`) lewat `safeExec(command, args[])` tanpa shell. HEIC/HEIF hanya menghasilkan JPEG atau WEBP: `heif-convert <input> <temporary-jpeg>` dijalankan di workDir per job, lalu Sharp menerapkan `.rotate()` (orientasi EXIF), membatasi `MAX_IMAGE_MEGAPIXELS`, dan menulis output baru. WEBP dinormalisasi lewat Sharp karena `heif-convert` tidak menyediakan output WEBP pada kontrak ini; HEIC → PNG ditolak. Temporary JPEG dan output parsial dibersihkan pada semua jalur gagal. Verifikasi paket tersedia di ARM64 pada image worker.
- **`image.to_pdf` (M2-07)**: menerima JPEG, PNG, dan WEBP; satu input menghasilkan satu halaman dan beberapa input menghasilkan satu PDF dengan urutan `job.inputs.position`. Sharp menerapkan orientasi EXIF lalu menormalisasi JPEG/WEBP menjadi JPEG dan PNG tetap PNG sebelum `pdf-lib@1.17.1` meng-embed gambar. `pageSize` adalah `A4`, `Letter`, atau `image`; margin integer 0–1000 point diterapkan di semua sisi, dan gambar diskalakan masuk ke A4/Letter tanpa distorsi. Adapter memeriksa jumlah halaman dan worker memverifikasi magic bytes, `qpdf --check`, `qpdf --show-npages`, serta membuat preview halaman pertama. Output dan preview disimpan sebagai file baru; input tidak pernah ditimpa. Batas awalnya `MAX_BATCH_FILES`, `MAX_PDF_PAGES`, dan `TIMEOUT_IMAGE_S`.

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
- Merge: `qpdf --empty --pages a.pdf b.pdf -- out.pdf`; adapter menerima 2–10 input dan meneruskan argumen path dalam urutan `job.inputs.position`, sehingga urutan halaman hasil sama dengan urutan file pengguna.
- M3-05 `pdf.split` memakai mode `ranges`, `every_n`, atau `each_page`; rentang dan `n` divalidasi aplikasi (positif, dalam jumlah halaman aktual, tanpa karakter tambahan) sebelum QPDF. Setiap hasil adalah PDF baru; bila lebih dari satu, ZIP valid berisi `<stem>-001.pdf`, `<stem>-002.pdf`, dst. dengan stem disanitasi. ZIP diuji integritas central directory dan semua output non-empty.
- M3-06 `pdf.extract_pages` menghasilkan satu PDF dengan jumlah halaman persis jumlah rentang terpilih. `pdf.rotate` hanya menerima 90/180/270 dan rentang `all` atau pilihan halaman; jumlah halaman harus tidak berubah. Worker memverifikasi rotasi hasil melalui `pdfinfo` selain `qpdf --check` dan `--show-npages`.
- Ketiga operasi memakai queue kelas `light`, tidak menimpa input, memakai batas `MAX_PDF_PAGES=500`, dan membersihkan workDir pada semua jalur. Preview halaman pertama dirender privat via `pdftoppm`. Runtime smoke workstation Windows berhasil pada QPDF 12.4.3 dan Poppler 26.09.0 untuk `--check`, page count, split ZIP, extract, rotate, `pdfinfo`, `pdftoppm`, dan persistence worker; binary dipasang portable di luar repository.
- Sebelum merge, setiap input menjalani `qpdf --check` dan `qpdf --show-npages`. PDF rusak menghasilkan `CORRUPT_FILE` dengan nama asli yang telah disanitasi (basename, tanpa path/control character); PDF terenkripsi menghasilkan `PASSWORD_PROTECTED` dengan nama yang sama. Pesan tidak memuat path server atau output engine.
- Total halaman semua input harus ≤ `MAX_PDF_PAGES`; merge tidak dipanggil bila batas terlampaui. Setelah merge, output harus lolos `qpdf --check`, berukuran positif, dan `qpdf --show-npages` harus sama dengan jumlah halaman seluruh input.
- Extract/split rentang: `qpdf in.pdf --pages . 1-3,7 -- out.pdf`
- Rotate: `qpdf in.pdf --rotate=+90:2-4 -- out.pdf`
- Reorder: `qpdf in.pdf --pages . 3,1,2,4-z -- out.pdf`; aplikasi menerima subset halaman unik dan menjalankan QPDF kedua untuk rotasi per halaman (`--rotate=+90:2`).
- Halaman: `qpdf --show-npages in.pdf`; validasi: `qpdf --check in.pdf`.
- Validasi rentang halaman di sisi aplikasi sebelum memanggil QPDF (angka positif, ≤ jumlah halaman, tidak ada karakter lain).
- **M5-04 `pdf.protect` / `pdf.unlock`**: masing-masing menerima tepat satu PDF; keduanya memakai kelas `light`, batas `MAX_PDF_PAGES` (500), dan timeout 60 detik. Protect memakai enkripsi AES-256, password pengguna, serta tiga izin boolean: cetak, modifikasi, dan ekstraksi teks/grafik (default semua diizinkan). Izin PDF bersifat advisory untuk pembaca yang patuh, bukan DRM; AES-256 dapat tidak didukung pembaca PDF lama. Unlock hanya berhasil dengan password yang benar. Kedua operasi menghasilkan file baru dan tidak menimpa input.
- **M5-05 `pdf.watermark`**: menerima satu PDF, teks maksimal 200 karakter, posisi preset dan orientasi yang mengikuti rotasi halaman PDF, opasitas 0–1, rotasi integer −180…180 derajat, serta rentang halaman `all` atau sintaks `1,3-4` tanpa rentang tumpang tindih. Menggunakan `pdf-lib@1.17.1` dan font standar Helvetica (WinAnsi); karakter di luar cakupan font ditolak. Batas mengikuti `MAX_UPLOAD_MB`, `MAX_PDF_PAGES` (500), dan watchdog kelas `light` (`TIMEOUT_IMAGE_S`, 60 detik). Halaman dan ukuran hasil diverifikasi ulang oleh worker dengan QPDF; jumlah halaman harus sama, lalu preview privat halaman pertama dibuat oleh pipeline worker. Output UUID baru; sumber tidak ditimpa. ARM64 benchmark belum dijalankan karena Docker dan SSH ke VPS tidak tersedia di lingkungan implementasi; lihat `docs/bench/2026-12-23-watermark.md`.
- Password hanya dikirim sebagai secret transient terpisah dari opsi job: disimpan di Redis dengan TTL 24 jam dan dikonsumsi worker sekali melalui `GETDEL`; secret hilang/kedaluwarsa berarti gagal tertutup. Password tidak boleh masuk PostgreSQL, respons API, payload BullMQ, argv, atau log. File password dan konfigurasi job-JSON QPDF berada sementara di workDir job dengan mode `0600`; password owner protect dibuat acak per proses dan tidak dipersist. Secret key dihapus saat pembatalan/penghapusan jika jalur layanan tersedia; TTL membatasi secret yang tertinggal.
- Verifikasi menjaga jumlah halaman sumber, memeriksa PDF output dengan QPDF (protect diverifikasi memakai password transient), dan membuat thumbnail melalui alur preview yang ada. Untuk preview protect, salinan terdekripsi sementara dibuat hanya di workDir untuk render dan tidak dipersist; yang disimpan hanya PDF terenkripsi dan thumbnail. File sementara dibersihkan bersama workDir pada akhir job. Kesalahan autentikasi dipetakan aman sebagai password tidak valid; diagnostik mentah QPDF tidak dikembalikan atau dicatat.

### 3.5 Poppler
- `pdftoppm -r <dpi> -png|-jpeg [-f N -l M] in.pdf prefix` (dpi 72–300, default 150); `pdf.to_images` mengemas halaman terpilih berurutan ke ZIP, mempertahankan JPG sebagai `.jpg`, dan mempersist preview setiap halaman.
- `pdf.to_images` membatasi total piksel dan estimasi ukuran raster sebelum render; timeout Poppler 60 detik per halaman.
- `pdfinfo` untuk metadata (halaman, ukuran, terenkripsi).
- Thumbnail preview server-side: `pdftoppm -r 60 -f 1 -l 1 -png`; hanya halaman pertama yang dirender, dan hasilnya dipersist sebagai file privat role `PREVIEW`.
- **`pdf.to_txt` (M5-08)**: menerima tepat satu PDF; QPDF memeriksa struktur dan jumlah halaman sebelum Poppler `pdftotext` mengekstrak UTF-8 ke file TXT baru. Opsi ketat `preserveLayout` (default `false`) menambahkan `-layout` bila diaktifkan. Output wajib file reguler, valid UTF-8, non-empty (hasil kosong dinormalisasi menjadi satu newline agar dapat diverifikasi), dan dibatasi oleh `MAX_UPLOAD_MB`; batas halaman `MAX_PDF_PAGES`, timeout kelas `light` memakai `TIMEOUT_PDF_TO_IMAGES_S`. Nama output hanya basename yang telah disanitasi, input tidak ditimpa, dan output parsial dihapus bila proses gagal. Sampel awal teks hingga 64 KiB yang berisi kurang dari 20 Unicode huruf/angka per `min(3, pageCount)` mempersist warning aman `OCR_SUGGESTED`; heuristic ini dapat meminta OCR pada PDF teks yang memang singkat dan tidak membuktikan dokumen adalah scan. OCR tidak dijalankan otomatis. Tes unit adapter/processor tidak membuktikan Docker, ARM64, atau runtime Poppler pada image deployment.

### 3.6 OCRmyPDF + Tesseract
- `pdf.ocr` menerima satu PDF dan bahasa `ind`, `eng`, atau `ind+eng` (default). Bahasa dan input tervalidasi sebelum engine lokal dipanggil; engine dijalankan lewat `safeExec` memakai argv tanpa shell, worker serial `--jobs 1`, OCRmyPDF `--skip-text` menjaga halaman yang telah memiliki teks, dan `--skip-big 50` menghindari halaman di atas 50 megapiksel.
- Page count input dibaca dan PDF diuji dengan `qpdf --check`; jumlah halaman maksimal adalah `min(MAX_PDF_PAGES, 50)`. Tesseract timeout 120 detik per halaman, `TIMEOUT_PDF_OCR_S` membatasi job keseluruhan, pembatalan memakai signal `safeExec`, dan operasi kelas `heavy` memakai `HEAVY_SLOTS` semaphore.
- OCRmyPDF, Tesseract `5.3.0-2`, dan traineddata Inggris `1:4.1.0-2` serta Indonesia `1:4.1.0-2` dipasang di image worker Debian Bookworm; runtime tidak membutuhkan network dan tidak menambah dependency JavaScript. Lisensi: OCRmyPDF MPL-2.0, Tesseract/traineddata Apache-2.0. Paket OS memperbesar image; bandingkan ukuran final ARM64 worker dalam laporan benchmark sebelum rollout.
- Output PDF wajib regular, non-empty, lolos `qpdf --check`, dan mempertahankan tepat jumlah halaman input. Worker kemudian menjalankan verifikasi MIME/magic bytes dan membuat preview melalui alur PDF yang sudah ada. `pdftotext -layout -f 1 -l min(3, pages) -` memverifikasi text layer; kurang dari 20 karakter Unicode huruf/angka per sampel halaman menghasilkan warning aman `LOW_OCR_TEXT` yang meminta review. Ini sinyal teks sedikit, bukan diagnosis akurasi/gambar.
- Scan yang telah punya lapisan teks dipertahankan tanpa OCR ulang; PDF original tidak ditimpa dan workDir dihapus worker. PDF terenkripsi/gagal dibaca, batas halaman, output tidak valid, timeout dan pembatalan menggunakan error aman masing-masing.

### 3.7 PDF → DOCX/XLSX (M5-03)
- Kedua operasi memvalidasi input terlebih dahulu dengan `qpdf --check` dan `qpdf --show-npages`; jumlah halaman harus positif dan tidak melebihi `min(MAX_PDF_PAGES, 50)`. Input terenkripsi/rusak ditolak sebelum konversi.
- DOCX memakai `docx-from-pdf==0.1.8`; XLSX memakai `camelot-py==2.3.0` bersama `openpyxl==3.1.5`, dengan Camelot **lattice saja**. Keduanya memakai Python 3.11 di virtual environment worker; versi runtime dan transitive packages dipin di `infra/docker/worker.Dockerfile`, dan `python3`/`docx-from-pdf` dijalankan lewat `safeExec` dengan argv. XLSX hanya untuk tabel ber-garis yang terdeteksi: bukan OCR, bukan dukungan PDF scan/gambar, dan bukan klaim ekstraksi tabel umum.
- Kedua operasi termasuk kelas `heavy` dan wajib memakai semaphore heavy bersama. Watchdog keseluruhan 600 detik dan output maksimal 100 MiB. Batas-batas ini adalah pengaman operasional, bukan jaminan kapasitas untuk setiap dokumen.
- Worker memverifikasi struktur OOXML, CRC, batas ukuran, dan bagian wajib DOCX/XLSX sebelum menyimpan output. PDF preview hasil dibuat privat melalui Gotenberg dan disimpan tertaut ke file Office; DOCX/XLSX tetap artefak download-only. UI membandingkan preview PDF sumber dan hasil melalui route file terautentikasi, serta menampilkan jumlah halaman dan jumlah tabel/sheet yang terbaca. Tampilkan warning tersimpan `FIDELITY_MAY_DIFFER` untuk setiap hasil. Perbandingan bersifat indikatif; perbedaan tata letak/struktur dapat terjadi dan benchmark bukan jaminan fidelity.
- Pengukuran kandidat terbatas pada PDF sintetis 3 halaman berisi dua tabel ruled per halaman dalam image Python 3.11 Bookworm terpisah untuk tiap engine; bukan image worker gabungan dan tidak membuktikan ARM64, kapasitas produksi, dokumen besar, atau worst-case resource. Rincian ada di `docs/bench/2026-12-23-pdf-office.md`.

### 3.8 Arsip
- Buat ZIP secara stream; hindari memuat semua ke memori. Nama entri disanitasi (tanpa path absolut/`..`), duplikat diberi akhiran.
- Ekstrak: tolak entri dengan `..`, path absolut, symlink; hitung total ukuran dan rasio sebelum menulis; berhenti di batas.
- Gambar hasil ekstraksi mendapat thumbnail privat per file. ZIP sumber tidak dipreview sebagai gambar.

## 4. Algoritma kompres ke ukuran target (`compress.target_size`)

Input: `targetBytes`, file, `minQuality` (default 40), `maxAttempts` (maks 8).

**Gambar (JPEG/WEBP)**
1. Coba kualitas 85. Jika `size <= target` → selesai.
2. Binary search kualitas di [minQuality, 85] (maks 5 iterasi) pada dimensi asli; simpan hasil terbaik yang ≤ target.
3. Jika belum tercapai di `minQuality`: kecilkan dimensi 15% per langkah (sisa iterasi), ulangi pencarian kualitas singkat.
4. Jika tidak ada hasil ≤ target: kembalikan hasil terkecil + peringatan `TARGET_NOT_REACHED` (sertakan ukuran akhir).
5. **PNG**: sarankan konversi ke WEBP/JPG; jika tetap PNG → quantization palet + penurunan dimensi.

**PDF**
1. Bentuk urutan kandidat `/printer` → `/ebook` → `/screen` → `custom-120` → `custom-96` → `custom-72` → `custom-60`; jalankan paling banyak `maxAttempts` kandidat (default 8, maksimum 8).
2. Berhenti segera pada hasil pertama berukuran ≤ `targetBytes`; karena urutan bergerak dari kualitas lebih tinggi ke lebih rendah, ini adalah kandidat paling berkualitas yang memenuhi target.
3. Jika seluruh kandidat yang dijalankan belum memenuhi target, kembalikan kandidat dengan ukuran terkecil + warning `TARGET_NOT_REACHED` (mis. dokumen dominan teks vektor atau gambar sudah minimal). Jika tidak ada kandidat valid, job gagal dan tidak menghasilkan output.

Setiap percobaan kandidat yang berhasil diverifikasi jumlah halamannya sama dengan input. Metrics mencatat `attempts` (jumlah kandidat Ghostscript yang selesai), `finalBytes` (ukuran output), dan `strategy` (`printer`, `ebook`, `screen`, atau `custom-<dpi>`); UI menampilkannya ringkas. Warning `TARGET_NOT_REACHED.details` mencakup `targetBytes` dan `finalBytes`.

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
