#!/usr/bin/env bash
# Runs before the application starts in the disposable CI Compose project.
set -Eeuo pipefail

[[ ${COMPOSE_PROJECT_NAME:-} == berkasly-e2e && ${POSTGRES_DB:-} == berkasly_test ]]

compose() {
  docker compose --env-file .env -f docker-compose.yml "$@"
}

sql() {
  compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/migrations"
cp -R packages/db/prisma/migrations/{migration_lock.toml,0001_init,0002_file_derivatives} "$tmp/migrations/"

compose up -d --wait --wait-timeout 60 postgres
compose build worker
compose run --no-deps --rm --workdir /app/packages/db -e HOME=/tmp \
  -v "$tmp/migrations:/app/packages/db/prisma/migrations:ro" \
  --entrypoint ./node_modules/.bin/prisma worker migrate deploy

sql -c 'INSERT INTO "User" (id, email, "passwordHash") VALUES (gen_random_uuid(), '\''restore@e2e.test'\'', '\''test-hash'\'')'
bash infra/scripts/backup-db.sh .env docker-compose.yml "$tmp"
archives=("$tmp"/*.dump.gz)
[[ ${#archives[@]} == 1 && -s ${archives[0]} ]]
archive=${archives[0]}
compose exec -T postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc \
  --exclude-table=public._prisma_migrations | gzip > "$tmp/no-history.dump.gz"

bash infra/scripts/migrate-db.sh --env-file .env -f docker-compose.yml
sql -c 'UPDATE "User" SET "totpEnabled" = true'

if refusal=$(bash infra/scripts/restore-db.sh "$tmp/no-history.dump.gz" <<< "$POSTGRES_DB" 2>&1); then
  printf 'Restore accepted an archive without migration history\n' >&2
  exit 1
fi
grep -Fq 'backup has no Prisma migration history' <<< "$refusal"
[[ $(sql -c 'SELECT "totpEnabled" FROM "User"') == t ]]

bash infra/scripts/restore-db.sh "$archive" <<< "$POSTGRES_DB"
[[ $(sql -c 'SELECT email, "totpEnabled" FROM "User"') == 'restore@e2e.test|f' ]]
[[ $(sql -c "SELECT count(*) FROM _prisma_migrations WHERE migration_name = '0003_user_settings_totp' AND finished_at IS NOT NULL AND rolled_back_at IS NULL") == 1 ]]
