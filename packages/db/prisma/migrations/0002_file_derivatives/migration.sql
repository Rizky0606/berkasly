-- Add source linkage for generated previews and other file derivatives.
ALTER TABLE "StoredFile" ADD COLUMN "sourceFileId" UUID;

ALTER TABLE "StoredFile"
  ADD CONSTRAINT "StoredFile_sourceFileId_fkey"
  FOREIGN KEY ("sourceFileId") REFERENCES "StoredFile"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "StoredFile_sourceFileId_idx" ON "StoredFile"("sourceFileId");
