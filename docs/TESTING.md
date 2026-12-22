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

- Integration memakai database terpisah; E2E memakai database internal Compose `berkasly_test`, dengan project dan volume khusus per run/checkout. Jangan publish port database ke host; jalankan seeding melalui `docker compose exec`. Cleanup menggunakan `docker compose -p "$COMPOSE_PROJECT_NAME" -f docker-compose.yml -f docker-compose.e2e.yml down -v` dan hanya menghapus resource project test tersebut.
- Gotenberg ikut stack E2E lewat profile `test` (`docker-compose.e2e.yml`, tidak pernah dimuat di produksi). Service `storage-init` hanya pada profile ini dan menyelaraskan pemilik volume test untuk UID web/worker `10001`; volume produksi tidak disentuh.
- Fixture upload Playwright di-resolve dari root repo oleh `repoFixture`, sehingga runner container memakai file yang sama tanpa bergantung pada working directory-nya.
- Jalankan juga **sekali di VPS ARM64 sebenarnya** pada setiap milestone (`infra/scripts/check-arm64.sh` + corpus), karena perilaku/codec bisa berbeda dari mesin dev.

## 6.1 E2E Playwright (M4-05)

Paket `e2e/` berisi tiga alur (dijalankan `workers: 1` agar saling tidak menimpa data):

1. `doc-to-pdf.spec.ts` — login → upload `docx-benchmark-1-page.docx` → DOCX→PDF → preview PDF.js → download arsip ZIP → pin file → hapus job di riwayat.
2. `image-compress.spec.ts` — kompres JPEG (`image-exif-orientation-6.jpg`) → slider perbandingan asli/hasil bisa digeser.
3. `pdf-merge.spec.ts` — gabungkan dua PDF minimal (dibuat deterministik di test, tanpa fixture biner) → preview 2 halaman.
4. `a11y.spec.ts` — axe WCAG 2.1 A/AA pada login, beranda, pengaturan, riwayat, dan tool di dua tema; tes fokus keyboard, skip link, kontrol tema/menu, metadata halaman, serta `prefers-reduced-motion`.

Menjalankan lokal (butuh Docker; stack meniru produksi):

```bash
# Jalankan dari checkout terpisah dengan .env khusus test; jangan gunakan nama project `berkasly`.
export COMPOSE_PROJECT_NAME=berkasly-e2e-local
export E2E_WEB_PORT=13100
export E2E_OWNER_EMAIL=owner@e2e.test
export E2E_OWNER_PASSWORD=e2e-owner-password
owner_password_hash=$(cd e2e && node --input-type=module -e 'import { hash } from "@node-rs/argon2"; console.log(await hash(process.env.E2E_OWNER_PASSWORD, { algorithm: 2, memoryCost: 65536, timeCost: 3, parallelism: 4 }))')
sed -e 's|^OWNER_EMAIL=.*|OWNER_EMAIL=owner@e2e.test|' \
    -e "s|^OWNER_PASSWORD_HASH=.*|OWNER_PASSWORD_HASH='$owner_password_hash'|" \
    -e 's|^SESSION_SECRET=.*|SESSION_SECRET=e2e-session-secret-0123456789abcdef|' \
    -e 's|^APP_DOMAIN=.*|APP_DOMAIN=berkasly.local|' \
    -e 's|^CADDY_BIND_IP=.*|CADDY_BIND_IP=127.0.0.1|' .env.example > .env
docker compose --profile test -p "$COMPOSE_PROJECT_NAME" -f docker-compose.yml -f docker-compose.e2e.yml up -d --build postgres redis gotenberg web worker
docker compose --profile test -p "$COMPOSE_PROJECT_NAME" -f docker-compose.yml -f docker-compose.e2e.yml run --rm --entrypoint sh -e HOME=/tmp worker -c 'cd packages/db && npx prisma migrate deploy'
docker compose --profile test -p "$COMPOSE_PROJECT_NAME" -f docker-compose.yml -f docker-compose.e2e.yml exec -T postgres \
  psql -v ON_ERROR_STOP=1 -v email="$E2E_OWNER_EMAIL" -v password_hash="$owner_password_hash" \
  -U berkasly -d berkasly_test <<'SQL'
INSERT INTO "User" ("id", "email", "passwordHash", "createdAt")
VALUES (gen_random_uuid(), :'email', :'password_hash', now())
ON CONFLICT ("email") DO UPDATE SET "passwordHash" = EXCLUDED."passwordHash";
SQL
E2E_BASE_URL="http://127.0.0.1:$E2E_WEB_PORT" pnpm --filter @berkasly/e2e test
```

Job CI `e2e` (setelah `quality` hijau) typecheck file Playwright, lalu menjalankan stack Compose profile `test` dengan project unik. Project itu memisahkan semua container dan volume; PostgreSQL hanya diakses lewat `docker compose exec` tanpa host port. CI menyalakan PostgreSQL, Redis, dan web lebih dulu, kemudian menunggu health web maksimal dua menit sebelum migrasi membangun image worker dan layanan Gotenberg dimulai. Ini menjaga startup web dari kontensi proses worker/Gotenberg; migrasi dijalankan dengan `--no-deps` agar Compose tidak menyalakan dependensi worker lebih awal. Jika health timeout, workflow mencetak status dan log web, PostgreSQL, serta Redis dan state container web. Setelah migrasi dan seed owner, CI mengonfirmasi web masih sehat, baru menyalakan worker (yang memulai Gotenberg sebagai dependency) sebelum browser tests. Chromium dipasang sebelum audit axe/keyboard dan alur operasi; laporan Playwright diunggah sebagai artefak saat gagal. Kredensial owner diset lewat `E2E_OWNER_EMAIL`/`E2E_OWNER_PASSWORD`, di-hash dengan profil Argon2id yang sama seperti `hashOwnerPassword`, lalu di-seed ke database test via `psql`.

## 7. Benchmark

`tools/bench` mengukur untuk setiap fixture: durasi, ukuran in/out, jumlah halaman PDF, dan peak RSS container bila Docker mendeteksi container Gotenberg. `pnpm bench:docx` menjalankan DOCX 1, 10, dan 50 halaman melalui Gotenberg lalu menulis hasil ke `docs/bench/<tanggal>.md`. `pnpm bench:image` menjalankan kelima operasi gambar (`convert`, `resize`, `compress`, `strip_metadata`, `to_pdf`) pada fixture corpus dan fixture JPEG 12MP yang dibuat sementara; hasil ditulis ke `docs/bench/<tanggal>-image.md` serta `docs/bench/baseline.json`, dan fixture sementara selalu dibersihkan. HEIC dicatat sebagai tidak terukur bila dukungan native tidak tersedia. Jika engine tidak tersedia, command gagal dan baseline tetap ditandai belum terukur; angka yang belum diukur tidak diperkirakan. Jalankan dari checkout yang memuat script root tersebut; checkout lama akan melaporkan `Command "bench:docx" not found`.
