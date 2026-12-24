# SECURITY & PRIVACY

Aplikasi memproses file yang tidak bisa dipercaya dan terpasang di server yang terhubung ke internet.
Model ancaman utama: file berbahaya, akses tak sah, penyalahgunaan resource, kebocoran data.

## 1. Aset dan aktor

| Aset | Dilindungi dari |
|---|---|
| File pengguna (asli/output) | Akses tanpa login, kebocoran lewat URL tebakan, sisa file lama |
| Server/VPS | Eksekusi kode dari file berbahaya, command injection, path traversal |
| Kredensial owner | Brute force, pencurian sesi, kebocoran di log/repo |
| Resource server | File raksasa, zip bomb, antrean membludak, disk penuh |

Aktor: penyerang anonim di internet, file berbahaya yang diunggah (juga oleh owner tanpa sadar), dependency yang dikompromikan.

## 2. Lapisan pertahanan

### 2.1 Akses
1. **Jaringan:** letakkan di balik Tailscale atau Cloudflare Access bila memungkinkan; alternatif IP allowlist di Caddy.
2. **Login:** argon2id, rate limit (5 gagal/15 menit per IP & akun), respons seragam, log `AuditEvent`.
3. **Sesi:** token acak 32 byte, cookie `HttpOnly; Secure; SameSite=Lax`, kedaluwarsa 7 hari (sliding opsional), DB menyimpan hash.
4. **CSRF:** token HMAC-SHA-256 yang diturunkan dari token sesi dengan `SESSION_SECRET`, atau `Origin` yang cocok dengan `APP_DOMAIN`, untuk semua mutasi.
5. **Opsional M4:** TOTP 2FA.

### 2.2 Upload dan validasi
- Streaming dengan batas ukuran dan jumlah saat streaming (hentikan koneksi bila melebihi).
- Deteksi tipe via magic bytes; bandingkan dengan allowlist operasi; ekstensi dan `Content-Type` klien diabaikan.
- Nama file asli disanitasi untuk tampilan dan tidak dipakai di filesystem.
- Pemeriksaan struktural: PDF (`qpdf --check`, deteksi terenkripsi), gambar (Sharp `metadata()` + `limitInputPixels`), Office (ukuran terekstrak ZIP internal wajar). PDF→Office juga menjalankan `qpdf --show-npages` sebelum engine; hanya menerima jumlah halaman positif ≤ `min(MAX_PDF_PAGES, 50)`, dengan batas output 100 MiB dan watchdog 10 menit. Batas ini pengaman operasional, bukan jaminan kapasitas.
- Ekstraksi ZIP: tolak `..`/absolut/symlink, batasi jumlah entri, rasio, dan total ukuran.
- Pemindaian malware: **tidak diaktifkan pada v1.0** (keputusan final + ukuran RAM di ADR-0011). Pemicu peninjauan: pengunggah selain owner atau instance publik; rencana aktivasi (`clamd` + `INSTREAM`, `FORBIDDEN_CONTENT`, audit `malware_detected`) ada di ADR-0011.

### 2.3 Isolasi proses
- Worker dan Gotenberg di container terpisah, non-root, `cap_drop: ALL`, `no-new-privileges`, `read_only` + `tmpfs` untuk `/tmp`.
- Gotenberg: tanpa akses internet keluar melalui network `renderer` (`internal: true`) yang hanya dipakai worker dan Gotenberg. Untuk HTML, JavaScript Chromium nonaktif; request HTTP(S) ditolak melalui deny-list dan target IP privat/publik ditolak. Pengaturan ini perlu diuji saat runtime dan bukan klaim bahwa seluruh kelas SSRF telah dibuktikan tertutup.
- Child process: tanpa shell, timeout, batas output, dan kill grup proses saat timeout/cancel.
- Batas memori/CPU per container. Konversi PDF→DOCX dan PDF→XLSX adalah pekerjaan `heavy` yang memakai semaphore heavy bersama; jangan menjalankan konversi berat di luar worker.

### 2.4 Penyajian file
- Hanya lewat route terautentikasi; tidak ada URL publik/statis; ID acak (UUID v4).
- Header: `X-Content-Type-Options: nosniff`, `Content-Disposition`, CSP `default-src 'none'; sandbox` untuk preview.
- File bertipe `image/svg+xml` tidak pernah disajikan mentah: route download maupun preview menolak streaming SVG, termasuk file asli yang diunggah; HTML hasil konversi tidak disajikan inline.
- PDF.js di klien dijalankan dengan `isEvalSupported: false` dan tanpa mengeksekusi skrip PDF.

### 2.5 SSRF
Tidak ada fitur fetch-by-URL sampai ADR menyetujui. Bila dibangun nanti: allowlist skema/host, blokir IP privat/link-local/metadata cloud (`169.254.169.254`), resolusi DNS dua kali, batas redirect, egress terkontrol.

### 2.6 Header dan transport
Caddy: TLS otomatis, HSTS, `Referrer-Policy: no-referrer`, CSP `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `Permissions-Policy` minimal, batas body (`request_body max_size`). Produksi mengikat listener ke alamat IPv4 Tailscale, bukan semua interface host.

## 3. Privasi dan retensi

| Data | Retensi default | Catatan |
|---|---|---|
| Upload asli | 24 jam (`UPLOAD_TTL_HOURS`) | Dihapus lebih awal bila pengguna menghapus |
| Output & preview | 24 jam (`OUTPUT_TTL_HOURS`) | `pinned` = tidak kedaluwarsa |
| Artefak job gagal/dibatalkan | 1 jam | Untuk debugging singkat |
| Temp/working dir | Dihapus di akhir job; sapu yatim > 1 jam | |
| Metadata job | 30 hari | Tanpa isi file |
| Log aplikasi | 14 hari | Tanpa isi file, token, atau nama file sensitif |
| Backup DB | 7 hari | Berisi metadata, bukan file |

- Tidak ada analitik/telemetri pihak ketiga.
- Fitur AI (M6): hanya dengan persetujuan **per dokumen**, menampilkan provider dan potongan yang dikirim; tidak aktif secara default.

## 4. Pengelolaan secret

- Semua dari env (`.env` tidak di-commit). Rotasi `SESSION_SECRET` membatalkan semua sesi.
- Gunakan `docker secrets` atau file env dengan izin `600` di VPS.
- Jangan log header `Cookie`/`Authorization`, body login, atau path absolut.

## 5. Supply chain
- Lockfile wajib; `pnpm audit` di CI; pembaruan dependency dijadwalkan bulanan.
- Image Docker dipin tag minor dan dibangun ulang berkala untuk patch keamanan.
- Dependency baru: cek lisensi, ARM64, maintenance (G-02).

## 6. Checklist rilis keamanan (M4)

- [x] Listener Berkasly hanya pada 80/443 Tailscale (`ss -tlnp`, firewall Oracle Security List + `ufw`). VPS diverifikasi 2026-12-21: Caddy listen pada `100.103.3.116:80/443`; UFW default deny dan mengizinkan 80/443 hanya pada `tailscale0`. Host tetap memiliki ingress selain Berkasly: SSH TCP 22, ICMP 3/3 & 3/4, serta dua port service lain (TCP 20128, 9119); rule TCP 80/443 publik telah dihapus dari Security List VCN. Health `/api/health` tetap OK lewat Tailscale.
- [x] Postgres/Redis/Gotenberg tidak dapat diakses dari luar. Compose hanya menampilkan host port Caddy; service internal memakai `internal` network, dan listener eksternal tidak menampilkan port 5432/6379/3000.
- [x] Login rate limit teruji; cookie flag benar. Rate limit dan assertion route sukses untuk `HttpOnly`, `Secure`, dan `SameSite=Lax` sudah diuji di `service.test.ts` dan `apps/web/src/app/api/auth/login/route.test.ts`.
- [x] Upload file palsu (ekstensi `.pdf` tapi isi `.exe`) ditolak. Test multipart `evil.pdf` dengan body `MZ` menolak sebelum file dipertahankan.
- [x] Zip bomb & path traversal ditolak. Test traversal, symlink, dan rasio kompresi lulus.
- [x] Preview tidak mengeksekusi konten aktif. Test route preview lulus dengan CSP sandbox/nosniff.
- [x] Gitleaks lulus pada commit target rilis. GitHub Actions run #24 pada commit/tag `4fbdee4` sukses untuk `quality` dan `e2e`; job `quality` mencakup Gitleaks v8.24.2, audit dependency, lint, typecheck, build, unit tests, dan security tests: https://github.com/Rizky0606/berkasly/actions/runs/51027866081. Gitleaks v8.24.2 juga memindai source deployment tanpa `.env` pada 2026-12-22 dan tidak menemukan secret.
- [x] Backup & restore teruji. Restore penuh arsip pra-M4 (2026-12-21; dua migrasi awal, sebelum `0003_user_settings_totp`) diuji di PostgreSQL 16.10 ephemeral terisolasi dan data hasil restore diverifikasi. Backup terbaru yang diverifikasi, `berkasly-20261222T030004Z.dump.gz`, lulus `gzip -t` dan `pg_restore --list`; `berkasly-backup.timer` aktif dengan retensi 7 hari.
- [x] Alert disk lokal dan eksternal aktif. `berkasly-disk-alert.timer` aktif; relay Telegram production healthy dan terikat ke `127.0.0.1:12781`. Test relay langsung, worker bearer route, dan host disk-alert script menerima `ok: true` dari Telegram Bot API; owner mengonfirmasi pesan terlihat di chat. Worker tetap tanpa egress umum. Metrik antrean, failed streak, RSS, dan disk tercatat; `durationMs` belum diverifikasi pada job production pasca-rollout.

Catatan verifikasi M4-01/M4-02 (2026-12-21): suite keamanan lokal (16 file, 79 test) lulus; full test (57 file, 319 test, 1 skipped) lulus; test login sukses memverifikasi flag cookie dan test multipart menolak `evil.pdf` berisi `MZ`; `pnpm audit --audit-level high` lulus tanpa temuan high/critical (1 low). VPS melalui Tailscale diverifikasi: Caddy listen hanya pada `100.103.3.116:80/443`, UFW default deny dengan SSH dari `100.94.142.106/32` dan HTTP/HTTPS pada `tailscale0`, service health OK, Nginx disabled, dan akses public HTTP/HTTPS timeout. Oracle Security List diverifikasi langsung di OCI Console: rule TCP 80/443 dari `0.0.0.0/0` dihapus dari Security List VCN dan health lewat Tailscale tetap OK setelahnya. Gitleaks diverifikasi lewat CI run #3 (https://github.com/Rizky0606/berkasly/actions/runs/50766139948, commit `11be7d2`, PR #3): SUCCESS — Secret scan (gitleaks v8.24.2), dependency audit, lint, typecheck, build, test (319 test), dan test:security semuanya hijau. Dua run awal gagal pada step Test karena 119 artefak `.js` hasil kompilasi ikut ter-commit di `src/` dan menimpa sumber TS saat resolusi vitest; dibersihkan dan di-gitignore di `11be7d2` plus `resolve.extensionAlias` di `vitest.config.ts`. Uji restore terpisah di PostgreSQL ephemeral lulus pada 2026-12-21; timer backup dan alert disk masih belum aktif.
Run #5 pada commit `a1f0550` sebelumnya gagal di `Secret scan`; E2E tidak berjalan. Working-tree fix menurunkan RFC TOTP secret dari input test publik dan local clean-snapshot scan lulus. Run #15 pada SHA `9901712` meluluskan quality tetapi gagal sebelum Playwright; status historis itu digantikan sebagai bukti target oleh run #24 pada `4fbdee4`, yang meluluskan `quality` dan `e2e`.

**Pembaruan 2026-12-22:** GitHub Actions run #24 pada commit/tag `4fbdee4` meluluskan job `quality` dan `e2e`; Gitleaks v8.24.2, dependency audit, serta test keamanan termasuk di quality. Source deployment tanpa `.env` juga lulus Gitleaks; `pnpm audit --audit-level high` sebelumnya tidak menemukan high/critical (satu low). Timer backup dan alert disk aktif; arsip `berkasly-20261222T030004Z.dump.gz` lulus `gzip -t` dan `pg_restore --list`. Relay Telegram production diuji end-to-end dan receipt dikonfirmasi owner. Bukti durasi job pasca-rollout masih terbuka di M4-04.

## 7. Respons insiden (ringkas)
1. Putus akses (matikan Caddy / blok di firewall).
2. Rotasi `SESSION_SECRET`, password owner, dan kredensial lain.
3. Periksa `AuditEvent` dan log; hapus semua file di storage bila perlu.
4. Bangun ulang image dari sumber bersih; pulihkan DB dari backup.
5. Catat pelajaran di `DECISIONS.md`.
