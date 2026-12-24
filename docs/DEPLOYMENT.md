# DEPLOYMENT

Target: satu VPS Oracle Cloud **ARM64** (RAM 12 GB, storage 180 GB), Docker Compose, Caddy sebagai satu-satunya pintu masuk.

## 1. Prasyarat

- Ubuntu LTS ARM64 terbaru, Docker Engine + plugin Compose.
- Domain/subdomain (atau hostname Tailscale) yang mengarah ke VPS.
- Catat hasil perintah berikut di bagian "Spesifikasi aktual" di bawah:

```bash
uname -m        # harus aarch64
nproc           # jumlah vCPU (menentukan concurrency)
free -h         # RAM
df -h /         # disk
docker --version && docker compose version
```

**Spesifikasi aktual (VPS Oracle ARM64, diverifikasi 2026-12-19):** `uname -m = aarch64`, `nproc = 2`, RAM = 11 GiB total (2.0 GiB used, 2.7 GiB free, 9.6 GiB available), swap = 4 GiB (1.1 GiB used, 2.9 GiB available), disk root = 174 GiB total / 93 GiB used / 82 GiB available (54% terpakai), region = belum diketahui, Docker = 29.10.2, Compose = v5.8.1.

## 2. Akses & jaringan

Akses produksi default tetap **Tailscale-only** (ADR-0047). Baseline memakai `CADDYFILE=./Caddyfile`, yang melayani `APP_DOMAIN`/`TAILSCALE_DOMAIN` dengan TLS internal dan redirect HTTPS Caddy; jangan ganti file ini untuk penggunaan biasa. Saat Cloudflare Tunnel diaktifkan, set `CADDYFILE=./Caddyfile.cloudflare` untuk menambahkan site publik HTTP-only tanpa mengubah konfigurasi privat. Set `APP_DOMAIN=berkasly.ojixx.my.id` untuk hostname publik dan `TAILSCALE_DOMAIN` ke hostname MagicDNS agar jalur privat tetap memakai hostname tersebut. Jika `TAILSCALE_DOMAIN` kosong, Compose memakai `APP_DOMAIN` sebagai fallback legacy. `CADDY_BIND_IP` tetap IPv4 dari `tailscale ip -4`; jangan gunakan alamat publik. Tunnel memakai koneksi outbound-only dari VPS.

`APP_ADDITIONAL_ORIGINS` menerima origin HTTP(S) eksplisit dengan skema. Saat Tunnel aktif, `APP_DOMAIN=berkasly.ojixx.my.id` sudah mengizinkan origin publik `https://berkasly.ojixx.my.id`; jangan duplikasi origin itu pada allowlist tambahan. Isi `APP_ADDITIONAL_ORIGINS=https://servernic.tailaa8fc7.ts.net` untuk mengizinkan origin HTTPS Tailscale pada aplikasi publik yang sama (ganti nilai jika hostname MagicDNS berubah). Pada baseline Tailscale-only, biarkan kosong kecuali aplikasi perlu lebih dari satu origin. Jangan tambahkan origin lain tanpa kebutuhan yang disetujui.

Cloudflare Tunnel membuat koneksi keluar dari VPS ke Cloudflare; jangan membuat A/AAAA DNS ke origin atau membuka inbound publik 80/443. Pertahankan Tailscale, autentikasi aplikasi, dan firewall host/cloud tanpa ingress publik 80/443. Profil Compose `cloudflare` bersifat opt-in. `cloudflared` memakai `cloudflared-egress` untuk koneksi keluar dan `tunnel-origin` untuk mencapai Caddy; network egress bukan allowlist tujuan Cloudflare. `cloudflared` tidak mem-publish port. Worker tetap tanpa egress internet.

Sebelum menjalankan profil Compose `cloudflare`, periksa `docker compose version` dan pastikan Docker Compose **v2.33.1 atau lebih baru**; konfigurasi memakai `gw_priority`, yang tidak didukung versi lebih lama. Hentikan aktivasi dan upgrade Compose bila versi kurang dari minimum, jangan mengandalkan profile yang bisa gagal atau mengabaikan konfigurasi gateway. Periksa subnet yang dipakai network `tunnel-origin` (`172.31.255.0/29`) tidak tumpang tindih dengan network Docker yang sudah ada (`docker network ls` lalu inspeksi subnet tiap network dengan `docker network inspect <nama>`); pilih/ubah subnet sebelum aktivasi bila ada overlap.

Simpan token satu baris dengan editor aman atau secret manager di `./.cf_tunnel_token` pada host. Alternatifnya, set `CF_TUNNEL_TOKEN_FILE` di `.env` ke path absolut **di luar checkout**; nilainya hanya path, bukan token. Jadikan file milik UID/GID `65532:65532` dan mode `0600` pada Docker tanpa pemetaan UID; jika host memetakan UID, gunakan pemetaan untuk UID container `65532`. Compose me-mount file read-only sebagai `/run/secrets/cf_tunnel_token` hanya pada `cloudflared`. Pada mode Tailscale-only, file token tidak diperlukan.

Jangan menyimpan token di `.env`, shell history, argumen command, atau log. Jika sebelumnya `CF_TUNNEL_TOKEN` berisi token sungguhan di `.env`, hapus entri tersebut, rotasi token di Cloudflare, dan buat ulang container web/worker saat deploy agar konfigurasi lamanya tidak dipakai lagi. Jika file token diganti dengan file baru, buat ulang `cloudflared` agar bind mount menunjuk file baru.

Mulai connector hanya setelah preflight Compose/subnet lulus dan Tunnel, DNS route, serta Cloudflare Access selesai dikonfigurasi.

Urutan aktivasi (Compose tidak mengatur `depends_on` antara kedua service): jalankan Caddy dengan konfigurasi Tunnel yang dipilih, pastikan sehat, baru start connector:

```bash
docker compose -f docker-compose.yml up -d caddy
docker compose -f docker-compose.yml ps caddy   # pastikan Caddy healthy sebelum lanjut
docker compose -f docker-compose.yml --profile cloudflare up -d cloudflared
```

Untuk rollback ke baseline Tailscale-only, hentikan connector, pulihkan konfigurasi `.env`, lalu recreate Caddy:

```bash
docker compose -f docker-compose.yml --profile cloudflare stop cloudflared
# Edit .env: CADDYFILE=./Caddyfile; APP_DOMAIN=<hostname-Tailscale> (bila perlu);
# TAILSCALE_DOMAIN= kosong (fallback ke APP_DOMAIN).
docker compose -f docker-compose.yml up -d caddy
```

Rollback ini mengembalikan Caddy ke konfigurasi TLS internal/auto-HTTPS Tailscale-only; jangan membuka ingress publik pada origin.

Sebelum mengaktifkan hostname publik, operator harus membuat Tunnel di Cloudflare Dashboard, memasang token pada host, dan membuat Public Hostname/DNS route `berkasly.ojixx.my.id` ke `http://caddy:80` pada `tunnel-origin` (hostname service `caddy`, bukan public IP/port host). Biarkan field HTTP Host Header kosong/tidak diatur; Cloudflare mempertahankan hostname publik dari request pengunjung sehingga Caddy menerima host yang cocok dengan situs publik. Konfigurasikan Cloudflare Access default-deny dengan identity allowlist eksplisit untuk identitas/email owner saja, wajib MFA, dan pastikan tidak ada policy lain yang memberi akses lebih luas. Tunnel stack tidak aktif/siap melayani hostname sampai route/DNS dan policy Access dashboard dikonfigurasi; perubahan repo tidak mengklaim setup live. Tambahkan aturan cache bypass untuk seluruh aplikasi, API, dan file pengguna; konfigurasi WAF dan rate limits yang sesuai. Setelah setup, uji login/autentikasi dan upload file melalui hostname publik, termasuk verifikasi batas unggah Cloudflare sebelum rollout. Konfigurasi dashboard/DNS/Access bukan bagian repo dan belum dianggap sudah dilakukan. Cloudflare terminasi TLS di edge dan dapat melihat plaintext aplikasi/file; gunakan hanya jika menerima risiko trust ini. Paket/plan Cloudflare yang berlaku membatasi upload hingga 100 MiB; uji upload nyata mendekati dan melewati ambang di balik Cloudflare sebelum rollout karena batas proxy bisa berbeda dari limit aplikasi.

Pasang dan autentikasi Tailscale pada VPS serta perangkat owner, lalu isi `.env`:

```bash
sudo apt-get update
sudo apt-get install -y tailscale ipcalc
sudo tailscale up
CADDY_BIND_IP="$(tailscale ip -4)"
# salin nilai tersebut ke .env; APP_DOMAIN memakai hostname Tailscale VPS
# Caddy memakai sertifikat internal; pasang root CA Caddy di perangkat owner.
```

Sebelum menyalakan stack, preflight ini wajib memastikan binding Compose benar-benar sama dengan IPv4 `tailscale0`:

```bash
bash infra/scripts/check-network.sh .env docker-compose.yml
```

Firewall dua lapis:
1. **Oracle VCN Security List/NSG:** jangan buka 80/443 publik. Izinkan 22 hanya dari CIDR admin sementara atau jaringan admin; akses aplikasi berjalan melalui Tailscale.
2. **`ufw`:** setelah mengonfirmasi CIDR asal SSH aktif dan jalur pemulihan, jalankan `sudo bash infra/scripts/configure-firewall.sh <ADMIN_SSH_CIDR>`. Skrip menetapkan default deny incoming, mengizinkan SSH hanya dari CIDR yang diberikan, dan mengizinkan 80/443 hanya melalui `tailscale0`. Docker tetap hanya mem-publish Caddy; binding alamat Tailscale mencegah port publik.

Sebelum menjalankan skrip, pastikan `<ADMIN_SSH_CIDR>` mencakup alamat asal sesi SSH aktif. Skrip sengaja menolak argumen kosong agar operator tidak mengunci akses secara tidak sengaja. Pada Oracle Console, hapus ingress 80/443 dari Security List/NSG; aturan Oracle tidak dapat dikelola dari repository.

Verifikasi setelah deploy:

```bash
ip -4 addr show tailscale0
ss -lntp
sudo ufw status verbose
docker compose -f docker-compose.yml config
export APP_DOMAIN="$(sed -n 's/^APP_DOMAIN=\([^[:space:]#]*\).*$/\1/p' .env | head -n 1)"
curl -fsS "https://${APP_DOMAIN}/api/health"
```

`ss` harus menunjukkan Caddy hanya pada `${CADDY_BIND_IP}:80` dan `${CADDY_BIND_IP}:443`; tidak boleh ada `0.0.0.0:80`, `0.0.0.0:443`, PostgreSQL, Redis, atau Gotenberg.

## 3. Instalasi pertama

```bash
git clone <repo> berkasly && cd berkasly
cp .env.example .env
# Baseline: APP_DOMAIN=hostname Tailscale, TAILSCALE_DOMAIN kosong (fallback legacy ke APP_DOMAIN).
# Baseline: CADDYFILE=./Caddyfile (Tailscale TLS saja; jangan ubah).
# Tunnel opt-in: CADDYFILE=./Caddyfile.cloudflare, APP_DOMAIN=berkasly.ojixx.my.id,
# TAILSCALE_DOMAIN=hostname MagicDNS, APP_ADDITIONAL_ORIGINS=https://<hostname-MagicDNS>.
# Isi domain sesuai mode, POSTGRES_PASSWORD, dan DATABASE_URL dengan kredensial DB yang sama.
# Isi SESSION_SECRET (openssl rand -hex 32), OWNER_EMAIL, dan OWNER_PASSWORD_HASH
# (hash Argon2id dibungkus tanda kutip tunggal).
# Baseline: APP_ADDITIONAL_ORIGINS kosong; Tunnel aktif: https://<hostname-MagicDNS>.
bash infra/scripts/check-network.sh .env docker-compose.yml &&
docker compose -f docker-compose.yml build &&
docker compose -f docker-compose.yml up -d --wait --wait-timeout 60 postgres &&
bash infra/scripts/migrate-db.sh
```

Jika migrasi berhasil, inisialisasi akun owner dari `.env` pada instalasi baru. Jangan jalankan seed untuk pembaruan biasa: seed memperbarui hash bila email tersebut sudah ada.

```bash
docker compose -f docker-compose.yml run --no-deps --rm -T --entrypoint node worker --input-type=module - <<'JS'
import { loadConfig } from '@berkasly/core';
import { createDbClient, seedOwner } from '@berkasly/db';

const config = loadConfig();
const database = createDbClient(config.DATABASE_URL);
try {
  await seedOwner(database, { email: config.OWNER_EMAIL, passwordHash: config.OWNER_PASSWORD_HASH });
} finally {
  await database.$disconnect();
}
JS
```

Setelah seed berhasil, jalankan aplikasi dan periksa statusnya:

```bash
docker compose -f docker-compose.yml up -d &&
docker compose -f docker-compose.yml ps
```

Produksi **tidak** memakai `docker-compose.override.yml` (itu hanya untuk dev lokal); selalu sertakan `-f docker-compose.yml`. Pada verifikasi M1-09 di VPS, overlay sementara dipakai hanya untuk build image font dan expose loopback benchmark; konfigurasi tersebut bukan konfigurasi produksi. Deployment M4-01 aktif di `/home/ubuntu/berkasly-m4-01` memakai `CADDY_BIND_IP=100.103.3.116` dan memetakan Caddy langsung ke `100.103.3.116:80/443`. Untuk opsi Cloudflare Tunnel, gunakan konfigurasi deployment yang telah diperbarui dan preflight yang sesuai; jangan menyalakan Tunnel sebelum membuat DNS route dan Access policy di dashboard. Tetap jalankan seluruh migrasi, health checks, serta pengujian upload melalui hostname publik, termasuk file mendekati/di atas batas Cloudflare 100 MiB.

Membuat hash password owner (contoh, di mesin dev):
```bash
node -e "import('argon2').then(a=>a.hash(process.argv[1],{type:a.argon2id}).then(console.log))" 'password-kuat-anda'
```

## 4. Anggaran resource (estimasi awal — ukur di M3-11)

| Service | `mem_limit` | Perkiraan idle | Catatan |
|---|---:|---:|---|
| OS + Docker | — | 1,0–1,5 GB | |
| caddy | 128 MB | < 50 MB | |
| web (Next.js) | 512 MB | 250–400 MB | |
| worker (+gs, qpdf, libvips) | 3 GB | 200–400 MB | Lonjakan saat gambar besar/Ghostscript; Sharp default concurrency 2/cache 100 MB |
| postgres | 768 MB | 150–300 MB | |
| redis | 256 MB | 20–50 MB | |
| gotenberg (LibreOffice) | 2,5 GB | 500–900 MB | Lonjakan saat konversi |
| **Subtotal limit** | ≈ 7,2 GB | ≈ 2,5–4 GB | Sisa ≈ 4,8 GB untuk OS cache, cadangan, dan M5 |

Tambahan bila diaktifkan (putuskan di ADR): ClamAV daemon ≈ 1–1,5 GB atau lebih; OCR (M5) ≈ 1–2 GB saat berjalan; Docling/ML > 2 GB (uji dulu). Kandidat PDF→DOCX/XLSX M5-03 diukur hanya pada image Python 3.11 Bookworm terpisah: masing-masing ukuran image 776,739,152 byte dan 454,472,350 byte; jangan jumlahkan/anggap sebagai ukuran tambahan worker final atau bukti kompatibilitas ARM64. Benchmark satu PDF sintetis tidak mengukur kapasitas host produksi. Batas operasi yang direncanakan adalah heavy semaphore, maksimal `min(MAX_PDF_PAGES, 50)` halaman, output 100 MiB, watchdog 10 menit; ini guardrail, bukan jaminan bahwa semua input dalam batas akan selesai. Lihat `docs/bench/2026-12-23-pdf-office.md` dan ADR-0059.

Aturan: jumlah `mem_limit` tidak boleh melebihi ±75% RAM host; sisakan ruang untuk page cache dan lonjakan.

Worker image tuning memakai `SHARP_CONCURRENCY=2` dan `SHARP_CACHE_MEMORY_MB=100` secara default. Batch image dan `image.to_pdf` memproses file satu per satu agar buffer decode tidak menumpuk. Pada verifikasi VPS ARM64, batch 10 gambar 12 MP selesai 10/10 dalam 36 detik; Docker cgroup worker mencatat `memory.max=3,221,225,472` byte, `memory.peak=948,649,984` byte, dan `OOMKilled=false`.

## 5. Storage dan retensi

```text
/var/lib/docker/volumes/berkasly_appdata   →  /data
  /data/uploads  /data/outputs  /data/previews
/var/lib/docker/volumes/berkasly_workdata  →  /work   (temp per job; dibersihkan tiap job)
```

- Disk 180 GB cukup untuk retensi 24 jam; pantau pemakaian (alert di 80%).
- Upload baru ditolak bila sisa disk < ambang (`MIN_FREE_DISK_MB`).
- Jangan menaruh volume data di dalam direktori yang tersajikan Caddy.

## 6. Backup

| Apa | Cara | Frekuensi | Retensi |
|---|---|---|---|
| PostgreSQL | `infra/scripts/backup-db.sh` (`pg_dump -Fc`, gzip) | Harian (systemd timer) | 7 hari |
| `.env` + Caddyfile | Salin terenkripsi ke luar VPS (password manager/secret store) | Saat berubah | — |
| File pengguna | Tidak di-backup (sementara) | — | — |

Backup harian memakai systemd timer (unit di `infra/systemd/`):

```bash
sudo install -m 0644 infra/systemd/berkasly-backup.service infra/systemd/berkasly-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now berkasly-backup.timer
sudo systemctl start berkasly-backup.service
sudo systemctl status berkasly-backup.timer --no-pager
sudo systemctl show berkasly-backup.timer -p NextElapseUSecRealtime --value
sudo ls -lh /var/backups/berkasly/*.dump.gz
sudo gzip -t /var/backups/berkasly/<arsip-terbaru>.dump.gz
gzip -dc /var/backups/berkasly/<arsip-terbaru>.dump.gz | sudo docker compose --env-file .env -f docker-compose.yml exec -T postgres pg_restore --list
```

Arsip tersimpan di `/var/backups/berkasly/berkasly-<UTC>.dump.gz` dengan retensi 7 hari (dihapus otomatis). Jalankan manual: `sudo bash infra/scripts/backup-db.sh .env docker-compose.yml /var/backups/berkasly`.

Prosedur restore (wajib berhenti dulu `web` dan `worker`):

```bash
docker compose -f docker-compose.yml stop web worker
sudo bash infra/scripts/restore-db.sh /var/backups/berkasly/<file>.dump.gz .env docker-compose.yml &&
docker compose -f docker-compose.yml up -d
```

Siapkan image worker versi tujuan sebelum restore. `restore-db.sh` memeriksa arsip dan meminta konfirmasi nama DB, lalu mengganti skema `public` dalam satu transaksi. Riwayat `_prisma_migrations` berasal dari arsip, bukan dari database tujuan. Prisma menjalankan migrasi yang belum diterapkan menggunakan image worker versi tujuan. Jika migrasi gagal, biarkan aplikasi berhenti sampai skema hasil restore berhasil dimigrasikan atau dipulihkan kembali.

Arsip tanpa `_prisma_migrations` ditolak sebelum database diubah. Pulihkan arsip lama seperti ini terlebih dahulu di database terisolasi menggunakan rilis yang cocok dengan arsip. Verifikasi skema dan riwayat migrasi rilis itu sebelum membuat backup baru; jangan menandai semua migrasi terbaru sebagai sudah diterapkan.

**Uji restore** (M4-03, VPS 2026-12-21): backup menghasilkan arsip 5.257 byte; `pg_restore --list` memuat 6 tabel + TABLE DATA; restore penuh dijalankan pada deployment aktif setelah `stop web worker`, `_prisma_migrations` dibaseline ulang dari nol, `migrate deploy` melaporkan *No pending migrations*, stack `up -d` kembali 6/6 healthy dan `GET /api/health` → `{"status":"ok"}` dengan data (1 user, 4 StoredFile) utuh.

**Uji restore terpisah** (2026-12-21): `infra/scripts/restore-db.sh` dijalankan terhadap arsip manual yang sama pada project Compose temporer dengan PostgreSQL 16.10 baru, terisolasi dari database production. Script memvalidasi gzip, memulihkan dump, membaseline dua migration, dan menjalankan `prisma migrate deploy` (*No pending migrations*); hasil berisi 1 user, 4 StoredFile, 1 Job, serta 2 migration yang selesai. Project/volume sementara dibersihkan setelah uji.

**Status backup terjadwal VPS** (2026-12-22): `berkasly-backup.timer` aktif sejak 2026-12-21, dan service backup terakhir sukses pada 2026-12-21 23:49 UTC. Arsip pra-rollout `berkasly-20261221T234942Z.dump.gz` (5.745 byte) lulus `gzip -t` dan `pg_restore --list`; arsip ini juga tersedia untuk prosedur restore.

**Salinan di luar VPS (opsional, default off):** bila diaktifkan, sinkronkan arsip dengan `rclone` ke penyimpanan pribadi dan enkripsi di sisi klien:

```bash
rclone config create berkasly-backup <remote>   # konfigurasi remote tersimpan di host, bukan repo
rclone copy /var/backups/berkasly berkasly-backup:berkasly-db --transfers 1
```

Enkripsi sebelum kirim bila remote tidak terenkripsi: `rclone crypt` di atas remote biasa. Jangan menyimpan kredensial remote di dalam repo atau `.env` aplikasi.

## 7. Pembaruan

```bash
git pull --ff-only &&
docker compose -f docker-compose.yml build &&
docker compose -f docker-compose.yml stop web worker &&
sudo bash infra/scripts/backup-db.sh .env docker-compose.yml &&
docker compose -f docker-compose.yml up -d --wait --wait-timeout 60 postgres &&
bash infra/scripts/migrate-db.sh &&
docker compose -f docker-compose.yml up -d &&
docker compose -f docker-compose.yml ps
```

Instalasi, pembaruan, dan restore menggunakan `infra/scripts/migrate-db.sh`: Prisma CLI dijalankan dari image worker target tanpa menyalakan dependensi worker. Jika migrasi gagal, biarkan `web` dan `worker` berhenti sampai kegagalan ditangani.

Update image engine (Gotenberg, Ghostscript, base image): bangun ulang, jalankan `pnpm test` + `corpus:check` + `tools/bench`, bandingkan dengan baseline (G-04) sebelum dipakai.

**Rollback:** `git checkout <tag-sebelumnya>`, build, `up -d`. Bila migrasi tidak kompatibel mundur, pulihkan DB dari backup terakhir (rencanakan migrasi destruktif dua tahap).

**Verifikasi GitHub Release (M4-09):** objek Release berbeda dari git tag. Dengan GitHub CLI yang sudah terautentikasi dan berwenang, periksa `gh release view v1.0.0 --repo Rizky0606/berkasly`; hasil harus menunjukkan tag `v1.0.0` dan halaman Release yang dapat dibuka. Tanpa CLI, periksa `https://github.com/Rizky0606/berkasly/releases` dan pastikan entri `v1.0.0` tampil. Kehadiran tag di halaman Tags saja bukan bukti Release.

**Rollout M4 production (2026-12-22):** source dibangun terpisah menjadi image ARM64 dan hanya service `web`/`worker` yang direkreasi; service production lain tidak berubah. Backup pra-rollout sudah lolos `gzip -t` dan `pg_restore --list`; image sebelumnya tetap tersedia sebagai `berkasly-web:m4-predeploy-20261222` dan `berkasly-worker:m4-predeploy-20261222`. Migration additive `0003_user_settings_totp` diterapkan sebelum rollout; semua service healthy dan `/api/health` membalas 200. Route TOTP memerlukan autentikasi; halaman login memiliki field kode TOTP. Fitur tetap opt-in dan belum diaktifkan pada akun owner. GitHub Actions run #24 pada commit/tag `4fbdee4` meluluskan job `quality` dan `e2e`.

**Rollout durasi M4-04 (2026-12-22 14:28 UTC):** worker ARM64 dibangun ulang dari source yang menyimpan `metrics.durationMs`, lalu hanya service `worker` direkreasi; tidak ada migration atau perubahan volume/data. Image aktif `sha256:e96becfe70a3d65411402b8c8b128fb2d7941c949dc105d3ee9487a13eaf3a56` healthy; image sebelum perubahan dipertahankan sebagai `berkasly-worker:m4-before-duration-20261222`. Query setelah rollout belum menemukan job sukses baru dan tidak ada file input tersimpan di production saat pemeriksaan, jadi M4-04 masih menunggu satu job nyata pasca-rollout. Jangan membuat record atau input sintetis hanya untuk menutup gate.

**Rollout M5-08 PDF → TXT (2026-12-23 13:13 UTC):** source commit `41b0f8dea16f9e1aed2535d675266455a3ae0a29` disinkronkan ke checkout production `/home/ubuntu/berkasly-m4-01`; image web, worker, dan Gotenberg dibangun di VPS `aarch64` dan service tersebut direkreasi. Worker `berkasly-worker:latest` aktif pada `linux/arm64`; QPDF 11.3.0 dan Poppler 22.12.0 tersedia. Semua service Compose healthy. Smoke lewat adapter `pdf.to_txt` di worker menggunakan PDF dua kolom sintetis (teks terbaca dan kolom tetap terpisah dengan `preserveLayout=true`) serta PDF gambar-saja (TXT valid, 0 karakter huruf/angka, warning `OCR_SUGGESTED`; OCR tidak dipanggil). Tidak ada migration atau perubahan data production; image pra-rollout web/worker/Gotenberg ditandai `m5-08-predeploy-20261223` untuk rollback.

## 8. Operasi harian

```bash
docker compose -f docker-compose.yml logs -f --tail=200 worker
docker stats --no-stream
df -h /var/lib/docker
docker compose -f docker-compose.yml exec redis redis-cli llen bull:heavy:wait
```

### 8.1 Log metrik worker (M4-04)

Worker mencatat tiga jenis baris JSON (pino) yang relevan untuk operasi:

- **`Metrics snapshot`** — tiap `METRICS_INTERVAL_MINUTES` (default 5). Field: `queuedepth.heavy/light` (`waiting`/`active`/`failed`), `failedLast24h` (job `FAILED` 24 jam terakhir), `failedStreak` (kegagalan beruntun terakhir), `diskFreeMb`, `diskUsedPct`, `rssMb` (RSS proses worker), `cgroupPeakRssMb` (puncak cgroup, bila tersedia).
- **`Job completed`** — tiap job sukses: `jobId`, `operation`, `durationMs`, `filesTotal`, `filesCompleted`. `durationMs` juga disimpan di `Job.metrics` bersama status `COMPLETED`, sehingga durasi dapat diverifikasi setelah log worker ter-rotate. Durasi per operasi dapat diagregasi dengan `jq 'select(.msg=="Job completed") | {op: .operation, d: .durationMs}'` lalu dihitung rata-rata/p95-nya.
- **`Job processing failed`** — job gagal, sertai `errorCode`.

**Status runtime VPS** (2026-12-22): worker M4 production mencatat `Metrics snapshot` (heavy/light queue counts, failed 24h/streak, disk, RSS, cgroup peak); sampel awal menunjukkan disk host 81% dan disk worker 80% pada threshold 80%. Setelah alert disk, hanya BuildKit cache lama dibersihkan dengan `docker builder prune --force --filter until=24h`: cache yang direklamasi 37.17 GB dan disk host turun dari 81% (139 GB used) ke 61% (105 GB used). Images (46 total), volumes (18 total), dan data aplikasi tidak dihapus; seluruh service Berkasly terverifikasi healthy. Relay Telegram production sehat dan hanya dipublish pada `127.0.0.1:12781`; Telegram Bot API mengembalikan `ok: true` untuk test relay, worker bearer route, dan host disk-script, dan owner mengonfirmasi pesan-pesan itu terlihat di chat Telegram. Worker tetap tidak memiliki internet egress umum; backup image `berkasly-worker:m4-pre-alerts-20261222` tersedia. `berkasly-disk-alert.timer` aktif tiap 10 menit dan systemd service memakai script baru. Query production menemukan job `pdf.compress` dengan `durationMs=611`, selesai 2026-12-21 00:19 UTC sebelum rollout 2026-12-22; baris `Job completed` pasca-rollout belum diverifikasi. Snapshot membuktikan metrik berjalan, bukan bukti durasi job pasca-rollout.

Contoh filter:

```bash
docker compose -f docker-compose.yml logs --tail=5000 worker 2>/dev/null | jq -c 'select(.msg=="Metrics snapshot") | {q: .queuedepth, fail24h: .failedLast24h, disk: .diskUsedPct, rss: .rssMb, peak: .cgroupPeakRssMb}'
docker compose -f docker-compose.yml logs --tail=5000 worker 2>/dev/null | jq -c 'select(.msg=="Job completed") | {op: .operation, ms: .durationMs}'
```

Verifikasi durasi pasca-rollout setelah satu job production yang nyata sukses; jangan membuat atau backfill record sintetis:

```bash
docker compose -f docker-compose.yml exec -T postgres psql -U berkasly -d berkasly -c "SELECT id, operation, status, \"finishedAt\", metrics->>'durationMs' AS duration_ms FROM \"Job\" WHERE status = 'COMPLETED' AND metrics ? 'durationMs' ORDER BY \"finishedAt\" DESC LIMIT 10;"
```

Kriteria penerimaan: job memiliki status `COMPLETED`, `finishedAt` sesudah rollout yang memuat perubahan metrik, dan `duration_ms` numerik. Cocokkan `id` dengan baris log `Job completed` bila log masih tersedia. Job pra-rollout tidak memenuhi gate; nilai lama tidak di-backfill.

### 8.2 Alert disk dan job gagal beruntun (M4-04)

Alert eksternal memakai relay Telegram terautentikasi; alert worker yang tetap aktif di-debounce satu kali per jam per jenis; timer disk host juga memiliki debounce satu jam. Relay berada pada `alert-link` (worker ↔ relay) dan `alert-egress` (relay ↔ Telegram); worker tetap tanpa internet egress. Port relay dipublish hanya ke loopback host `127.0.0.1:12781`, bukan ke interface jaringan. Pada 2026-12-22, test relay, worker bearer, dan host disk-script semuanya diterima Telegram Bot API; owner mengonfirmasi pesan-pesan tersebut terlihat di chat Telegram.

- **Bot Telegram**: simpan `TELEGRAM_BOT_TOKEN` dan `TELEGRAM_CHAT_ID` di `.telegram-relay.env` terpisah, permission `0600`; jangan taruh token bot di `.env`, repo, atau log.
- **Autentikasi relay**: `ALERT_WEBHOOK_TOKEN` di `.env` harus berupa rahasia acak minimal 32 karakter. Nilai yang sama dipakai worker dan script disk host; relay menerimanya sebagai bearer token.
- **Worker**: set `ALERT_WEBHOOK_URL=http://alert-relay:8080/alert` dan mulai profil `alerts` bersama stack.
- **Disk host**: set `ALERT_HOST_WEBHOOK_URL=http://127.0.0.1:12781/alert`; script mempertahankan debounce satu jam.

Contoh setup di VPS (isi nilai rahasia secara interaktif; jangan masukkan token ke command history):

```bash
cd /home/ubuntu/berkasly-m4-01
touch .telegram-relay.env && chmod 0600 .telegram-relay.env
${EDITOR:-vi} .telegram-relay.env  # TELEGRAM_BOT_TOKEN=... dan TELEGRAM_CHAT_ID=...
# Buat ALERT_WEBHOOK_TOKEN acak (openssl rand -hex 32), lalu tambahkan token, ALERT_WEBHOOK_URL, dan ALERT_HOST_WEBHOOK_URL ke .env dengan editor aman.
# ALERT_WEBHOOK_URL=http://alert-relay:8080/alert
# ALERT_HOST_WEBHOOK_URL=http://127.0.0.1:12781/alert
# Setelah delivery teruji, systemd timer disk tetap memakai debounce satu jam.
docker compose --profile alerts up -d alert-relay
# Setelah relay healthy dan disk terverifikasi di bawah ambang, deploy worker config tanpa membangun ulang image aplikasi:
docker compose --profile alerts up -d --no-build --no-deps alert-relay worker
```

Rotasi token relay di `.env` memerlukan recreate worker dan relay; rotasi bot token hanya memerlukan recreate relay. Gunakan endpoint `/health` hanya untuk status proses, bukan bukti pesan terkirim. Konfirmasi delivery lewat respons relay dan Telegram client sebelum menandai alert eksternal aktif.

- **Disk**: `infra/scripts/disk-alert.sh` (systemd timer `berkasly-disk-alert.timer`, tiap 10 menit) — `df` pada `/var/lib/docker`; alert bila `DISK_ALERT_PCT` (default 80) terlampaui, debounce 1 alert/jam.
- **Job gagal beruntun**: worker menghitung `failedStreak` pada snapshot metrik; alert bila ≥ `ALERT_CONSECUTIVE_FAILURES` (default 3).

```bash
sudo install -m 0644 infra/systemd/berkasly-disk-alert.service infra/systemd/berkasly-disk-alert.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now berkasly-disk-alert.timer
sudo systemctl start berkasly-disk-alert.service
sudo systemctl status berkasly-disk-alert.timer --no-pager
sudo journalctl -u berkasly-disk-alert.service --since today --no-pager
```

## 9. Runbook insiden umum

### Disk hampir penuh
1. `docker system df`, `du -sh /var/lib/docker/volumes/*`.
2. Jalankan cleanup manual: `docker compose exec worker pnpm cleanup:run` (atau tunggu siklus 10 menit).
3. Periksa job macet yang menahan file; hapus workDir yatim > 1 jam.
4. Turunkan `OUTPUT_TTL_HOURS` sementara bila perlu.

### Job macet di RUNNING
1. Lihat log worker; periksa proses anak (`docker top`).
2. `POST /api/jobs/:id/cancel`; bila tak berhasil, restart worker (rekonsiliasi akan menandai job basi sebagai `FAILED(TIMEOUT)`).
3. Cek apakah Gotenberg/LibreOffice hang: `docker compose restart gotenberg`.

### Gotenberg crash / OOM
1. `docker inspect` → `OOMKilled`? Bila ya, kecilkan batas halaman/ukuran atau naikkan `mem_limit` Gotenberg dalam anggaran.
2. Pastikan `HEAVY_SLOTS=1`; periksa tidak ada job heavy paralel.
3. Pertimbangkan `--libreoffice-restart-after` lebih kecil.

### Lupa password owner
Buat hash baru, ubah `OWNER_PASSWORD_HASH`, jalankan seed ulang (`pnpm db:seed` memperbarui hash), dan cabut semua sesi (rotasi `SESSION_SECRET`).

### Dugaan kebocoran
Ikuti `SECURITY.md` §7.

## 10. Image aplikasi dan runtime ARM64

- `infra/docker/web.Dockerfile`: Next.js standalone multi-stage, runtime Node.js Debian slim dan user bawaan `node` (UID non-root).
- `infra/docker/worker.Dockerfile`: Node.js Debian slim, paket `ghostscript`, `qpdf`, `poppler-utils`, `libheif-examples`, Carlito, Liberation, dan DejaVu; runtime dijalankan user `worker` (UID 10001).
- `infra/docker/gotenberg.Dockerfile`: turunan pinned `gotenberg/gotenberg:9.16.0` yang memasang `fontconfig`, Carlito, Liberation, dan DejaVu di container LibreOffice yang benar. Compose memasang volume `custom-fonts` read-only ke `/usr/local/share/fonts/custom`; letakkan file `.ttf`, `.otf`, atau `.ttc` di volume itu lalu restart Gotenberg. Cache fontconfig berada di tmpfs dan dibangun ulang saat startup, sehingga volume tidak boleh berisi cache.
- Font Calibri/Arial/Times New Roman proprietary tidak disalin ke repository. Gotenberg memakai Carlito dan Liberation sebagai pengganti metrik-kompatibel; font berlisensi hanya boleh dipasang oleh operator ke volume custom sesuai lisensinya.
- Sharp dipin sebagai dependency langsung worker agar prebuilt libvips ARM64 tersedia pada runtime. `infra/docker/worker.Dockerfile` memasang `libheif-examples`, yang menyediakan `heif-convert`; web image tidak memerlukan decoder HEIC.
- `HEIF_ENABLED=false` adalah default aman. Setel `HEIF_ENABLED=true` hanya setelah `docker compose run --rm worker ./check-arm64.sh` menemukan `heif-convert` dan smoke conversion sample HEIC nyata lulus pada deployment aktual. API katalog web menyembunyikan `heic-to-jpg` dan `heic-to-webp` saat false; operasi lain dan tool gambar biasa tetap terlihat. Web dan worker harus memakai konfigurasi capability yang konsisten agar UI tidak menawarkan operasi yang runtime worker tidak dapat jalankan.
- Worker menjalankan rekonsiliasi DB↔BullMQ, consumer heavy/light, dan scheduler cleanup retensi tiap `CLEANUP_INTERVAL_MINUTES` (default 10). Cleanup manual tersedia lewat `pnpm cleanup:run`. Shutdown menunggu siklus cleanup aktif selesai, lalu menutup consumer, queue, dan koneksi DB setelah `SIGINT`/`SIGTERM`.
- Image publik di Compose dipin ke `caddy:2.10.2-alpine`, `gotenberg/gotenberg:9.16.0` (dibangun sebagai `berkasly-gotenberg:9.16.0-fonts`), `postgres:16.10-alpine`, dan `redis:7.4.12-alpine`. Build aplikasi di VPS menghasilkan image `linux/arm64`; image publik di-pull dari manifest ARM64.
- Flag Gotenberg 9.16.0 `--api-timeout`, `--libreoffice-restart-after`, `--chromium-disable-javascript`, `--chromium-deny-list`, `--chromium-deny-private-ips`, dan `--chromium-deny-public-ips` diverifikasi terhadap source upstream. Pemeriksaan ini bukan validasi Compose atau bukti blokir jaringan saat runtime.
- Healthcheck Compose web meminta `GET /api/health` sebagai pemeriksaan proses ringan. Endpoint `GET /api/health/deep` (sesi terautentikasi) memeriksa PostgreSQL, Redis/BullMQ, dan ruang disk saja. Worker memeriksa `GET /health` Gotenberg sebagai bagian dari healthcheck container-nya.
- Network internal `renderer` dipakai hanya oleh worker dan Gotenberg; web tidak terhubung ke sana. Gotenberg menonaktifkan JavaScript Chromium, memblokir URL HTTP(S), serta menolak target IP privat dan publik. Deny-list Chromium mempertahankan aturan `file:` bawaan Gotenberg. Smoke test terisolasi pada Docker/ARM64 harus mencoba HTML dengan URL metadata `169.254.169.254` dan memeriksa hasil serta konektivitas; konfigurasi saja tidak membuktikan blokir SSRF.
- Verifikasi historis sebelum M4 menemukan port 80/443 dipakai Nginx host dan Compose diuji dengan mapping sementara `8080:80`/`8443:443`. Pada deployment M4-01, Nginx sudah disabled dan Caddy aktif pada `100.103.3.116:80/443`; mapping 8080/8443 tidak lagi dipakai.
- Smoke test VPS (2026-12-19): keenam service Compose berstatus `healthy`, request `curl http://127.0.0.1:8080/` berhasil melalui Caddy ke web, dan `ss -tlnp` tidak menunjukkan PostgreSQL, Redis, atau Gotenberg dipublish oleh Compose.

### 10.1 Font kustom

```bash
mkdir -p /var/lib/docker/volumes/berkasly_custom-fonts/_data
# Salin font yang lisensinya mengizinkan deployment ke direktori tersebut.
docker compose -f docker-compose.yml restart gotenberg
```

Verifikasi setelah restart memakai benchmark nyata; fontconfig membaca volume ketika LibreOffice memulai. Jangan mount direktori cache host dan jangan mengganti volume dengan bind mount yang dapat ditulis oleh container.

### 10.2 Benchmark orchestration and concurrency stress (M3-11)

After the production Compose stack is healthy, run the complete corpus orchestration from the checkout on the VPS:

```bash
WORKER_CONTAINER_ID="$(docker compose -f docker-compose.yml ps -q worker)" \
pnpm bench:orchestrate
```

The command records the host OCPU and, when `WORKER_CONTAINER_ID` is valid, samples Docker worker memory while image and DOCX benchmarks run. It writes dated files under `docs/bench/`. It uses argument arrays with `shell: false`, bounded output, and timeouts; unavailable services, fixtures, or commands fail without producing a completed report. `BENCH_RUN_STRESS=1` additionally invokes `pnpm bench:stress`, but the stress command normally needs explicit credentials and a real large PDF:

```bash
BENCH_BASE_URL=https://berkasly.example.test \
BENCH_EMAIL=owner@example.test BENCH_PASSWORD='...' \
PDF_BENCH_FIXTURE=/path/to/large.pdf \
WORKER_CONTAINER_ID="$(docker compose -f docker-compose.yml ps -q worker)" \
pnpm bench:stress
```

The stress scenario creates `pdf.compress` and `doc.to_pdf` concurrently and reports both terminal statuses plus worker memory samples. Do not report OCPU, RAM, or OOM results until these commands have actually run on the target VPS. If the workstation lacks the production engines or service, leave M3-11 evidence pending.

### 10.3 Benchmark DOCX di VPS

`pnpm bench:docx` dan `tools/bench/docx.mjs` hanya tersedia pada checkout M1-09. Jika pnpm menjawab `Command "bench:docx" not found`, checkout server masih lebih lama dan hasil tersebut bukan kegagalan benchmark; sinkronkan `package.json`, `tools/bench/`, fixture DOCX, dan perubahan Compose terlebih dahulu. Node yang dipakai juga harus memenuhi `>=26.15.1 <27`. Tool menerima `GOTENBERG_CONTAINER_ID` ketika container dijalankan lewat overlay atau `docker run` terisolasi, dan memakai parser PDF bounded bila `qpdf`/`pdfinfo` tidak tersedia di host.

Compose produksi sengaja tidak mem-publish Gotenberg ke host. Untuk benchmark satu kali, expose hanya ke loopback melalui override dev, lalu kembalikan service ke Compose produksi:

```bash
# Jalankan dari checkout yang sudah memuat script bench:docx.
docker compose -f docker-compose.yml -f docker-compose.override.yml up -d --force-recreate gotenberg
GOTENBERG_URL=http://127.0.0.1:3001 GOTENBERG_CONTAINER_ID="$(docker compose -f docker-compose.yml -f docker-compose.override.yml ps -q gotenberg)" pnpm bench:docx

docker compose -f docker-compose.yml -f docker-compose.override.yml stop gotenberg
docker compose -f docker-compose.yml up -d --force-recreate gotenberg
```

Jangan memakai port mapping tersebut sebagai konfigurasi produksi permanen. Setelah benchmark, verifikasi font di container yang direkreasi dan pastikan hanya Caddy yang mem-publish port.

## 11. Checklist ARM64 (jalankan `infra/scripts/check-arm64.sh`)

Skrip disalin ke image worker sebagai `/app/check-arm64.sh`; setelah build, jalankan `docker compose run --rm worker ./check-arm64.sh` agar pemeriksaan memakai runtime dan binary image yang sama. Pada verifikasi VPS, skrip lulus: host `aarch64`, Node `arm64`, Ghostscript 10.00.0, qpdf 11.3.0, Poppler 22.12.0, libheif 1.15.1, dan libvips Sharp 8.18.8 berhasil dimuat. Lingkungan pengembangan ini tidak memiliki Docker atau `heif-convert`, sehingga keberhasilan native HEIC dan ARM64 harus dicatat dari perintah deployment, bukan diklaim dari test mock.

- [x] `uname -m` = `aarch64`; semua image berarsitektur `arm64` (`docker image inspect --format '{{.Architecture}}'`).
- [x] Versi: `gs --version`, `qpdf --version`, `pdftoppm -v`, versi libheif dari `heif-convert --help`, Sharp memuat libvips (`node -e "console.log(require('sharp').versions)"`).
- [ ] Fixture HEIC, PDF, DOCX lolos corpus di VPS.
- [x] Pada verifikasi VPS ARM64, sample iPhone nyata lulus smoke job HEIC → JPG/WEBP melalui API, queue, worker, dan download; `heif-convert` tersedia. Default repository `HEIF_ENABLED=false` tetap dipertahankan dan capability tidak diaktifkan otomatis.
- [x] Gotenberg `GET /health` OK. Konversi DOCX contoh belum masuk scope M0-04 dan diverifikasi pada M1.
