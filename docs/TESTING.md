# TESTING

## 1. Piramida test

| Level | Alat | Cakupan | Kapan jalan |
|---|---|---|---|
| Unit | Vitest | Validasi (magic bytes, limit), parser rentang halaman, algoritma target-size (dengan adapter palsu), state machine, StorageDriver (path-safety), config | Tiap commit |
| Adapter | Vitest + fixture nyata + engine terpasang | Tiap adapter: input valid, input rusak, di atas limit, timeout, verifikasi output | PR, tag `@engine` |
| Integration | Vitest + Postgres/Redis/Gotenberg (Compose) | Buat job → worker → output terverifikasi → cleanup bersih | PR/nightly |
| E2E | Playwright | Login, upload, jalankan tool, preview muncul, download, pin, hapus | PR (job CI `e2e`) & sebelum rilis |
| Keamanan | Skrip + test khusus | Lihat §4 | Sebelum rilis & setelah ubah upload/storage |
| Performa | `tools/bench` | Waktu dan peak RAM per operasi/fixture | Setelah ubah engine, tiap milestone |

## 2. Sample corpus (`tests/fixtures/`)

Setiap file kecil (<2 MB; yang lebih besar dibuat oleh skrip generator). Daftar dikelola di `tests/fixtures/manifest.json` (nama, tipe, tujuan, ekspektasi) dan diverifikasi `pnpm corpus:check`.

| Kategori | Fixture |
|---|---|
| DOCX | teks sederhana; tabel; gambar tertanam; font kustom (Calibri/Arial/Times New Roman); header/footer; 50 halaman; terproteksi password; rusak |
| XLSX | satu sheet; banyak sheet; sheet sangat lebar; formula; print area |
| PPTX | 5 slide teks; gambar besar; font khusus |
| TXT | UTF-8; Unicode/emoji; baris sangat panjang; kosong (0 byte) |
| Gambar | JPEG (EXIF rotasi 6); PNG transparan; WEBP; HEIC dari iPhone; 12 MP; >100 MP (generated); GIF animasi (ditolak/diabaikan sesuai aturan); SVG (ditolak untuk input langsung di M2) |
| PDF | teks 1 halaman; 100 halaman; scan besar (banyak gambar); terenkripsi; rusak; sudah terkompresi (tidak bisa mengecil); halaman rotasi campuran |
| Berbahaya | `.pdf` yang isinya EXE; `.docx` dengan ekstensi `.jpg`; ZIP traversal (`../evil`); zip bomb kecil (rasio tinggi, aman diuji); nama file `"; rm -rf /"`; nama 300 karakter |

Aturan: jangan memakai dokumen pribadi/rahasia sebagai fixture.

## 3. Tes per operasi (minimum)

- **Sukses:** output lolos verifikasi (P-03), ukuran sesuai ekspektasi (kompres < asli untuk fixture yang bisa dikompres).
- **Input salah:** tipe tidak didukung, file rusak, terproteksi password → `AppError` dengan kode tepat, tanpa crash, workDir bersih.
- **Limit:** melebihi ukuran/halaman/piksel → kode tepat.
- **Timeout/cancel:** child process mati, tidak ada proses yatim (`pgrep`), workDir bersih.
- **Idempotensi:** jalankan ulang job → tidak ada output ganda.
- **Target-size:** target mudah, sulit, mustahil → hasil/peringatan sesuai kontrak.

## 4. Test keamanan

| Kasus | Ekspektasi |
|---|---|
| Akses `/api/files/:id/download` tanpa sesi | 401 |
| File milik job lain / UUID acak | 404 |
| Upload ekstensi menipu | Ditolak `TYPE_MISMATCH` |
| Nama file berisi `../` atau karakter kontrol | Disanitasi, tidak memengaruhi path disk |
| ZIP berisi `../evil` / symlink / rasio tinggi | Ditolak, tidak ada file tertulis di luar workDir |
| Login brute force | 429 setelah ambang; log `AuditEvent` |
| POST tanpa CSRF/Origin salah | 403 |
| Preview file dengan konten aktif | Header CSP sandbox + nosniff ada |
| Port internal | `nmap`/`ss` dari luar: hanya 80/443 |

## 5. Cakupan dan gerbang kualitas

- Skrip `pnpm test:security` menjalankan test akses, autentikasi, CSRF, upload/magic-byte, file streaming, preview, ZIP, dan storage yang dirujuk di §4. CI menjalankannya sebagai langkah terpisah setelah test normal.
- Gerbang PR: `lint`, `typecheck`, unit + adapter + integration (yang relevan) hijau, `test:security` hijau, dan job `e2e` (Playwright terhadap stack profile `test`) hijau.
- Target cakupan awal: ≥ 80% baris untuk `packages/core` (validation, adapters, jobs); UI diukur lewat e2e alur utama.
- Regresi: setiap bug → test (T-03).
- Update engine/image: jalankan seluruh corpus + bench dan bandingkan dengan baseline (`tools/bench/baseline.json`).

## 6. Data uji dan lingkungan

- Integration memakai database terpisah; e2e memakai database `berkasly_test` (overlay Compose, dibersihkan tiap run via `docker compose down -v`).
- Gotenberg ikut stack E2E lewat profile `test` (`docker-compose.e2e.yml`, tidak pernah dimuat di produksi).
- Jalankan juga **sekali di VPS ARM64 sebenarnya** pada setiap milestone (`infra/scripts/check-arm64.sh` + corpus), karena perilaku/codec bisa berbeda dari mesin dev.

## 6.1 E2E Playwright (M4-05)

Paket `e2e/` berisi tiga alur (dijalankan `workers: 1` agar saling tidak menimpa data):

1. `doc-to-pdf.spec.ts` — login → upload `docx-benchmark-1-page.docx` → DOCX→PDF → preview PDF.js → download arsip ZIP → pin file → hapus job di riwayat.
2. `image-compress.spec.ts` — kompres JPEG (`image-exif-orientation-6.jpg`) → slider perbandingan asli/hasil bisa digeser.
3. `pdf-merge.spec.ts` — gabungkan dua PDF minimal (dibuat deterministik di test, tanpa fixture biner) → preview 2 halaman.

Menjalankan lokal (butuh Docker; stack meniru produksi):

```bash
# .env dari .env.example, lalu:
docker compose --profile test -f docker-compose.yml -f docker-compose.e2e.yml up -d --build postgres redis gotenberg web worker
docker compose --profile test -f docker-compose.yml -f docker-compose.e2e.yml run --rm --entrypoint sh -e HOME=/tmp worker -c 'cd packages/db && npx prisma migrate deploy'
E2E_DATABASE_URL=postgresql://berkasly:<password>@127.0.0.1:5433/berkasly_test node e2e/seed.mjs
pnpm test:e2e   # E2E_BASE_URL default http://127.0.0.1:3100
```

CI menjalankan job `e2e` (setelah job `quality` hijau) terhadap stack Compose profile `test` yang sama; laporan Playwright diunggah sebagai artefak saat gagal. Kredensial owner E2E di-set lewat env `E2E_OWNER_EMAIL`/`E2E_OWNER_PASSWORD` dan di-seed oleh `e2e/seed.mjs` (hash argon2id profil sama dengan `hashOwnerPassword`).

## 7. Benchmark

`tools/bench` mengukur untuk setiap fixture: durasi, ukuran in/out, jumlah halaman PDF, dan peak RSS container bila Docker mendeteksi container Gotenberg. `pnpm bench:docx` menjalankan DOCX 1, 10, dan 50 halaman melalui Gotenberg lalu menulis hasil ke `docs/bench/<tanggal>.md`. `pnpm bench:image` menjalankan kelima operasi gambar (`convert`, `resize`, `compress`, `strip_metadata`, `to_pdf`) pada fixture corpus dan fixture JPEG 12MP yang dibuat sementara; hasil ditulis ke `docs/bench/<tanggal>-image.md` serta `docs/bench/baseline.json`, dan fixture sementara selalu dibersihkan. HEIC dicatat sebagai tidak terukur bila dukungan native tidak tersedia. Jika engine tidak tersedia, command gagal dan baseline tetap ditandai belum terukur; angka yang belum diukur tidak diperkirakan. Jalankan dari checkout yang memuat script root tersebut; checkout lama akan melaporkan `Command "bench:docx" not found`.
