# RULES — Aturan Proyek

Aturan bernomor agar mudah dirujuk di review/PR (mis. "melanggar S-03").
Level: **MUST** (wajib), **SHOULD** (kecuali ada alasan tertulis), **MAY** (opsional).

## S — Keamanan

| ID | Aturan |
|---|---|
| S-01 | MUST: tidak ada eksekusi lewat shell. Gunakan `safeExec(cmd, args[], opts)` dengan `execFile`/`spawn`, `shell: false`, timeout, dan batas stdout/stderr. |
| S-02 | MUST: nama file dari klien hanya metadata. Nama file di disk = `<uuid>.<ext-yang-ditentukan-server>`. Tidak ada path dari input yang masuk ke operasi filesystem. |
| S-03 | MUST: tipe file ditentukan dari **magic bytes**, bukan ekstensi atau `Content-Type` klien. Tolak jika tidak cocok dengan daftar izin operasi. |
| S-04 | MUST: semua path storage melewati `StorageDriver` yang menolak `..`, path absolut, dan symlink keluar root. |
| S-05 | MUST: download dan preview lewat route terautentikasi dengan streaming; header `X-Content-Type-Options: nosniff`, `Content-Disposition`, dan `Content-Security-Policy: default-src 'none'; sandbox` untuk preview inline. |
| S-06 | MUST: SVG tidak pernah disajikan mentah. Input SVG hanya di-raster oleh worker. |
| S-07 | MUST: secret hanya dari env; tidak pernah di-commit atau di-log. |
| S-08 | MUST: PostgreSQL, Redis, Gotenberg tidak dipublikasikan ke host; hanya Caddy yang membuka 80/443. |
| S-09 | MUST: container worker berjalan non-root, `read_only` bila memungkinkan, `cap_drop: [ALL]`, `no-new-privileges`. |
| S-10 | MUST: login memakai argon2id, cookie `HttpOnly; Secure; SameSite=Lax`, rate limit per IP dan per akun, dan token sesi disimpan sebagai hash. |
| S-11 | MUST: endpoint mutasi (POST/PATCH/DELETE) memeriksa CSRF (token atau cek `Origin`). |
| S-12 | MUST: ekstraksi arsip memeriksa path traversal, jumlah entri, rasio kompresi, dan total ukuran sebelum menulis. |
| S-13 | MUST: tidak ada fetch URL dari input pengguna (SSRF) sampai ADR khusus menyetujui allowlist + egress control. |
| S-14 | SHOULD: batasi akses jaringan ke aplikasi via Tailscale/Cloudflare Access. |

## P — Processing

| ID | Aturan |
|---|---|
| P-01 | MUST: operasi baru diimplementasikan sebagai `Adapter` terdaftar di registry; tidak ada logika konversi di route handler. |
| P-02 | MUST: setiap job memakai direktori kerja `${WORK_DIR}/<jobId>/` dan membersihkannya di `finally` (sukses, gagal, batal). |
| P-03 | MUST: output diverifikasi sebelum `COMPLETED`: file ada, ukuran > 0, MIME benar, PDF punya ≥ 1 halaman (`qpdf --check`/`--show-npages`), gambar terbaca dimensinya. |
| P-04 | MUST: concurrency — antrean `heavy` (Gotenberg, Ghostscript, OCR) = 1, `light` ≤ 2; satu semaphore in-process `HEAVY_SLOTS` dipakai bersama semua adapter berat. Ubah hanya berdasarkan benchmark dan catat di `DECISIONS.md`. |
| P-05 | MUST: setiap adapter punya timeout dan batas ukuran/halaman/piksel dari `limits.ts`. Melebihi batas → `AppError` dengan kode spesifik, bukan crash. |
| P-06 | MUST: file asli tidak pernah dimodifikasi; output = file baru. |
| P-07 | MUST: job idempoten — menjalankan ulang job yang sama tidak menghasilkan duplikat output (output lama dihapus atau di-reuse). |
| P-08 | SHOULD: retry hanya untuk kegagalan sementara (`ENGINE_UNAVAILABLE`, timeout jaringan ke Gotenberg), maksimum 2 kali dengan backoff. Kesalahan input tidak di-retry. |
| P-09 | MUST: kompresi tidak boleh menghasilkan file lebih besar dari aslinya tanpa diberi tahu; jika lebih besar, kembalikan asli dan beri peringatan `NO_SIZE_REDUCTION`. |
| P-10 | MUST: kompres-ke-ukuran-target dibatasi iterasi (maks 8), dan melaporkan hasil terbaik + peringatan `TARGET_NOT_REACHED` bila gagal. |
| P-11 | SHOULD: progress dilaporkan pada tahap bermakna (`validating`, `processing`, `verifying`, `previewing`), bukan persentase palsu. |
| P-12 | MUST: metadata gambar dihapus hanya jika diminta; rotasi EXIF diterapkan sebelum EXIF dibuang. |
| P-13 | MUST: operasi per-file dengan banyak input memproses file berurutan dalam satu job; kegagalan satu file dicatat sebagai peringatan `FILE_FAILED` (nama + kode) dan job lanjut. Job `FAILED` hanya bila semua file gagal. Operasi gabungan (merge, zip_create) gagal seluruhnya bila ada input bermasalah. |

## C — Kode (TypeScript)

| ID | Aturan |
|---|---|
| C-01 | MUST: `strict: true`, `noUncheckedIndexedAccess: true`; tanpa `any` (pakai `unknown` + Zod). |
| C-02 | MUST: validasi di batas sistem (body API, env, opsi job, hasil engine eksternal) dengan Zod; tipe diturunkan dari skema (`z.infer`). |
| C-03 | MUST: error domain memakai `AppError(code, userMessage, { cause, details })`. `code` dari enum `ErrorCode` bersama. |
| C-04 | MUST: tidak menelan error (`catch {}` kosong dilarang). Log + lempar ulang atau petakan ke `AppError`. |
| C-05 | SHOULD: fungsi murni dan kecil; efek samping (IO, exec) dibungkus modul tersendiri agar mudah di-mock. |
| C-06 | MUST: tidak ada `console.log` di kode produksi; gunakan `logger` (pino). |
| C-07 | MUST: konfigurasi dibaca sekali di `config.ts` (Zod-validated env); modul lain tidak membaca `process.env` langsung. |
| C-08 | SHOULD: operasi stream untuk file besar; jangan memuat seluruh file ke memori (`readFile`) kecuali kecil dan dibatasi. |
| C-09 | MUST: tidak ada dependency sirkular antar workspace; arah impor: `web`/`worker` → `core` → `db` (tidak sebaliknya). |
| C-10 | SHOULD: komentar menjelaskan alasan; hindari komentar yang mengulang kode. |

## A — API

| ID | Aturan |
|---|---|
| A-01 | MUST: format error seragam `{ "error": { "code": "...", "message": "...", "details"?: ... } }` dengan status HTTP sesuai. |
| A-02 | MUST: semua endpoint kecuali `/api/health` dan `/api/auth/login` membutuhkan sesi valid. |
| A-03 | MUST: body/query divalidasi Zod; ID berupa UUID divalidasi sebelum query DB. |
| A-04 | SHOULD: daftar memakai pagination cursor (`limit` default 20, maks 100). |
| A-05 | MUST: upload memakai streaming multipart (busboy) dengan batas ukuran dan jumlah file yang ditegakkan saat streaming, bukan setelah selesai. |

## D — Database

| ID | Aturan |
|---|---|
| D-01 | MUST: perubahan skema hanya lewat migrasi Prisma yang di-commit; tidak ada edit manual di DB produksi. |
| D-02 | MUST: kolom waktu `timestamptz`; ID `uuid`; kunci asing dengan `onDelete` eksplisit. |
| D-03 | MUST: indeks untuk `Job(status, createdAt)`, `StoredFile(expiresAt)`, `StoredFile(jobId)`. |
| D-04 | SHOULD: hapus data = soft-mark `deletedAt` lalu cleanup service menghapus file fisik dan baris. |

## U — UI/UX

| ID | Aturan |
|---|---|
| U-01 | MUST: setiap tool menggunakan `ToolPage` generik yang digerakkan katalog; jangan menyalin halaman per tool. |
| U-02 | MUST: tiap layar punya state **loading, kosong, error, sukses**. |
| U-03 | MUST: opsi dan batasan (format, ukuran maks) terlihat sebelum proses dimulai. |
| U-04 | MUST: peringatan fidelity ditampilkan untuk operasi berisiko (mis. PDF→Word, target ukuran tidak tercapai). |
| U-05 | MUST: aksesibilitas — elemen interaktif dapat difokus, label jelas, kontras AA, status tidak hanya lewat warna, mendukung `prefers-reduced-motion`. |
| U-06 | SHOULD: teks UI dari satu modul `messages/id.ts` agar mudah dikelola. |

## T — Test

| ID | Aturan |
|---|---|
| T-01 | MUST: setiap adapter punya unit test dengan fixture nyata dari `tests/fixtures/` (bukan hanya mock). |
| T-02 | MUST: setiap operasi punya integration test: buat job → worker → verifikasi output → cleanup bersih. |
| T-03 | MUST: bug yang diperbaiki mendapat regression test. |
| T-04 | MUST: test tidak boleh dilemahkan/dihapus untuk meloloskan build. |
| T-05 | SHOULD: test yang butuh engine berat diberi tag `@engine` dan dapat dilewati di CI cepat. |

## G — Git dan dependency

| ID | Aturan |
|---|---|
| G-01 | MUST: Conventional Commits; satu perubahan logis per commit; PR kecil (idealnya satu item backlog). |
| G-02 | MUST: dependency baru dicatat di PR: alasan, lisensi, dukungan `linux/arm64`, ukuran, aktivitas maintainer. |
| G-03 | MUST: versi dependency dipin lewat lockfile; image Docker dipin ke tag minor (hindari `latest`). |
| G-04 | MUST: update image/engine (Gotenberg, Ghostscript) diikuti jalannya corpus test. |
| G-05 | MUST: lisensi copyleft kuat (AGPL/GPL) dicatat di `DECISIONS.md` beserta implikasinya. |

## Dok — Dokumentasi

| ID | Aturan |
|---|---|
| Dok-01 | MUST: perubahan perilaku memperbarui dokumen terkait di PR yang sama. |
| Dok-02 | MUST: keputusan arsitektur penting ditulis sebagai ADR singkat di `DECISIONS.md`. |
| Dok-03 | SHOULD: contoh perintah di dokumen harus bisa dijalankan apa adanya. |
