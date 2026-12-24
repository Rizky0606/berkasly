#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir "$root/project"
cp docker-compose.yml .dockerignore .env.example "$root/project/"
cd "$root/project"
cp .env.example .env
printf '\nCF_TUNNEL_TOKEN=legacy-dummy-token\n' >> .env
unset COMPOSE_PROFILES CF_TUNNEL_TOKEN_FILE

compose() {
  docker compose --env-file .env -f docker-compose.yml "$@"
}

compose config --format json > "$root/baseline.json"
printf '%s\n' dummy-token-file > .cf_tunnel_token
compose --profile cloudflare config --format json > "$root/default.json"
cp .cf_tunnel_token "$root/external-token"
CF_TUNNEL_TOKEN_FILE="$root/external-token" compose --profile cloudflare config --format json > "$root/custom.json"

node --input-type=module - "$root" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2];
for (const [mode, secretFile] of [
  ['baseline', null],
  ['default', join(root, 'project/.cf_tunnel_token')],
  ['custom', join(root, 'external-token')]
]) {
  const json = readFileSync(join(root, `${mode}.json`), 'utf8');
  assert.ok(!json.includes('legacy-dummy-token'), `Legacy env leaked into ${mode}`);
  assert.ok(!json.includes('dummy-token-file'), `File contents leaked into ${mode}`);
  const { services, secrets } = JSON.parse(json);
  const recipients = Object.entries(services)
    .filter(([, service]) => service.secrets?.some(({ source }) => source === 'cf_tunnel_token'))
    .map(([name]) => name);
  assert.deepEqual(recipients, secretFile === null ? [] : ['cloudflared']);
  if (secretFile !== null) {
    assert.equal(secrets.cf_tunnel_token.file, secretFile);
    assert.deepEqual(services.cloudflared.command.slice(-2), ['--token-file', '/run/secrets/cf_tunnel_token']);
  }
}
JS

printf 'FROM scratch\nCOPY . /\n' | docker build --network none -f - --output "$root/export" .
[[ -f "$root/export/.env.example" && ! -e "$root/export/.env" && ! -e "$root/export/.cf_tunnel_token" ]]
printf 'PASS Cloudflare secret isolation and build context\n'
