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

**Spesifikasi aktual (isi saat M0-04):** `nproc = ___`, RAM = ___, disk = ___, region = ___.

## 2. Akses & jaringan

Pilih satu (catat di `DECISIONS.md`):

| Opsi | Cara | Catatan |
|---|---|---|
| **Tailscale (disarankan)** | Pasang Tailscale di VPS dan perangkat; Caddy mendengarkan hanya di antarmuka tailnet atau firewall hanya mengizinkan `tailscale0` | Tidak ada port publik; paling aman untuk pemakaian pribadi |
| Cloudflare Access | Domain di Cloudflare + kebijakan Access (email owner) di depan aplikasi | Port 443 publik tetapi hanya lalu lintas yang lolos Access |
| IP allowlist | Caddy `remote_ip` allowlist | Kurang praktis bila IP berubah |

Firewall dua lapis:
1. **Oracle VCN Security List/NSG:** buka hanya 22 (idealnya dibatasi IP/Tailscale), dan 80/443 bila memakai domain publik.
2. **`ufw`:** default deny incoming; izinkan sesuai kebutuhan. Catatan: Docker mem-publish port melewati `ufw`; karena itu hanya Caddy yang boleh memakai `ports:` di Compose (S-08).

## 3. Instalasi pertama

```bash
git clone <repo> berkasly && cd berkasly
cp .env.example .env
# isi: APP_DOMAIN, POSTGRES_PASSWORD, SESSION_SECRET (openssl rand -hex 32),
#      OWNER_EMAIL, OWNER_PASSWORD_HASH (argon2id; bungkus nilai dengan tanda kutip tunggal)
docker compose -f docker-compose.yml build
docker compose -f docker-compose.yml up -d
docker compose -f docker-compose.yml run --rm web pnpm db:deploy
docker compose -f docker-compose.yml ps        # semua harus healthy
```

Produksi **tidak** memakai `docker-compose.override.yml` (itu hanya untuk dev lokal); selalu sertakan `-f docker-compose.yml`.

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
| worker (+gs, qpdf, libvips) | 3 GB | 200–400 MB | Lonjakan saat gambar besar/Ghostscript |
| postgres | 768 MB | 150–300 MB | |
| redis | 256 MB | 20–50 MB | |
| gotenberg (LibreOffice) | 2,5 GB | 500–900 MB | Lonjakan saat konversi |
| **Subtotal limit** | ≈ 7,2 GB | ≈ 2,5–4 GB | Sisa ≈ 4,8 GB untuk OS cache, cadangan, dan M5 |

Tambahan bila diaktifkan (putuskan di ADR): ClamAV daemon ≈ 1–1,5 GB atau lebih; OCR (M5) ≈ 1–2 GB saat berjalan; Docling/ML > 2 GB (uji dulu).

Aturan: jumlah `mem_limit` tidak boleh melebihi ±75% RAM host; sisakan ruang untuk page cache dan lonjakan.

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
| PostgreSQL | `infra/scripts/backup-db.sh` (`pg_dump -Fc`, gzip) | Harian (systemd timer/cron) | 7 hari |
| `.env` + Caddyfile | Salin terenkripsi ke luar VPS (password manager/secret store) | Saat berubah | — |
| File pengguna | Tidak di-backup (sementara) | — | — |

Restore: `restore-db.sh <file>` ke database kosong lalu `pnpm db:deploy`. **Uji restore** minimal sekali di M4-03.

## 7. Pembaruan

```bash
git pull
docker compose -f docker-compose.yml build
docker compose -f docker-compose.yml run --rm web pnpm db:deploy   # migrasi dulu
docker compose -f docker-compose.yml up -d
docker compose -f docker-compose.yml ps
```

Update image engine (Gotenberg, Ghostscript, base image): bangun ulang, jalankan `pnpm test` + `corpus:check` + `tools/bench`, bandingkan dengan baseline (G-04) sebelum dipakai.

**Rollback:** `git checkout <tag-sebelumnya>`, build, `up -d`. Bila migrasi tidak kompatibel mundur, pulihkan DB dari backup terakhir (rencanakan migrasi destruktif dua tahap).

## 8. Operasi harian

```bash
docker compose -f docker-compose.yml logs -f --tail=200 worker
docker stats --no-stream
df -h /var/lib/docker
docker compose -f docker-compose.yml exec redis redis-cli llen bull:heavy:wait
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

## 10. Checklist ARM64 (jalankan `infra/scripts/check-arm64.sh`)

- [ ] `uname -m` = `aarch64`; semua image berarsitektur `arm64` (`docker image inspect --format '{{.Architecture}}'`).
- [ ] Versi: `gs --version`, `qpdf --version`, `pdftoppm -v`, `heif-convert --version`, Sharp memuat libvips (`node -e "console.log(require('sharp').versions)"`).
- [ ] Fixture HEIC, PDF, DOCX lolos corpus di VPS.
- [ ] Gotenberg `GET /health` OK; konversi DOCX contoh berhasil.
