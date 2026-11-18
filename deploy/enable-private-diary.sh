#!/usr/bin/env bash
set -euo pipefail

read -r key_hash
if [[ $EUID != 0 || ! $key_hash =~ ^[0-9a-f]{64}$ ]]; then
  echo 'Run as root. Provide the SHA-256 digest of the private owner key via stdin.' >&2
  exit 2
fi

lock=/root/.deploy-lock
mkdir -- "$lock"
work=$(mktemp -d /etc/fuel/.private.XXXXXXXX)
settings=/etc/fuel/private.env
anchor=/etc/nginx/snippets/crossmarket.conf
snippet=/etc/nginx/snippets/fuel-private.conf
include='include /etc/nginx/snippets/fuel-private.conf;'
paths=("$settings" "$anchor" "$snippet")
changed=false
cleanup() {
  local status=$?
  set +e
  if ((status != 0)) && $changed; then
    for path in "${paths[@]}"; do
      if [[ -f $work/${path##*/} ]]; then cp -p -- "$work/${path##*/}" "$path"; else rm -f -- "$path"; fi
    done
    nginx -t && systemctl reload nginx
    systemctl restart fuel.service
  fi
  rm -rf -- "$work"
  rmdir -- "$lock"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

test -f "$anchor"
for path in "${paths[@]}"; do
  if [[ -f $path ]]; then cp -p -- "$path" "$work/${path##*/}"; fi
done
changed=true
install -m 0600 /dev/null "$settings"
printf 'FUEL_OWNER_KEY_HASH=%s\n' "$key_hash" > "$settings"
systemctl restart fuel.service

install -m 0644 /opt/fuel/current/deploy/fuel-private-nginx.conf "$snippet"
if ! grep -Fxq "$include" "$anchor"; then printf '\n%s\n' "$include" >> "$anchor"; fi
nginx -t
systemctl reload nginx
for attempt in {1..15}; do
  status=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' https://resalecommunity.store/fuel-private/api/tools 2>/dev/null || true)
  if [[ $status == 401 ]]; then break; fi
  sleep 1
done
[[ $status == 401 ]]
curl -fsS -o /dev/null https://resalecommunity.store/api/health
printf '%s\n' 'Fuel private diary is live and denies unauthenticated API requests.'
