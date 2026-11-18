#!/usr/bin/env bash
set -euo pipefail

# Read SHA-256 digests, one per line, from stdin. The VPS does not store the raw bridge keys.
read -r claude_hash
read -r chatgpt_hash
approval_url=${1:-}
if [[ $EUID != 0 || ! $claude_hash =~ ^[0-9a-f]{64}$ || ! $chatgpt_hash =~ ^[0-9a-f]{64}$ || $claude_hash == "$chatgpt_hash" ]]; then
  echo 'Run as root and provide two distinct SHA-256 credential digests.' >&2
  exit 2
fi
if [[ -n $approval_url && ! $approval_url =~ ^https://[a-zA-Z0-9.-]+/claude-approval$ ]]; then
  echo 'Provide the HTTPS private Site approval page.' >&2
  exit 2
fi

lock=/root/.deploy-lock
mkdir -- "$lock"
work=$(mktemp -d /etc/fuel/.connector.XXXXXXXX)
settings=/etc/fuel/spike.env
anchor=/etc/nginx/snippets/crossmarket.conf
snippet=/etc/nginx/snippets/fuel-test.conf
include='include /etc/nginx/snippets/fuel-test.conf;'
touched=false

cleanup() {
  local status=$?
  set +e
  if ((status != 0)) && $touched; then
    cp -p -- "$work/anchor" "$anchor"
    for path in "$settings" "$snippet"; do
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

runuser -u postgres -- psql -Xq -v ON_ERROR_STOP=1 -d postgres <<'SQL'
SELECT 'CREATE DATABASE fuel_spike OWNER fuel'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'fuel_spike') \gexec
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_database WHERE datname = 'fuel_spike' AND datdba <> 'fuel'::regrole) THEN
    RAISE EXCEPTION 'Existing fuel_spike database has a different owner';
  END IF;
END $$;
REVOKE ALL PRIVILEGES ON DATABASE fuel_spike FROM PUBLIC;
SQL

cp -p -- "$anchor" "$work/anchor"
for path in "$settings" "$snippet"; do
  if [[ -f $path ]]; then cp -p -- "$path" "$work/${path##*/}"; fi
done
touched=true
install -m 0600 /dev/null "$settings"
printf 'FUEL_SPIKE_DATABASE_URL=postgresql://fuel@localhost/fuel_spike?host=/var/run/postgresql\nFUEL_SPIKE_CLAUDE_HASH=%s\nFUEL_SPIKE_CHATGPT_HASH=%s\n' \
  "$claude_hash" "$chatgpt_hash" > "$settings"
if [[ -n $approval_url ]]; then printf 'FUEL_SPIKE_APPROVAL_URL=%s\n' "$approval_url" >> "$settings"; fi

systemctl restart fuel.service
for attempt in {1..15}; do
  status=$(curl -sS --max-time 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:8791/test/api/tools 2>/dev/null || true)
  if [[ $status == 401 ]]; then break; fi
  sleep 1
done
if [[ $status != 401 ]]; then exit 1; fi

install -m 0644 /opt/fuel/current/deploy/fuel-test-nginx.conf "$snippet"
# The storefront installer already preserves this include point on the shared HTTPS host.
if ! grep -Fxq "$include" "$anchor"; then printf '\n%s\n' "$include" >> "$anchor"; fi
nginx -t
systemctl reload nginx
for attempt in {1..15}; do
  status=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' https://resalecommunity.store/fuel-test/api/tools 2>/dev/null || true)
  if [[ $status == 401 ]]; then break; fi
  sleep 1
done
if [[ $status != 401 ]]; then
  direct=$(curl -sS --max-time 5 --resolve resalecommunity.store:443:127.0.0.1 -o /dev/null -w '%{http_code}' \
    https://resalecommunity.store/fuel-test/api/tools 2>/dev/null || true)
  printf 'Expected HTTPS 401 without credentials. Public status: %s. Local vhost status: %s.\n' "$status" "$direct" >&2
  exit 1
fi
curl -fsS -o /dev/null https://resalecommunity.store/api/health
printf '%s\n' 'Fuel test connector is active over HTTPS.'
