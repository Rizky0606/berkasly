# PROMPTS — Kumpulan Prompt untuk Sesi Agent

Prompt siap pakai untuk AI coding agent (Claude Code, Codex, Cursor, dll.).
Taruh isi paket dokumen di root repo, buka sesi agent di folder itu, lalu tempel prompt yang sesuai.
Ganti nilai dalam `{kurung kurawal}`.

Prinsip: **satu sesi = satu item backlog**, rencana dulu untuk item M/L, selalu akhiri dengan lint + typecheck + test hijau.

## Daftar isi

1. Kickoff — M0-01
2. Template item backlog
3. Item M0-04 (Dockerfile & Compose di ARM64)
4. Review sebelum merge
5. Perbaikan bug dengan regression test
6. Evaluasi engine / ADR
7. Penutup milestone
8. Audit sinkronisasi dokumen ↔ kode
9. Urutan sesi M0
10. Tips

---

## 1. Kickoff — M0-01 (inisialisasi monorepo)

```text
Kamu adalah engineer yang membangun proyek "Berkasly" bersama saya.

Langkah awal, sebelum menulis kode apa pun:
1. Baca AGENTS.md sampai habis, lalu baca docs/PRD.md, docs/CODE_STRUCTURE.md, docs/RULES.md, dan docs/BACKLOG.md (bagian M0).
2. Jangan menulis kode untuk item selain yang saya sebut di bawah.

Tugas sesi ini: kerjakan item M0-01 "Inisialisasi monorepo" di docs/BACKLOG.md.

Ketentuan:
- Ikuti struktur folder di docs/CODE_STRUCTURE.md §1 dan script root di §3. Buat hanya kerangka yang dibutuhkan M0-01 (workspace, konfigurasi, paket kosong dengan satu file placeholder dan satu test); jangan mengimplementasikan fitur.
- Gunakan versi stabil terbaru Node.js LTS, pnpm, TypeScript, Next.js, Vitest, dan ESLint. Cek versi terkini lewat dokumentasi resmi atau registry, jangan mengandalkan ingatan, lalu catat versi yang kamu pilih.
- TypeScript strict dengan noUncheckedIndexedAccess; alias @berkasly/core dan @berkasly/db.
- Tambahkan workflow CI (GitHub Actions) yang menjalankan lint, typecheck, dan test.
- .gitignore harus mengecualikan .env, data/, node_modules, dan artefak build.
- Dokumen di docs/ sudah ada; jangan menimpanya. Jika kamu menemukan ketidaksesuaian antara dokumen dan kenyataan (mis. versi tool), perbarui dokumen terkait dan sebutkan di ringkasan.

Cara kerja:
1. Tulis rencana singkat: file yang akan dibuat, versi yang dipilih, asumsi.
2. Setelah rencana saya setujui, implementasikan.
3. Jalankan: pnpm install && pnpm lint && pnpm typecheck && pnpm test, dan pastikan semuanya hijau.
4. Centang acceptance criteria M0-01 di docs/BACKLOG.md yang benar-benar terpenuhi.
5. Akhiri dengan ringkasan: apa yang berubah, cara menguji, asumsi/risiko, dan dokumen yang diperbarui.

Jangan menambah dependency di luar kebutuhan M0-01. Setiap dependency baru harus kamu catat beserta alasan, lisensi, dan dukungan linux/arm64.
```

---

## 2. Template item backlog

Dipakai untuk semua item setelah M0-01.

```text
Lanjutkan proyek Berkasly. Baca AGENTS.md dan docs/RULES.md bila belum, lalu baca item {ID} "{judul}" di docs/BACKLOG.md beserta dokumen yang dirujuknya.

Kerjakan HANYA item {ID}. Jangan memperluas scope.

Alur:
1. Tulis rencana singkat (file yang disentuh, asumsi, risiko) dan tunggu persetujuan saya untuk item ukuran M atau L.
2. Implementasikan dengan test (unit/integration sesuai docs/TESTING.md).
3. Jalankan pnpm lint && pnpm typecheck && pnpm test sampai hijau.
4. Pastikan Definition of Done di AGENTS.md §8 terpenuhi, centang acceptance criteria yang tercapai di docs/BACKLOG.md, dan perbarui dokumen yang terdampak.
5. Ringkas: perubahan, cara menguji, asumsi/risiko, hal yang perlu saya putuskan.

Jika ada hal ambigu, pilih opsi paling sederhana dan aman, tulis asumsinya, jangan diam-diam mengubah desain. Jika kamu merasa perlu menyimpang dari aturan di docs/RULES.md atau menambah engine/dependency besar, berhenti dan tanyakan dulu (atau usulkan ADR di docs/DECISIONS.md).
```

Variasi untuk dua item kecil sekaligus (hanya bila keduanya S/M dan saling berkaitan, mis. M0-02 + M0-03):

```text
Kerjakan item {ID-1} dan {ID-2} secara berurutan di sesi ini, sebagai dua commit terpisah. Selesaikan dan verifikasi {ID-1} (lint, typecheck, test hijau) sebelum mulai {ID-2}. Ikuti alur dan aturan yang sama seperti template item backlog.
```

---

## 3. Item M0-04 — Dockerfile & Compose di ARM64

Dockerfile `web` dan `worker` belum ada di paket; item ini membuatnya. Paling baik dijalankan **langsung di VPS** (atau mesin ARM64) agar build dan hasilnya benar-benar teruji.

```text
Lanjutkan proyek Berkasly. Baca AGENTS.md, docs/RULES.md, docs/DEPLOYMENT.md, docs/CODE_STRUCTURE.md, lalu item M0-04 di docs/BACKLOG.md.

Kerjakan HANYA M0-04. Dockerfile belum ada, jadi buat:
- infra/docker/web.Dockerfile: multi-stage, build Next.js (output standalone), user non-root, tanpa devDependencies di image akhir.
- infra/docker/worker.Dockerfile: multi-stage; image akhir harus berisi ghostscript, qpdf, poppler-utils, libheif-examples (heif-convert), font umum (Carlito, Liberation, DejaVu), dan runtime Node untuk apps/worker; user non-root.
- infra/scripts/check-arm64.sh: mencetak uname -m, arsitektur image, dan versi gs, qpdf, pdftoppm, heif-convert, serta versi libvips dari Sharp; keluar dengan kode non-nol bila ada yang hilang.
- Sesuaikan docker-compose.yml dan Caddyfile yang sudah ada bila perlu (healthcheck worker membutuhkan dist/healthcheck.js; buat file itu atau ubah healthcheck dengan alasan yang jelas).

Batasan:
- Pin tag image dasar ke versi minor yang tersedia untuk linux/arm64; verifikasi tag-nya benar-benar ada sebelum dipakai.
- Verifikasi flag Gotenberg di compose dengan `gotenberg --help` pada versi yang dipakai; perbaiki yang tidak valid.
- Jangan mem-publish port selain Caddy. Jangan memakai docker-compose.override.yml untuk produksi.

Verifikasi yang harus kamu jalankan dan laporkan hasilnya:
1. `docker compose -f docker-compose.yml build` sukses di arm64.
2. `docker compose -f docker-compose.yml up -d` lalu `ps`: semua service healthy.
3. `infra/scripts/check-arm64.sh` lulus.
4. `ss -tlnp` menunjukkan hanya 80/443 yang terbuka di host.
5. Catat nproc dan free -h VPS di bagian "Spesifikasi aktual" docs/DEPLOYMENT.md.

Tulis rencana dulu dan tunggu persetujuan saya sebelum mengedit file. Akhiri dengan ringkasan, hasil keenam verifikasi, dan hal yang perlu saya putuskan.
```

---

## 4. Review sebelum merge

```text
Lakukan code review untuk perubahan di branch {nama-branch} terhadap main, untuk item {ID}.

Periksa berurutan:
1. Kesesuaian dengan acceptance criteria {ID} di docs/BACKLOG.md dan Definition of Done di AGENTS.md §8.
2. Pelanggaran docs/RULES.md (sebut ID aturan, mis. S-01, P-02, C-04).
3. Keamanan: input tidak tepercaya, path/nama file, eksekusi proses, header respons, kebocoran detail error.
4. Keandalan: cleanup di finally, pembatalan, timeout, kasus gagal, idempotensi.
5. Kualitas test: apakah test benar-benar menguji perilaku (fixture nyata) dan bukan hanya mock; apakah kasus tepi tercakup.
6. Dokumentasi yang seharusnya diperbarui tetapi belum.

Jangan mengubah kode. Keluarkan temuan dikelompokkan: Blocker, Sebaiknya diperbaiki, Opsional, masing-masing dengan lokasi file/baris dan saran perbaikan konkret. Akhiri dengan rekomendasi: boleh merge / perlu perbaikan.
```

---

## 5. Perbaikan bug dengan regression test

```text
Ada bug di Berkasly:
Gejala: {apa yang terjadi}
Yang diharapkan: {apa yang seharusnya terjadi}
Langkah reproduksi / file contoh: {langkah, atau path fixture}
Log/pesan error: {tempel, tanpa data sensitif}

Alur:
1. Reproduksi dulu dengan test yang gagal (tambahkan fixture bila perlu; jangan memakai dokumen pribadi).
2. Cari akar masalah; jelaskan dengan singkat sebelum mengubah kode.
3. Perbaiki seminimal mungkin sesuai docs/RULES.md; jangan refactor di luar kebutuhan.
4. Pastikan test baru lulus, lalu jalankan pnpm lint && pnpm typecheck && pnpm test.
5. Periksa apakah bug yang sama bisa muncul di operasi/adapter lain dan laporkan.
6. Perbarui dokumen bila perilaku berubah. Ringkas: akar masalah, perbaikan, test, risiko.
```

---

## 6. Evaluasi engine / ADR

Untuk item seperti M2-07 (image→PDF), M5-01 (Rust), M5-02 (OCR), M5-03 (PDF→Office), M4-08 (ClamAV).

```text
Tugas: evaluasi {topik/engine} untuk Berkasly dan tulis ADR, BUKAN implementasi final.

Konteks wajib dibaca: docs/PRD.md, docs/ARCHITECTURE.md, docs/PROCESSING_ENGINES.md, docs/DECISIONS.md, dan item {ID} di docs/BACKLOG.md.

Langkah:
1. Daftar kandidat (maksimal 3) beserta alasan; cek dokumentasi resmi terkini untuk versi, lisensi, dan dukungan linux/arm64 — jangan mengandalkan ingatan.
2. Buat prototipe kecil/skrip uji di tools/bench atau tools/spike (di luar kode produksi) dan jalankan terhadap fixture di tests/fixtures. Ukur: waktu, peak RAM, ukuran/kualitas output, kemudahan operasi.
3. Jalankan di arsitektur ARM64 bila memungkinkan; jika tidak bisa, nyatakan jelas bagian mana yang belum teruji.
4. Tulis ADR baru di docs/DECISIONS.md memakai template di akhir file: konteks, alternatif, keputusan, konsekuensi, bukti (angka benchmark).
5. Jika keputusan menambah service/engine, usulkan perubahan pada PROCESSING_ENGINES.md dan anggaran RAM di DEPLOYMENT.md tanpa menerapkannya.

Berikan rekomendasi yang jelas beserta risiko yang tersisa. Jangan menambah dependency ke paket produksi pada sesi ini.
```

---

## 7. Penutup milestone

```text
Saya ingin menutup milestone {M?} untuk Berkasly. Lakukan verifikasi, jangan menambah fitur baru.

1. Baca bagian milestone {M?} di docs/BACKLOG.md. Daftar setiap item beserta status acceptance criteria; tandai yang belum terpenuhi atau tidak punya bukti (test/log).
2. Periksa kriteria "Exit" milestone dan nyatakan lulus/tidak untuk tiap poin dengan bukti.
3. Jalankan pnpm lint && pnpm typecheck && pnpm test (dan test:e2e bila relevan) dan laporkan hasilnya.
4. Jalankan tools/corpus-check dan tools/bench (bila sudah ada); bandingkan dengan baseline dan catat hasilnya di docs/bench/.
5. Periksa tidak ada sisa temp file/proses yatim setelah seluruh test.
6. Audit dokumen: apakah PRD, API, PROCESSING_ENGINES, DATABASE, dan DEPLOYMENT sesuai perilaku aktual? Perbaiki yang tidak sesuai.
7. Laporkan: ringkasan pencapaian, utang teknis, risiko, dan usulan prioritas milestone berikutnya. Jangan menandai milestone selesai bila ada kriteria yang belum terbukti.
```

---

## 8. Audit sinkronisasi dokumen ↔ kode

Jalankan setiap beberapa item atau sebelum rilis.

```text
Lakukan audit sinkronisasi antara dokumen dan kode Berkasly. Jangan mengubah kode produksi.

Bandingkan:
- docs/CODE_STRUCTURE.md vs struktur repo nyata (folder, nama file, kontrak Adapter/StorageDriver).
- docs/API.md vs route handler dan skema Zod yang sebenarnya (endpoint, field, kode status, kode error).
- docs/DATABASE.md vs prisma/schema.prisma dan migrasi.
- docs/PROCESSING_ENGINES.md vs adapter yang terdaftar (operasi, limit, timeout, preset).
- .env.example vs config.ts (variabel yang hilang atau tidak terpakai).
- AGENTS.md §4 (perintah) vs script di package.json.

Keluaran: tabel ketidaksesuaian (dokumen, bagian, kenyataan di kode, usulan: perbarui dokumen atau perbaiki kode). Lalu perbarui dokumen yang jelas usang; untuk yang butuh keputusan, tanyakan dulu.
```

---

## 9. Urutan sesi M0

| Sesi | Item | Catatan |
|---|---|---|
| 1 | M0-01 | Prompt kickoff (§1) |
| 2 | M0-02 + M0-03 | Config/logger/errors, lalu skema DB; dua commit terpisah |
| 3 | M0-04 | Prompt §3; jalankan di VPS ARM64 |
| 4 | M0-05 | Autentikasi; satu sesi penuh, minta review (§4) sesudahnya |
| 5 | M0-06 + M0-07 | StorageDriver + `safeExec`; keduanya kecil dan independen |
| 6 | M0-08 + M0-09 | Magic bytes lalu upload |
| 7 | M0-10 | Job service & antrean |
| 8 | M0-11 | Worker pipeline |
| 9 | M0-12 | Cleanup retensi |
| 10 | M0-13 + M0-14 | Health & app shell |
| 11 | Penutup M0 | Prompt §7, lalu audit §8 |

Setelah M0: M1 berurutan M1-01 → M1-10; M1-01 sampai M1-03 inti pipeline, lalu UI (M1-04 sampai M1-07).

## 10. Tips

- **Mulai sesi baru per item** agar konteks bersih; dokumen sudah menyimpan konteks yang dibutuhkan.
- **Rencana dulu** untuk item M/L; setujui atau koreksi sebelum agent mengedit.
- **Review (§4) setelah item yang menyentuh keamanan atau storage** (M0-05, M0-06, M0-07, M0-08, M0-09, M3-09).
- **Uji di VPS** pada akhir tiap milestone, bukan hanya di mesin dev.
- **Jika agent melenceng**, kembalikan dengan: "Berhenti. Baca ulang AGENTS.md §5 dan item {ID}. Tunjukkan perubahan di luar scope item ini dan batalkan."
- **Catat keputusan** di `DECISIONS.md` saat memilih opsi non-default atau menyetel angka (concurrency, limit).
