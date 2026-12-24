#!/usr/bin/env bash
set -Eeuo pipefail

# Accept Compose options so restores and tests can select their own project and files.
if [ "$#" -eq 0 ]; then
  set -- -f docker-compose.yml
fi

exec docker compose "$@" run --no-deps --rm -T --workdir /app/packages/db \
  -e HOME=/tmp --entrypoint ./node_modules/.bin/prisma worker migrate deploy
