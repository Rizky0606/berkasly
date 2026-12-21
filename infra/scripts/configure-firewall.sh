#!/usr/bin/env bash
set -Eeuo pipefail

fail() {
  printf 'ERROR: %s\n' "$1" >&2
  exit 1
}

[ "$#" -eq 1 ] || fail 'Usage: configure-firewall.sh <ADMIN_SSH_CIDR>'
admin_ssh_cidr=$1
[ -n "$admin_ssh_cidr" ] || fail 'ADMIN_SSH_CIDR must not be empty'
command -v ufw >/dev/null 2>&1 || fail 'ufw is not installed'
command -v ipcalc >/dev/null 2>&1 || fail 'ipcalc is required to validate ADMIN_SSH_CIDR'
ipcalc -cs "$admin_ssh_cidr" >/dev/null 2>&1 || fail "Invalid ADMIN_SSH_CIDR: $admin_ssh_cidr"

remove_application_rules() {
  local app
  while IFS= read -r app; do
    [ -n "$app" ] || continue
    if ufw app info "$app" 2>/dev/null | grep -Eq '(^|[^0-9])(22|80|443)(,|/tcp)'; then
      ufw --force delete allow "$app" >/dev/null 2>&1 || true
    fi
  done < <(ufw app list | sed -n 's/^  //p')
}

remove_numbered_rules() {
  local rule_number
  while rule_number=$(ufw status numbered | sed -nE 's/^\[[[:space:]]*([0-9]+)\].*(22\/tcp|80\/tcp|443\/tcp|80,443\/tcp).*/\1/p' | sort -rn | head -n 1) && [ -n "$rule_number" ]; do
    ufw --force delete "$rule_number" >/dev/null
  done
}

# Remove every existing rule for managed ports before installing the replacement
# policy. This includes application profiles such as Nginx Full and OpenSSH.
# Existing SSH connections remain established while UFW rules are replaced; the
# new CIDR-scoped rule is installed immediately afterward.
remove_application_rules
remove_numbered_rules
ufw allow from "$admin_ssh_cidr" to any port 22 proto tcp comment 'Berkasly admin SSH'
ufw allow in on tailscale0 to any port 80 proto tcp comment 'Berkasly Caddy HTTP over Tailscale'
ufw allow in on tailscale0 to any port 443 proto tcp comment 'Berkasly Caddy HTTPS over Tailscale'
ufw default deny incoming
ufw default allow outgoing
ufw --force enable

ufw status numbered
ufw status verbose
if ufw status numbered | grep -Eq 'ALLOW.*Anywhere.*(22|80|443)(/tcp|,)' ; then
  fail 'UFW still has a broad rule for a managed port'
fi
