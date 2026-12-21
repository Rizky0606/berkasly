-- M4-07 Settings: per-owner retention defaults and optional TOTP 2FA.
ALTER TABLE "User" ADD COLUMN "retentionUploadHours" INTEGER;
ALTER TABLE "User" ADD COLUMN "retentionOutputHours" INTEGER;
ALTER TABLE "User" ADD COLUMN "totpSecret" TEXT;
ALTER TABLE "User" ADD COLUMN "totpEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "totpRecoveryHashes" JSONB;
