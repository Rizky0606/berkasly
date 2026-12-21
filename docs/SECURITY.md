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
- Pemeriksaan struktural: PDF (`qpdf --check`, deteksi terenkripsi), gambar (Sharp `metadata()` + `limitInputPixels`), Office (ukuran terekstrak ZIP internal wajar).
- Ekstraksi ZIP: tolak `..`/absolut/symlink, batasi jumlah entri, rasio, dan total ukuran.
- Pemindaian malware: **tidak diaktifkan pada v1.0** (keputusan final + ukuran RAM di ADR-0011). Pemicu peninjauan: pengunggah selain owner atau instance publik; rencana aktivasi (`clamd` + `INSTREAM`, `FORBIDDEN_CONTENT`, audit `malware_detected`) ada di ADR-0011.

### 2.3 Isolasi proses
- Worker dan Gotenberg di container terpisah, non-root, `cap_drop: ALL`, `no-new-privileges`, `read_only` + `tmpfs` untuk `/tmp`.
- Gotenberg: tanpa akses internet keluar bila memungkinkan (jaringan `internal: true`), dan dengan flag yang menonaktifkan fitur tidak dibutuhkan (mis. JavaScript pada rute Chromium untuk HTML).
- Child process: tanpa shell, timeout, batas output, dan kill grup proses saat timeout/cancel.
- Batas memori/CPU per container.

### 2.4 Penyajian file
- Hanya lewat route terautentikasi; tidak ada URL publik/statis; ID acak (UUID v4).
- Header: `X-Content-Type-Options: nosniff`, `Content-Disposition`, CSP `default-src 'none'; sandbox` untuk preview.
- SVG tidak pernah disajikan mentah; HTML hasil konversi tidak disajikan inline.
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

- [x] Hanya 80/443 terbuka di host (`ss -tlnp`, firewall Oracle Security List + `ufw`). VPS diverifikasi 2026-12-21 melalui Tailscale: Caddy hanya listen pada `100.103.3.116:80/443`; UFW default deny dan mengizinkan 80/443 hanya pada `tailscale0`. Ingress rules Security List VCN diverifikasi di OCI Console (2026-12-21): rule TCP 80 dan 443 dari `0.0.0.0/0` sudah dihapus; sisa ingress hanya TCP 22, ICMP 3/3 & 3/4, serta dua port service non-Berkasly (TCP 20128, 9119) milik service lain di VPS yang sama. Health `/api/health` tetap OK lewat Tailscale setelah perubahan.
- [x] Postgres/Redis/Gotenberg tidak dapat diakses dari luar. Compose hanya menampilkan host port Caddy; service internal memakai `internal` network, dan listener eksternal tidak menampilkan port 5432/6379/3000.
- [x] Login rate limit teruji; cookie flag benar. Rate limit dan assertion route sukses untuk `HttpOnly`, `Secure`, dan `SameSite=Lax` sudah diuji di `service.test.ts` dan `apps/web/src/app/api/auth/login/route.test.ts`.
- [x] Upload file palsu (ekstensi `.pdf` tapi isi `.exe`) ditolak. Test multipart `evil.pdf` dengan body `MZ` menolak sebelum file dipertahankan.
- [x] Zip bomb & path traversal ditolak. Test traversal, symlink, dan rasio kompresi lulus.
- [x] Preview tidak mengeksekusi konten aktif. Test route preview lulus dengan CSP sandbox/nosniff.
- [x] Tidak ada secret di repo (`gitleaks`). Lulus di CI run #3 (2026-12-21, commit `11be7d2`, PR #3): https://github.com/Rizky0606/berkasly/actions/runs/50766139948 — step `Secret scan` (`zricethezav/gitleaks:v8.24.2 detect`) hijau; `pnpm audit --audit-level high` juga lulus pada run yang sama.
- [ ] Backup & restore teruji.
- [ ] Alert disk aktif.

Catatan verifikasi M4-01/M4-02 (2026-12-21): suite keamanan lokal (16 file, 79 test) lulus; full test (57 file, 319 test, 1 skipped) lulus; test login sukses memverifikasi flag cookie dan test multipart menolak `evil.pdf` berisi `MZ`; `pnpm audit --audit-level high` lulus tanpa temuan high/critical (1 low). VPS melalui Tailscale diverifikasi: Caddy listen hanya pada `100.103.3.116:80/443`, UFW default deny dengan SSH dari `100.94.142.106/32` dan HTTP/HTTPS pada `tailscale0`, service health OK, Nginx disabled, dan akses public HTTP/HTTPS timeout. Oracle Security List diverifikasi langsung di OCI Console: rule TCP 80/443 dari `0.0.0.0/0` dihapus dari Security List VCN dan health lewat Tailscale tetap OK setelahnya. Gitleaks diverifikasi lewat CI run #3 (https://github.com/Rizky0606/berkasly/actions/runs/50766139948, commit `11be7d2`, PR #3): SUCCESS — Secret scan (gitleaks v8.24.2), dependency audit, lint, typecheck, build, test (319 test), dan test:security semuanya hijau. Dua run awal gagal pada step Test karena 119 artefak `.js` hasil kompilasi ikut ter-commit di `src/` dan menimpa sumber TS saat resolusi vitest; dibersihkan dan di-gitignore di `11be7d2` plus `resolve.extensionAlias` di `vitest.config.ts`. Backup/restore dan alert disk belum diverifikasi.

## 7. Respons insiden (ringkas)
1. Putus akses (matikan Caddy / blok di firewall).
2. Rotasi `SESSION_SECRET`, password owner, dan kredensial lain.
3. Periksa `AuditEvent` dan log; hapus semua file di storage bila perlu.
4. Bangun ulang image dari sumber bersih; pulihkan DB dari backup.
5. Catat pelajaran di `DECISIONS.md`.
