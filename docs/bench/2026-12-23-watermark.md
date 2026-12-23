# PDF watermark ARM64 benchmark status — 2026-12-23

## Scope

M5-05 uses the existing `pdf-lib@1.17.1` dependency in the Node worker. The planned benchmark is an end-to-end watermark run on the target ARM64 worker image, recording elapsed time, peak memory, output size, and PDF/page-count validity under the worker's configured limits.

## Status

The ARM64 run was not performed. Docker was unavailable in the implementation environment, and no SSH host for the VPS was configured. Therefore no target-image build, ARM64 smoke test, timing, memory, or output-size measurement is claimed here.

Local unit and worker tests exercise watermark content, selected pages, page-count preservation, worker output verification, preview persistence, and cleanup; these do not establish ARM64 compatibility or resource usage.

## Completion requirement

Run the watermark adapter through the target ARM64 worker image using a generated, non-sensitive PDF; record the image identity, architecture, input page count/size, limits, elapsed time, peak memory, output size, output verification, and preview result. Keep this backlog benchmark item open until that evidence exists.
