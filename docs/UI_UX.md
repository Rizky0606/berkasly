# UI / UX

Prinsip: **upload → pilih opsi → proses → periksa → download**. Sederhana, cepat, terlihat jelas apa yang terjadi.

## 1. Sitemap

```text
/login
/                      Beranda: pencarian tool, kategori, tool populer, area upload cepat
/tools/[slug]          Halaman tool (generik): upload + opsi + proses
/jobs/[id]             Result workspace: status, preview, perbandingan, download
/history               Riwayat job & file (filter, pin, hapus)
/settings              (M4) Retensi default, sesi aktif, ganti password, 2FA (M4-07)
```

Kategori navigasi: **Dokumen**, **Gambar**, **PDF**, **Kompres**, (M6: **AI**).

## 2. Katalog tool (slug)

| Kategori | Slug | Operasi |
|---|---|---|
| Dokumen | `word-to-pdf`, `excel-to-pdf`, `powerpoint-to-pdf`, `text-to-pdf` | `doc.to_pdf` |
| Gambar | `convert-image`, `resize-image`, `compress-image`, `heic-to-jpg`, `remove-metadata`, `image-to-pdf` | `image.*` |
| PDF | `merge-pdf`, `split-pdf`, `extract-pdf-pages`, `rotate-pdf`, `reorder-pages`, `pdf-to-images` | `pdf.*` |
| Kompres | `compress-pdf`, `compress-to-size`, `zip-files`, `unzip` | `pdf.compress`, `compress.target_size`, `archive.*` |

Satu slug dapat memakai operasi yang sama dengan preset opsi berbeda (mis. `heic-to-jpg` = `image.convert` dengan input HEIC dan output JPEG).

## 3. Halaman tool (`ToolPage`)

Tata letak desktop (dua kolom), mobile (satu kolom bertumpuk):

```text
┌ Judul tool + deskripsi singkat + batasan (format, ukuran maks)   ┐
│ ┌──────── Dropzone ────────┐  ┌──────── Opsi ────────────────┐   │
│ │ seret file / pilih file  │  │ form dari skema opsi         │   │
│ │ daftar file + hapus      │  │ ringkasan: "3 file, 12,4 MB" │   │
│ └──────────────────────────┘  │ [ Proses ]                   │   │
│                               └──────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────┘
```

Perilaku:
- Validasi klien instan (ekstensi/ukuran) **dan** validasi server (otoritatif).
- Progress upload per file; tombol Proses aktif setelah semua upload selesai. Unggah ulang atau hapus file yang gagal sebelum memproses batch.
- Setelah job dibuat, pindah ke `/jobs/[id]`.

## 4. Result workspace (`/jobs/[id]`)

Bagian dari atas ke bawah:
1. **Status**: QUEUED (posisi antrean), RUNNING (tahap: Memvalidasi → Memproses → Memeriksa hasil → Membuat preview), COMPLETED, FAILED, CANCELLED. Tombol Batalkan saat berjalan.
2. **Peringatan** (kuning, teks jelas): mis. "Target 200 KB tidak tercapai; hasil terkecil 238 KB", "Hasil tidak lebih kecil dari asli, file asli dikembalikan".
3. **Ringkasan ukuran**: `4,2 MB → 1,1 MB (−74%)`, durasi.
4. **Preview**:
   - PDF: PDF.js (navigasi halaman, zoom, thumbnail strip).
   - Gambar: viewer + **slider sebelum/sesudah** (kompres/konversi/resize); info dimensi & format.
   - Banyak output: grid kartu dengan preview kecil.
5. **Aksi**: Download (tunggal), Download semua (ZIP), Pin, Hapus, "Proses lagi dengan opsi lain" (kembali ke tool dengan file yang sama).
6. **Gagal**: pesan aman + saran (mis. "File terlindungi password"), tombol Coba lagi (hanya bila masuk akal).

## 5. Riwayat

- Daftar job terbaru (ikon operasi, nama file, status, ukuran, sisa waktu retensi).
- Filter status/operasi; aksi massal: pin, hapus.
- Indikator "Kedaluwarsa dalam 3 jam" dengan tombol Pin.
- State kosong ramah ("Belum ada riwayat. Coba kompres PDF pertamamu.").

## 6. Komponen

| Komponen | Catatan |
|---|---|
| `Dropzone` | Drag-drop + keyboard (Enter/Space), `aria-describedby` untuk batasan |
| `FileList` | Nama terpotong dengan tooltip, ukuran, hapus, urutan (drag/tombol naik-turun untuk merge/reorder) |
| `OptionsForm` | Dibangun dari JSON Schema katalog; validasi inline; nilai default aman |
| `JobStatus` | `role="status"`, `aria-live="polite"` |
| `PdfViewer` | PDF.js, lazy render halaman, batas halaman yang dimuat |
| `ImageViewer` | Zoom/pan, dukung touch |
| `BeforeAfterSlider` | Dapat dioperasikan keyboard (panah), label "Asli"/"Hasil" |
| `SizeSummary` | Angka + bar perbandingan, teks alternatif |
| `WarningList` | Ikon + teks (tidak hanya warna) |
| `PageOrderEditor` | Thumbnail halaman PDF, rotate/hapus/urutkan (M3) |

## 7. State wajib (U-02)

Setiap komponen/layar mendefinisikan: **loading** (skeleton), **kosong**, **error** (pesan + aksi), **sukses**.
Kasus tepi: file 0 byte, nama file panjang/Unicode, 10 file sekaligus, koneksi terputus saat upload, job berjalan saat tab ditutup (riwayat tetap dapat dibuka).

## 8. Desain visual

- Tema terang/gelap mengikuti sistem; token warna via CSS variables Tailwind.
- Tipografi: font sistem (tanpa font eksternal) agar cepat dan privat.
- Spasi lega, satu aksi utama per layar, tombol Proses menonjol.
- Ikon: lucide-react. Animasi minimal, hormati `prefers-reduced-motion`.
- Responsif: breakpoint mobile < 640 px; area sentuh ≥ 44 px.

## 9. Aksesibilitas (WCAG AA)

- Semua fungsi dapat dioperasikan keyboard; fokus terlihat; urutan tab logis.
- Label dan pesan error terhubung ke input (`aria-describedby`).
- Kontras teks ≥ 4,5:1; status tidak hanya warna.
- Preview punya alternatif teks (nama file, jumlah halaman, dimensi).

## 10. Teks UI

Bahasa Indonesia, ringkas, tidak teknis. Semua string di `messages/id.ts`. Contoh pesan error:

| Kode | Pesan |
|---|---|
| `FILE_TOO_LARGE` | "Ukuran file melebihi batas {max} MB." |
| `PASSWORD_PROTECTED` | "File ini dilindungi password. Buka proteksinya terlebih dahulu." |
| `CORRUPT_FILE` | "File tidak dapat dibaca. Pastikan file tidak rusak." |
| `TIMEOUT` | "Proses terlalu lama dan dihentikan. Coba file yang lebih kecil." |
| `ENGINE_FAILED` | "Konversi gagal. Coba lagi atau gunakan file lain." |
| `TARGET_NOT_REACHED` (peringatan) | "Target {target} tidak tercapai. Hasil terkecil: {actual}." |
