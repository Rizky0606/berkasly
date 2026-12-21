# ARCHITECTURE

## M0 worker pipeline

Worker memuat Job dan JobInput dari PostgreSQL, mengklaim `QUEUED → RUNNING` secara atomik, lalu membuat direktori kerja privat per UUID job. Input disalin melalui `StorageDriver`, divalidasi dari magic bytes dan batas konfigurasi, kemudian adapter di-resolve melalui registry.

Adapter menerima `AbortSignal`, batas pemrosesan, dan callback stage. Adapter heavy memakai semaphore `HEAVY_SLOTS`; worker light memakai concurrency BullMQ `LIGHT_CONCURRENCY`. Timeout membatalkan signal dan dipetakan menjadi `TIMEOUT`, sedangkan pembatalan parent dipetakan menjadi `CANCELLED`.

Setiap output harus berupa regular file non-empty di dalam workDir dan magic MIME-nya harus cocok dengan deklarasi adapter sebelum disalin ke storage dengan storage key baru. Worker membuat `StoredFile(OUTPUT|PREVIEW)`, menyimpan warning/metrics, lalu hanya menandai job `COMPLETED` setelah seluruh verifikasi dan persistensi berhasil.

Kegagalan diperbarui ke `FAILED` atau `CANCELLED` dengan pesan Indonesia yang aman. `finally` menghapus workDir dan melepaskan semaphore pada semua jalur.

## M0-12 retention cleanup

Worker menjalankan cleanup retensi segera saat bootstrap lalu tiap `CLEANUP_INTERVAL_MINUTES`. File non-pinned yang `expiresAt <= now`, artefak dari job `FAILED`/`CANCELLED` yang lebih lama dari `FAILED_ARTIFACT_TTL_HOURS`, dan workDir yatim yang lebih lama dari ambang tersebut diproses satu per satu. Referensi dari job `QUEUED` atau `RUNNING` dilindungi dengan filter database atomik.

Cleanup menandai `StoredFile.deletedAt` sebelum menghapus storage fisik. Jika penghapusan fisik atau row gagal, row bertanda `deletedAt` dipertahankan untuk retry siklus berikutnya. Setelah storage berhasil dihapus, referensi `JobInput` tidak aktif dan row file dihapus. Setiap siklus melog jumlah file, volume byte, dan workDir yang berhasil/gagal diproses.

## M3-11 benchmark and concurrency measurement

The repository defaults remain conservative for the 3 GB worker: `HEAVY_SLOTS=1`, `LIGHT_CONCURRENCY=2`, `SHARP_CONCURRENCY=2`, and `SHARP_CACHE_MEMORY_MB=100`. Run the orchestrator on the deployment host after the stack is healthy:

```bash
pnpm bench:orchestrate
```

`tools/bench/orchestrate.mjs` runs the image and DOCX corpus benchmarks with bounded, shell-free child processes, records host OCPU, and writes dated JSON/Markdown under `docs/bench/`. Set `WORKER_CONTAINER_ID` to a real worker container ID to sample Docker worker memory; otherwise the report explicitly says memory was not measured. Missing commands, fixtures, or services fail the run and do not write a completed report. Never fill the report with workstation numbers as a substitute for VPS evidence.

For the worst-case overlap, use a real large PDF fixture and a live authenticated deployment:

```bash
BENCH_BASE_URL=https://berkasly.example.test \
BENCH_EMAIL=owner@example.test BENCH_PASSWORD='...' \
PDF_BENCH_FIXTURE=/path/to/large.pdf \
WORKER_CONTAINER_ID=$(docker compose -f docker-compose.yml ps -q worker) \
pnpm bench:stress
```

The stress tool creates `pdf.compress` and `doc.to_pdf` jobs concurrently, polls both to terminal state, bounds all requests and subprocesses by `BENCH_STRESS_TIMEOUT_MS`, and records Docker memory samples when configured. It fails without writing a result when the deployment, credentials, or fixtures are unavailable. A successful report is evidence for this exact host/image/configuration only; repeat it after resource or engine changes.
