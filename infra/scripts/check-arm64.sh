#!/bin/sh
set -eu

fail() {
  printf 'ERROR: %s\n' "$1" >&2
  exit 1
}

if [ -d /app/node_modules/sharp ]; then
  cd /app
fi

architecture=$(uname -m)
printf 'uname -m: %s\n' "$architecture"
[ "$architecture" = 'aarch64' ] || fail "Expected aarch64 host, got $architecture"

image_architecture=$(node -p 'process.arch')
printf 'Node image architecture: %s\n' "$image_architecture"
[ "$image_architecture" = 'arm64' ] || fail "Expected arm64 Node runtime, got $image_architecture"

for binary in gs qpdf pdftoppm pdfinfo heif-convert; do
  command -v "$binary" >/dev/null 2>&1 || fail "Required binary is missing: $binary"
done

gs_version=$(gs --version) || fail 'Could not read Ghostscript version'
[ -n "$gs_version" ] || fail 'Ghostscript returned an empty version'
printf 'gs version: %s\n' "$gs_version"

qpdf_version=$(qpdf --version) || fail 'Could not read qpdf version'
[ -n "$qpdf_version" ] || fail 'qpdf returned an empty version'
printf 'qpdf version: %s\n' "$qpdf_version"

pdftoppm_output=$(pdftoppm -v 2>&1) || fail 'Could not read pdftoppm version'
pdftoppm_version=$(printf '%s\n' "$pdftoppm_output" | sed -n '1p')
[ -n "$pdftoppm_version" ] || fail 'pdftoppm returned an empty version'
printf 'pdftoppm version: %s\n' "$pdftoppm_version"

heif_output=$(heif-convert --help 2>&1) || fail 'Could not run heif-convert'
heif_version=$(printf '%s\n' "$heif_output" | sed -n '1s/.*libheif version: //p')
[ -n "$heif_version" ] || fail 'Could not parse heif-convert libheif version'
printf 'heif-convert version: %s\n' "$heif_version"

sharp_versions=$(node --input-type=module -e "import { createRequire } from 'node:module'; const sharp = createRequire(import.meta.url)('sharp'); if (!sharp.versions?.vips) process.exit(1); process.stdout.write(sharp.versions.vips)") || fail 'Sharp failed to load its libvips runtime'
[ -n "$sharp_versions" ] || fail 'Sharp returned an empty libvips version'
printf 'Sharp libvips version: %s\n' "$sharp_versions"
