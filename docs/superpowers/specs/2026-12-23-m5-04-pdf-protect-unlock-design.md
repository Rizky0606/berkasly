# M5-04 PDF Protect and Unlock Design

## Scope

Implement only backlog item M5-04: PDF protect and unlock using the existing QPDF engine. M5-05 watermark is out of scope and remains a separate backlog item. Keep current storage, job lifecycle, worker, and preview architecture; do not add dependencies or schema migrations.

## Requirements

- Protect one unencrypted PDF using a supplied user password and basic selectable permissions.
- Unlock one encrypted PDF only when a supplied password is correct.
- Never persist or log passwords in PostgreSQL, job options, API responses, BullMQ payloads, process argv, or application logs.
- Verify output integrity and page count; provide the existing image-thumbnail PDF preview flow.
- Keep user-facing errors safe and localized; clean temporary files on success, failure, and cancellation.

## Design

### API and job contract

Add `pdf.protect` and `pdf.unlock` operations and catalog tools. Extend job submission with a separate transient `secret` field (password) that is parsed separately from regular operation options. Protect options contain only three booleans: allow printing, allow modifications, and allow text/graphic extraction; default all to allowed. Unlock has no persisted options. Reject batch submissions for these operations and require exactly one PDF input.

The submission service validates the normal operation/options, then writes the password to Redis under a random secret key associated with the new job ID. Only after successful secret storage does it persist the job and enqueue existing `{jobId, operation, userId}` data. On any later submission failure, remove the secret and roll back the queued job record as applicable. The API response is built from the persisted job and therefore never includes the transient secret.

### Secret lifecycle

Use the already-installed ioredis dependency and a namespaced key per job. Store the password as UTF-8 with a 24-hour TTL. Workers retrieve and delete the value atomically (Redis `GETDEL`) before invoking the adapter; a missing value fails closed with an actionable safe error. The worker constructs the queue broker with secret-store support. Cancellation removes the secret key. Configure cleanup to remove secrets when deleting/canceling jobs where service paths are available; TTL is the bound for abandoned records and worker-crash cases. Do not put secrets in BullMQ data or rely on Redis persistence settings as a security control.

### QPDF processing

Add QPDF protect/unlock adapters, each handling one input and writing a new UUID-named output in the per-job work directory. Use a mode-0600 temporary argument file for QPDF `@filename` arguments so passwords never enter argv; use a separate `--password-file` file for opening an encrypted input. The owner password for protection is generated randomly per run and never persisted. Protect uses AES 256-bit encryption and the three selected permission settings. Unlock uses `--decrypt` with the user-supplied password. Never overwrite the source.

Map QPDF authentication failures to a new `INVALID_PASSWORD` application error with a generic Indonesian message. Other QPDF diagnostics remain server-side only; no raw stderr is returned or logged. Preserve existing timeout, cancellation, output size, and per-job cleanup guarantees.

### Verification and preview

Extend PDF verification to accept a transient password file when checking an encrypted output and counting pages. For protect, use the supplied password. For unlock, verify the unencrypted output normally. Use QPDF to create an unencrypted temporary working copy of protected output only for rendering the existing thumbnail preview; do not persist that copy. Store only the encrypted PDF output and the thumbnail preview. Assert that page count is preserved between source and output. Keep existing MAX_PDF_PAGES limits and safe verification behavior.

### UI and retry

Expose localized protect and unlock catalog pages using the existing generic tool UI. Render the transient secret as `input type=password`, never as a normal string field. Regular protect permission options remain ordinary schema-backed booleans. Hide or disable one-click retry for these two operations and reject retry in `retryOwnerJob`, because persisted options intentionally cannot recreate the secret; the user starts a new job and enters the password again.

### Errors, cancellation, and recovery

Cancellation removes an unconsumed secret. If a worker crashes after consuming it, a retried BullMQ delivery must not process without credentials; fail safely and require a new job. If the secret expired, return a safe missing-secret error. Ensure normal finally cleanup removes password/argument files and temporary decrypted copies. Do not log secret values, argument-file contents, passwords, or raw QPDF diagnostics.

## Tests

Add focused tests for operation validation and secret exclusion from persisted options/DTO/queue; secret TTL, one-time retrieval, missing/expired secret, cancellation deletion, and rollback on enqueue failure; protect flags and password-file/argument-file usage; successful unlock and incorrect password safe mapping; output integrity/page-count preservation; temp file cleanup on success/failure/cancel; and retry rejection. Include assertions that secrets never appear in worker logs or process argv.

Run affected package tests first, then the repository-required `pnpm lint`, `pnpm typecheck`, and `pnpm test` after the final edit. Do not run a full suite before implementation edits are complete.

## Security and compatibility notes

- QPDF is invoked through the existing safe executor with argument arrays; never use shell strings.
- User and owner passwords must differ; generated owner password enforces this without additional user input.
- QPDF permissions are advisory to conforming PDF viewers and are not a DRM guarantee.
- AES-256 output may not open in very old PDF readers; use QPDF's secure modern default.
- Temporary files live only in the isolated job work directory, which the worker removes in `finally`.
