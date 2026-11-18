#!/usr/bin/env bash
set -euo pipefail
umask 077

read -r envelope
if [[ $EUID != 0 || ! $envelope =~ ^[0-9a-f]{32}:[0-9a-f]{64}$ ]]; then
  echo 'Run as root and provide the salted password verifier on stdin.' >&2
  exit 2
fi

lock=/root/.deploy-lock
mkdir -- "$lock"
settings=/etc/fuel/unlock.env
work=$(mktemp -d /etc/fuel/.unlock.XXXXXXXX)
changed=false
cleanup() {
  local status=$?
  set +e
  if ((status != 0)) && $changed; then
    if [[ -f $work/previous ]]; then cp -p -- "$work/previous" "$settings"; else rm -f -- "$settings"; fi
    systemctl restart fuel.service
  fi
  rm -rf -- "$work"
  rmdir -- "$lock"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ -f $settings ]]; then cp -p -- "$settings" "$work/previous"; fi
printf 'FUEL_OWNER_PASSWORD_HASH=%s\n' "$envelope" > "$work/next"
changed=true
mv -T -- "$work/next" "$settings"
systemctl restart fuel.service

for attempt in {1..12}; do
  if html=$(curl -fsS --max-time 5 https://resalecommunity.store/fuel-private/unlock 2>/dev/null) && [[ $html == *'inputmode="numeric"'* ]]; then
    break
  fi
  sleep 1
done
[[ $html == *'inputmode="numeric"'* ]]
[[ $(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' https://resalecommunity.store/fuel-private/api/session) == 401 ]]
curl -fsS --max-time 5 -o /dev/null https://resalecommunity.store/api/health
printf '%s\n' 'Fuel password unlock is active.'
