#!/usr/bin/env bash
# Disk usage alert for the volume holding Docker data. Posts to ALERT_HOST_WEBHOOK_URL
# through the authenticated loopback Telegram relay when usage >= DISK_ALERT_PCT.
# Usage: disk-alert.sh [ENV_FILE] [PATH] [STATE_FILE]
set -Eeuo pipefail

fail() {
  printf 'ERROR: %s\n' "$1" >&2
  exit 1
}

env_file=${1:-.env}
alert_path=${2:-/var/lib/docker}
state_file=${3:-/var/tmp/berkasly-disk-alert.last}

[ -r "$env_file" ] || fail "Cannot read env file: $env_file"
[ -d "$alert_path" ] || fail "Path does not exist: $alert_path"
command -v df >/dev/null 2>&1 || fail 'df is not installed'

read_env() {
  sed -n "s/^$1[[:space:]]*=[[:space:]]*\([^[:space:]#]*\).*$/\1/p" "$env_file" | head -n 1
}

webhook_url=$(read_env ALERT_HOST_WEBHOOK_URL)
webhook_token=$(read_env ALERT_WEBHOOK_TOKEN)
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
  [[ "$webhook_url" == 'http://127.0.0.1:12781/alert' ]] || fail 'ALERT_HOST_WEBHOOK_URL must use the local alert relay'
  [[ "$webhook_token" =~ ^[A-Za-z0-9_-]{32,}$ ]] || fail 'ALERT_WEBHOOK_TOKEN must be a URL-safe token of at least 32 characters'
  command -v curl >/dev/null 2>&1 || fail 'curl is not installed but ALERT_HOST_WEBHOOK_URL is set'
  if ! curl -fsS --max-time 10 --proto '=http' --noproxy '*' -X POST "$webhook_url" \
    --config - \
    --data-urlencode "text=$message" <<EOF
header = "Authorization: Bearer $webhook_token"
EOF
  then
    fail 'alert relay POST failed'
  fi
fi
touch "$state_file"
