# Berkasly

Aplikasi web **personal self-hosted** untuk mengonversi, mengompres, dan mengelola file —
Word/Excel/PowerPoint ke PDF, konversi & kompresi gambar, PDF tools — dengan **preview hasil sebelum download**.

> Nama kerja. Cek domain/merek sebelum dipublikasikan.

## Fitur (target MVP)

- Konversi DOCX, XLSX, PPTX, TXT → PDF
- Konversi gambar (JPG, PNG, WEBP, HEIC→JPG), resize, hapus metadata
- Kompres gambar dan PDF, termasuk **kompres ke ukuran target** (mis. < 200 KB)
- PDF: merge, split, rotate, extract halaman, reorder, PDF → gambar
- Preview PDF/gambar, perbandingan sebelum/sesudah, ukuran awal vs akhir
- Batch upload, download ZIP, riwayat dengan opsi pin
- Satu akun owner, storage privat, retensi otomatis

Daftar lengkap dan status ada di [`docs/BACKLOG.md`](docs/BACKLOG.md).

## Quick start (setelah M0 selesai)

```bash
cp .env.example .env           # isi secret
docker compose up -d postgres redis gotenberg
pnpm install
pnpm db:migrate
pnpm dev                       # http://localhost:3000
```

Stack lengkap (produksi) lewat Docker Compose: lihat [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## Dokumentasi

| Dokumen | Isi |
|---|---|
| [AGENTS.md](AGENTS.md) | Panduan untuk AI agent & kontributor |
| [docs/PRD.md](docs/PRD.md) | Kebutuhan produk |
| [docs/BACKLOG.md](docs/BACKLOG.md) | Backlog per milestone + acceptance criteria |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Arsitektur & alur job |
| [docs/CODE_STRUCTURE.md](docs/CODE_STRUCTURE.md) | Struktur repo & kontrak modul |
| [docs/RULES.md](docs/RULES.md) | Aturan kode, keamanan, processing |
| [docs/PROCESSING_ENGINES.md](docs/PROCESSING_ENGINES.md) | Matriks format/operasi, limit, timeout |
| [docs/DATABASE.md](docs/DATABASE.md) | Skema database |
| [docs/API.md](docs/API.md) | Spesifikasi endpoint |
| [docs/SECURITY.md](docs/SECURITY.md) | Threat model & retensi |
| [docs/UI_UX.md](docs/UI_UX.md) | Sitemap, halaman, komponen |
| [docs/TESTING.md](docs/TESTING.md) | Strategi test & sample corpus |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Deploy, resource, backup |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Log keputusan arsitektur (ADR) |
| [docs/PROMPTS.md](docs/PROMPTS.md) | Prompt siap pakai untuk sesi AI agent |

## Lisensi

Pribadi/privat. Periksa lisensi dependency (mis. Ghostscript AGPL) sebelum membagikan layanan ke pihak lain.
