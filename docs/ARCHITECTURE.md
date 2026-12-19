# ARCHITECTURE

## 1. Prinsip

1. **Sederhana dulu.** Satu aplikasi web, satu worker, engine eksternal dipanggil sebagai CLI/HTTP. Tidak ada microservice.
2. **Berat di worker.** Route handler hanya validasi, simpan, dan antri.
3. **Adapter per operasi.** Engine bisa diganti/ditambah tanpa menyentuh UI atau API.
4. **Selalu verifikasi output.** Status `COMPLETED` berarti file sudah diperiksa.
5. **Bersih-bersih otomatis.** Retensi dan cleanup adalah fitur inti, bukan tambahan.
6. **Siap tumbuh.** `StorageDriver` dan adapter registry memungkinkan menambah S3/R2, Rust, atau Python tanpa refactor besar.

## 2. Diagram

```text
          Internet/Tailnet
                 │ HTTPS
            ┌────▼────┐
            │  Caddy  │  TLS, request size limit, security headers
            └────┬────┘
                 │ (jaringan internal Docker)
        ┌────────▼─────────┐        ┌───────────┐
        │  web (Next.js)   │───────▶│ PostgreSQL│  user, sesi, job, file
        │  UI + API routes │        └─────▲─────┘
        └───┬──────────┬───┘              │
   enqueue  │          │ stream           │
        ┌───▼───┐   ┌──▼───────────┐  ┌───┴──────────────┐
        │ Redis │◀──│ Local volume │◀─│ worker (Node)    │
        │BullMQ │   │ /data/...    │  │ BullMQ consumers │
        └───┬───┘   └──────────────┘  │ adapters+verify  │
            └────────────────────────▶└─┬─────┬─────┬────┘
                                        │     │     │
                              HTTP      │     │CLI  │CLI
                         ┌──────────────▼┐ ┌──▼───┐ ┌▼──────────────┐
                         │  Gotenberg    │ │Sharp │ │gs/qpdf/poppler│
                         │ (LibreOffice) │ │libheif│ └───────────────┘
                         └───────────────┘ └──────┘
```

## 3. Komponen

| Komponen | Peran | Catatan |
|---|---|---|
| Caddy | TLS, batas body, header keamanan | Satu-satunya yang membuka port publik |
| web | Halaman, auth, upload streaming, API job/file, download/preview | Node runtime (bukan edge) |
| worker | Konsumsi antrean, jalankan adapter, verifikasi, simpan, cleanup terjadwal | Image berisi gs, qpdf, poppler, libheif, font |
| PostgreSQL | Metadata | Backup `pg_dump` terjadwal |
| Redis | Backend BullMQ, rate limit login | Tanpa persistensi berat (AOF opsional) |
| Gotenberg | Office → PDF | Internal saja; 1 request bersamaan |
| Local volume | File asli, output, preview, temp | Tidak pernah dilayani statis |

## 4. Alur utama

### 4.1 Upload
1. Klien `POST /api/files` (multipart). Route handler memverifikasi sesi + CSRF.
2. Stream ke storage via busboy; batas ukuran/jumlah ditegakkan saat streaming.
3. Server mendeteksi tipe dari magic bytes, hitung SHA-256, simpan `StoredFile(role=ORIGINAL, expiresAt=now+UPLOAD_TTL)`.
4. Respons: daftar `FileDto` (id, nama, mime terdeteksi, ukuran).

### 4.2 Buat dan jalankan job
1. `POST /api/jobs {operation, inputFileIds, options}` → validasi opsi (Zod) dan `registry.resolve` (cek kecocokan tipe). Buat `Job(QUEUED)`, kirim ke antrean `heavy` atau `light` sesuai `resourceClass`.
2. Worker menjalankan alur §2.4 di `CODE_STRUCTURE.md`.
3. UI melakukan polling `GET /api/jobs/:id` (interval 1,5 dtk; backoff ke 5 dtk) sampai status akhir. (SSE opsional di M4.)
4. Saat `COMPLETED`: UI menampilkan preview output, ringkasan ukuran, peringatan, dan tombol download.

### 4.3 Download dan preview
`GET /api/files/:id/download|preview` → cek sesi → cek file milik owner dan belum kedaluwarsa → stream dari storage dengan header aman, dukung `Range` untuk preview PDF besar.

### 4.4 Pembatalan
`POST /api/jobs/:id/cancel` → tandai `CANCELLED` + kirim sinyal; worker memakai `AbortSignal` untuk menghentikan child process; `finally` membersihkan workDir.

### 4.5 Cleanup
Penjadwal (cron di worker, tiap 10 menit): 
1. File `expiresAt < now` dan `pinned = false` → hapus fisik + baris. 
2. Job `FAILED/CANCELLED` lebih dari 1 jam → hapus artefak. 
3. Direktori `WORK_DIR/*` tanpa job aktif dan lebih tua dari 1 jam → hapus. 
4. Laporkan metrik jumlah/volume terhapus.

## 5. Status job

```text
QUEUED ──▶ RUNNING ──▶ COMPLETED
   │           │
   │           ├──▶ FAILED      (errorCode + pesan aman)
   └───────────┴──▶ CANCELLED
RUNNING.stage: validating → processing → verifying → previewing
```

## 6. Konkurensi dan resource

| Kelas | Operasi | Concurrency awal |
|---|---|---|
| `heavy` | doc.to_pdf, pdf.compress, compress.target_size (PDF), OCR (M5) | **1** (semaphore `HEAVY_SLOTS=1`) |
| `light` | image.*, pdf.merge/split/rotate/extract/reorder, pdf.to_images, archive.* | 2 |

- Satu worker process; dua instance BullMQ `Worker` (heavy/light).
- Setel ulang setelah mengetahui OCPU dan hasil `tools/bench`.
- Batas memori per container di Compose (lihat `DEPLOYMENT.md`).

## 7. Skema kegagalan

| Kegagalan | Perilaku |
|---|---|
| Gotenberg tidak tersedia | `ENGINE_UNAVAILABLE`, retry maks 2 dengan backoff; lalu FAILED |
| Timeout engine | Proses dibunuh (SIGKILL grup proses), `TIMEOUT`, workDir dibersihkan |
| Worker crash saat job RUNNING | BullMQ stalled → job dikembalikan; pemeriksaan idempotensi menghapus output parsial |
| Disk hampir penuh | Upload baru ditolak (`INSUFFICIENT_STORAGE`) saat sisa < ambang; alert |
| Redis restart | Job `QUEUED` di DB dipulihkan oleh rekonsiliasi saat worker start |

## 8. Titik ekstensi (disiapkan, belum dibangun)

- **S3/R2:** implementasikan `StorageDriver`.
- **Rust/Python engine:** adapter baru yang memanggil HTTP/CLI; wajib lewat ADR + benchmark.
- **OCR/Docling:** antrean `heavy` dengan semaphore yang sama (M5).
- **AI:** modul terpisah dengan consent per dokumen (M6).
