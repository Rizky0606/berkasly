#!/usr/bin/env bash
# Full restore of a backup-db.sh archive into the running postgres container.
# Drops and recreates the public schema, restores, baselines migration history
# (pg_dump does not carry _prisma_migrations), and redeploys migrations.
# Stop web and worker first: restore of a live database is not supported.
# Usage: restore-db.sh <backup.dump.gz> [ENV_FILE] [COMPOSE_FILE]
set -Eeuo pipefail

fail() {
  printf 'ERROR: %s\n' "$1" >&2
  exit 1
}

[ "$#" -ge 1 ] || fail 'Usage: restore-db.sh <backup.dump.gz> [ENV_FILE] [COMPOSE_FILE]'
backup_file=$1
env_file=${2:-.env}
compose_file=${3:-docker-compose.yml}

[ -r "$env_file" ] || fail "Cannot read env file: $env_file"
[ -r "$backup_file" ] || fail "Cannot read backup file: $backup_file"
[ -r "$compose_file" ] || fail "Cannot read compose file: $compose_file"
[ -d packages/db/prisma/migrations ] || fail 'packages/db/prisma/migrations not found; run from the deployment root'
command -v docker >/dev/null 2>&1 || fail 'docker is not installed'
command -v gzip >/dev/null 2>&1 || fail 'gzip is not installed'

read_env() {
  sed -n "s/^$1[[:space:]]*=[[:space:]]*\([^[:space:]#]*\).*$/\1/p" "$env_file" | head -n 1
}

db_user=$(read_env POSTGRES_USER)
db_name=$(read_env POSTGRES_DB)
[ -n "$db_user" ] || fail 'POSTGRES_USER is missing from the env file'
[ -n "$db_name" ] || fail 'POSTGRES_DB is missing from the env file'

gzip -t "$backup_file" || fail 'backup file failed gzip integrity check'

compose() {
  docker compose --env-file "$env_file" -f "$compose_file" "$@"
}

compose ps --status running postgres | grep -q postgres \
  || fail 'postgres service is not running; start the stack first'
compose ps --status running web | grep -q web && fail 'web is running; stop it first: docker compose -f '"$compose_file"' stop web worker'
compose ps --status running worker | grep -q worker && fail 'worker is running; stop it first: docker compose -f '"$compose_file"' stop web worker'

printf 'Restoring %s into database %s. This DROPS the current public schema.\n' "$(basename "$backup_file")" "$db_name"
printf 'Type the database name to confirm: '
read -r confirmation
[ "$confirmation" = "$db_name" ] || fail 'confirmation did not match; aborting'

# gunzip on the host, pipe the custom-format archive to pg_restore inside the
# container via stdin. --clean --if-exists drops existing objects first.
gunzip -c "$backup_file" | compose exec -T postgres \
  pg_restore -U "$db_user" -d "$db_name" --no-owner --clean --if-exists --exit-on-error

# pg_dump does not include _prisma_migrations, so mark every migration as
# applied, then deploy anything pending (in case the backup predates a release).
for migration in packages/db/prisma/migrations/*/; do
  name=$(basename "$migration")
  # Fails when the migration is already recorded; that is fine.
  compose run --rm --entrypoint sh -e HOME=/tmp worker -c "cd packages/db && npx prisma migrate resolve --applied '$name'" >/dev/null 2>&1 \
    && printf 'baseline: %s\n' "$name" || printf 'baseline: %s (already recorded)\n' "$name"
done
compose run --rm --entrypoint sh -e HOME=/tmp worker -c 'cd packages/db && npx prisma migrate deploy'

printf 'Restore complete. Start the app again:\n'
printf '  docker compose -f %s up -d\n' "$compose_file"
