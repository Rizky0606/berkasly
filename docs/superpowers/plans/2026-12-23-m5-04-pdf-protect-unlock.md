# M5-04 PDF Protect and Unlock

**Goal:** Add QPDF protect/unlock while passwords stay out of DB, queue data, API responses, argv, and logs. Follow approved design; no migrations, dependencies, M5-05, or credential changes.

## Steps
1. Add strict job schemas for `pdf.protect`/`pdf.unlock`; keep password separate from persisted options. Add Redis secret set/take/delete with 24h TTL and atomic GETDEL. Store secret before DB create/enqueue; rollback on failure; delete on cancel/delete. Keep BullMQ payload unchanged.
2. Add QPDF adapters and register them. Write 0600 password/argument files within job workDir; protect with AES-256 and ephemeral owner password; unlock with input password. Map authentication failure safely.
3. Consume worker secret once, fail closed if absent. Verify page count and encrypted output with password file; render protected preview from a temporary decrypted copy. Rely on finally workDir cleanup.
4. Add catalog, password UI, localization/error mapping, retry rejection in service/UI, processing docs, and focused tests.
5. Run affected tests, then `pnpm lint`, `pnpm typecheck`, `pnpm test` after all edits.

## Acceptance checks
- Password absent from persisted options/DTO, queue payload, argv, and logs; missing/expired secret fails closed.
- Protect/unlock require exactly one PDF; retry rejected; all secret-bearing temp files removed on success/failure/cancel.
- Output page count preserved, protected PDF verified with password, only encrypted output persisted alongside PNG preview.
