#!/usr/bin/env bash
# Full restore of a backup-db.sh archive into the running postgres container.
# Replaces the public schema, including the archived Prisma migration history,
# then applies migrations that are pending in the target worker image.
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

running=$(compose ps --status running --services)
grep -Fxq postgres <<< "$running" || fail 'postgres service is not running; start the stack first'
if grep -Exq 'web|worker' <<< "$running"; then
  fail 'web or worker is running; stop both before restoring'
fi

archive_contents=$(gzip -dc "$backup_file" | compose exec -T postgres pg_restore --list) \
  || fail 'backup file is not a readable PostgreSQL archive'
grep -Eq '^[0-9]+; [0-9]+ [0-9]+ TABLE DATA public _prisma_migrations ' <<< "$archive_contents" \
  || fail 'backup has no Prisma migration history; recover using its matching release before upgrading'

printf 'Restoring %s into database %s. This DROPS the current public schema.\n' "$(basename "$backup_file")" "$db_name"
printf 'Type the database name to confirm: '
read -r confirmation
[ "$confirmation" = "$db_name" ] || fail 'confirmation did not match; aborting'

# Replacing the schema removes objects that are newer than the archive. Commit
# only after pg_restore has emitted the complete SQL stream and psql accepts it.
{
  printf 'BEGIN;\nDROP SCHEMA public CASCADE;\nCREATE SCHEMA public;\n'
  if gzip -dc "$backup_file" | compose exec -T postgres pg_restore --no-owner --clean --if-exists --file=-; then
    printf '\nCOMMIT;\n'
  else
    exit 1
  fi
} | compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U "$db_user" -d "$db_name" -f -

bash "$(dirname "${BASH_SOURCE[0]}")/migrate-db.sh" --env-file "$env_file" -f "$compose_file"

printf 'Restore complete. Start the app again:\n'
printf '  docker compose -f %s up -d\n' "$compose_file"
