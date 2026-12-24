# DATABASE

PostgreSQL + Prisma. Skema di bawah adalah **draf awal** untuk M0; finalisasi lewat migrasi pertama.

## 1. Skema Prisma (draf)

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

enum FileRole {
  ORIGINAL
  OUTPUT
  PREVIEW
}

enum JobStatus {
  QUEUED
  RUNNING
  COMPLETED
  FAILED
  CANCELLED
}

model User {
  id                   String    @id @default(uuid()) @db.Uuid
  email                String    @unique
  passwordHash         String
  retentionUploadHours Int?      // M4-07: null = pakai env UPLOAD_TTL_HOURS; 1-168
  retentionOutputHours Int?      // null = pakai env OUTPUT_TTL_HOURS; 1-168; worker menerapkan TTL owner ke OUTPUT/PREVIEW
  totpSecret           String?   // M4-07: base32 (TOTP off bila null)
  totpEnabled          Boolean   @default(false)
  totpRecoveryHashes   Json?     // 8 kode cadangan; HMAC-SHA-256 berkunci SESSION_SECRET
  createdAt            DateTime  @default(now()) @db.Timestamptz
  sessions             Session[]
  files                StoredFile[]
  jobs                 Job[]
}

model Session {
  id        String   @id @default(uuid()) @db.Uuid
  userId    String   @db.Uuid
  tokenHash String   @unique        // hash dari token cookie; token mentah tidak disimpan
  userAgent String?
  ip        String?
  expiresAt DateTime @db.Timestamptz
  createdAt DateTime @default(now()) @db.Timestamptz
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@index([expiresAt])
}

model StoredFile {
  id           String    @id @default(uuid()) @db.Uuid
  userId       String    @db.Uuid
  role         FileRole
  jobId        String?   @db.Uuid          // job penghasil (OUTPUT/PREVIEW)
  originalName String                       // hanya metadata tampilan
  storageKey   String    @unique            // mis. outputs/2026/12/<uuid>
  mime         String                       // hasil deteksi magic bytes
  sizeBytes    BigInt
  sha256       String
  pageCount    Int?
  width        Int?
  height       Int?
  sourceFileId String?   @db.Uuid          // output/preview turunan dari file ini
  pinned       Boolean   @default(false)
  expiresAt    DateTime? @db.Timestamptz    // null hanya jika pinned
  deletedAt    DateTime? @db.Timestamptz
  createdAt    DateTime  @default(now()) @db.Timestamptz

  user         User       @relation(fields: [userId], references: [id], onDelete: Cascade)
  producedBy   Job?       @relation("JobOutputs", fields: [jobId], references: [id], onDelete: SetNull)
  inputOf      JobInput[]
  sourceFile   StoredFile? @relation("FileDerivatives", fields: [sourceFileId], references: [id], onDelete: SetNull)
  derivedFiles StoredFile[] @relation("FileDerivatives")

  @@index([expiresAt])
  @@index([jobId])
  @@index([userId, createdAt])
}

model Job {
  id           String     @id @default(uuid()) @db.Uuid
  userId       String     @db.Uuid
  operation    String                        // OperationId, mis. "pdf.compress"
  queue        String                        // "heavy" | "light"
  status       JobStatus  @default(QUEUED)
  stage        String?                       // validating | processing | verifying | previewing
  options      Json                          // sudah divalidasi Zod
  warnings     Json?                         // [{code, message, details?}]
  metrics      Json?                         // durasi, attempts, bytes in/out
  errorCode    String?
  errorMessage String?                       // pesan aman untuk pengguna
  attempts     Int        @default(0)
  queuedAt     DateTime   @default(now()) @db.Timestamptz
  startedAt    DateTime?  @db.Timestamptz
  finishedAt   DateTime?  @db.Timestamptz
  createdAt    DateTime   @default(now()) @db.Timestamptz

  user         User         @relation(fields: [userId], references: [id], onDelete: Cascade)
  inputs       JobInput[]
  outputs      StoredFile[] @relation("JobOutputs")

  @@index([status, createdAt])
  @@index([userId, createdAt])
}

model JobInput {
  jobId    String @db.Uuid
  fileId   String @db.Uuid
  position Int
  job      Job        @relation(fields: [jobId], references: [id], onDelete: Cascade)
  file     StoredFile @relation(fields: [fileId], references: [id], onDelete: Restrict)

  @@id([jobId, fileId])
  @@index([fileId])
}

model AuditEvent {
  id        String   @id @default(uuid()) @db.Uuid
  userId    String?  @db.Uuid
  type      String                      // login_success, login_failed, file_deleted, job_created, ...
  ip        String?
  meta      Json?
  createdAt DateTime @default(now()) @db.Timestamptz

  @@index([type, createdAt])
}
```

## 2. Catatan desain

- **Single owner:** tabel `User` tetap ada agar relasi bersih dan mudah diperluas; seed membuat satu user dari env (`OWNER_EMAIL`, `OWNER_PASSWORD_HASH`).
- **Token sesi:** cookie berisi token acak 32 byte; DB menyimpan hash (SHA-256). Sesi kedaluwarsa dibersihkan cleanup service.
- **`JobInput.file` memakai `Restrict`:** file input tidak boleh terhapus saat job masih memakainya; cleanup memeriksa referensi job aktif.
- **`expiresAt` null hanya saat `pinned = true`.** Cleanup: hapus bila `expiresAt < now() AND pinned = false`.
- **Penghapusan:** tandai `deletedAt` → service menghapus file fisik → hapus baris. Jika hapus fisik gagal, baris tetap dengan `deletedAt` agar dicoba ulang.
- **Warnings/metrics sebagai JSON** agar skema tidak berubah tiap operasi baru.
- **Pencarian riwayat:** cukup `userId + createdAt`; tidak perlu full-text pada MVP.

## 3. Migrasi dan seed

- `pnpm db:migrate` untuk development. Untuk produksi, jalankan `bash infra/scripts/migrate-db.sh` setelah PostgreSQL siap dan image worker versi target tersedia. Migrasi di-commit.
- Seed membuat akun owner bila belum ada dan memperbarui hash password bila email sudah terdaftar. Jangan jalankan seed pada pembaruan rutin.
- Rekonsiliasi saat worker start: job `QUEUED` di DB tanpa job BullMQ → antri ulang; job `RUNNING` lebih dari batas timeout tanpa heartbeat → `FAILED` (`TIMEOUT`).

## 4. Backup

`pg_dump -Fc` harian via `infra/scripts/backup-db.sh` (systemd timer), simpan 7 hari lokal + salinan terenkripsi ke luar VPS (opsional, ADR-0049). `infra/scripts/restore-db.sh` mengganti skema `public` dari arsip beserta riwayat `_prisma_migrations`, lalu menjalankan migrasi yang masih tertunda. File pengguna tidak ikut backup default (sementara, 24 jam). Lihat prosedur di `docs/DEPLOYMENT.md` §6.
