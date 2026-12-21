#!/usr/bin/env bash
set -Eeuo pipefail

fail() {
  printf 'ERROR: %s\n' "$1" >&2
  exit 1
}

[ "$#" -le 2 ] || fail 'Usage: check-network.sh [ENV_FILE] [COMPOSE_FILE]'
env_file=${1:-.env}
compose_file=${2:-docker-compose.yml}
[ -r "$env_file" ] || fail "Cannot read env file: $env_file"
command -v ip >/dev/null 2>&1 || fail 'ip is not installed'
command -v docker >/dev/null 2>&1 || fail 'docker is not installed'

bind_ip=$(sed -n 's/^CADDY_BIND_IP[[:space:]]*=[[:space:]]*\([^[:space:]#]*\).*$/\1/p' "$env_file" | head -n 1)
[ -n "$bind_ip" ] || fail 'CADDY_BIND_IP is missing from the env file'
tailscale_ip=$(ip -4 -o addr show dev tailscale0 | awk '{sub(/\/.*/, "", $4); print $4; exit}')
[ -n "$tailscale_ip" ] || fail 'tailscale0 has no IPv4 address'
[ "$bind_ip" = "$tailscale_ip" ] || fail "CADDY_BIND_IP must match tailscale0 ($tailscale_ip)"

CADDY_BIND_IP="$bind_ip" docker compose --env-file "$env_file" -f "$compose_file" config >/dev/null
printf 'CADDY_BIND_IP=%s\ntailscale0=%s\n' "$bind_ip" "$tailscale_ip"
