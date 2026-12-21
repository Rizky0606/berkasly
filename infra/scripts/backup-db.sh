#!/usr/bin/env bash
# Daily PostgreSQL backup: pg_dump -Fc piped through gzip, 7-day local retention.
# Intended to run on the host as root (or a user in the docker group) via cron/systemd timer.
# Usage: backup-db.sh [ENV_FILE] [COMPOSE_FILE] [BACKUP_DIR]
set -Eeuo pipefail

fail() {
  printf 'ERROR: %s\n' "$1" >&2
  exit 1
}

env_file=${1:-.env}
compose_file=${2:-docker-compose.yml}
backup_dir=${3:-/var/backups/berkasly}
retention_days=7

[ -r "$env_file" ] || fail "Cannot read env file: $env_file"
command -v docker >/dev/null 2>&1 || fail 'docker is not installed'

read_env() {
  sed -n "s/^$1[[:space:]]*=[[:space:]]*\([^[:space:]#]*\).*$/\1/p" "$env_file" | head -n 1
}

db_user=$(read_env POSTGRES_USER)
db_name=$(read_env POSTGRES_DB)
[ -n "$db_user" ] || fail 'POSTGRES_USER is missing from the env file'
[ -n "$db_name" ] || fail 'POSTGRES_DB is missing from the env file'

# Confirm the postgres service is up before dumping.
docker compose --env-file "$env_file" -f "$compose_file" ps --status running postgres | grep -q postgres \
  || fail 'postgres service is not running; start the stack first'

mkdir -p "$backup_dir"
timestamp=$(date -u +%Y%m%dT%H%M%SZ)
dump_file="$backup_dir/${db_name}-${timestamp}.dump.gz"

# pg_dump connects over the container-local unix socket (local trust in the
# official image), so no password is passed or logged. Custom format (-Fc)
# compressed again by gzip is redundant but cheap; keep the documented .dump.gz
# suffix. Never echo credentials.
docker compose --env-file "$env_file" -f "$compose_file" exec -T postgres \
  pg_dump -U "$db_user" -d "$db_name" -Fc \
  | gzip -9 > "$dump_file"

[ -s "$dump_file" ] || { rm -f "$dump_file"; fail 'pg_dump produced an empty file'; }

# Basic integrity check: list the archive contents.
gzip -t "$dump_file" || { rm -f "$dump_file"; fail 'backup file failed gzip integrity check'; }

deleted=0
if [ "$(find "$backup_dir" -name '*.dump.gz' -type f | wc -l)" -gt "$retention_days" ]; then
  # shellcheck disable=SC2086  # word splitting is intended for find -name lists
  while IFS= read -r old; do
    rm -f "$old"
    deleted=$((deleted + 1))
  done < <(find "$backup_dir" -name '*.dump.gz' -type f -mtime +"$retention_days")
fi

size_bytes=$(stat -c '%s' "$dump_file" 2>/dev/null || stat -f '%z' "$dump_file")
printf '%s %s bytes retained=%s deleted=%s\n' "$(basename "$dump_file")" "$size_bytes" "$retention_days" "$deleted"
