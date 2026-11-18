#!/usr/bin/env bash
set -euo pipefail

probe() {
  local name=$1 expected=$2 url=$3 actual
  actual=$(curl -sS --connect-timeout 5 --max-time 7 -o /dev/null -w '%{http_code}' "$url" 2>/dev/null || true)
  if [[ $actual != "$expected" ]]; then
    printf 'Fuel health check failed for %s (HTTP %s).\n' "$name" "${actual:-unknown}" >&2
    return 1
  fi
}

probe database 200 http://127.0.0.1:8791/health
probe private-application 200 https://resalecommunity.store/fuel-private/
probe private-authorization 401 https://resalecommunity.store/fuel-private/api/tools
