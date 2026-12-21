#!/usr/bin/env bash
# Disk usage alert for the volume holding Docker data. Posts to ALERT_WEBHOOK_URL
# when usage >= DISK_ALERT_PCT. No webhook configured -> log-only.
# Usage: disk-alert.sh [ENV_FILE] [COMPOSE_FILE] [PATH]
set -Eeuo pipefail

fail() {
  printf 'ERROR: %s\n' "$1" >&2
  exit 1
}

env_file=${1:-.env}
compose_file=${2:-docker-compose.yml}
alert_path=${3:-/var/lib/docker}
state_file=/var/tmp/berkasly-disk-alert.last

[ -r "$env_file" ] || fail "Cannot read env file: $env_file"
[ -d "$alert_path" ] || fail "Path does not exist: $alert_path"
command -v df >/dev/null 2>&1 || fail 'df is not installed'

read_env() {
  sed -n "s/^$1[[:space:]]*=[[:space:]]*\([^[:space:]#]*\).*$/\1/p" "$env_file" | head -n 1
}

webhook_url=$(read_env ALERT_WEBHOOK_URL)
threshold_pct=$(read_env DISK_ALERT_PCT)
threshold_pct=${threshold_pct:-80}

used_pct=$(df --output=pcent "$alert_path" | tail -n 1 | tr -dc '0-9')
printf 'disk: %s used=%s%% threshold=%s%%\n' "$alert_path" "$used_pct" "$threshold_pct"

[ "$used_pct" -ge "$threshold_pct" ] || exit 0

# Debounce: at most one alert per hour.
if [ -f "$state_file" ] && [ -n "$(find "$state_file" -mmin -60 2>/dev/null)" ]; then
  printf 'alert already sent within the last hour; skipping\n'
  exit 0
fi

message="[berkasly] DISK_FULL: ${used_pct}% used on ${alert_path} (threshold ${threshold_pct}%)"
printf '%s\n' "$message"
if [ -n "$webhook_url" ]; then
  command -v curl >/dev/null 2>&1 || fail 'curl is not installed but ALERT_WEBHOOK_URL is set'
  curl -fsS --max-time 10 -X POST "$webhook_url" \
    -H 'content-type: application/json' \
    -d "$(printf '{"content": "%s", "text": "%s"}' "$message" "$message")" \
    || fail 'webhook POST failed'
fi
touch "$state_file"
