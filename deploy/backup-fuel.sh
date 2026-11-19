#!/usr/bin/env bash
set -euo pipefail
umask 077

directory=/var/lib/fuel-backup
stamp=$(date -u +%Y%m%dT%H%M%SZ)
temporary=$(mktemp --tmpdir="$directory" .backup.XXXXXXXX)
trap 'rm -f -- "$temporary"' EXIT

runuser -u fuel -- pg_dump --dbname=fuel --host=/var/run/postgresql --format=custom --no-owner --no-privileges \
  --exclude-table-data=public.owner_sessions --exclude-table-data='public.test_oauth_*' \
  --exclude-table-data=public.dexcom_connections --exclude-table-data=public.meal_ai_connections > "$temporary"
pg_restore --list "$temporary" > /dev/null
test -s "$temporary"
mv -T -- "$temporary" "$directory/fuel-$stamp.dump"
find "$directory" -maxdepth 1 -type f -name 'fuel-????????T??????Z.dump' -mtime +14 -delete
printf '%s\n' 'Created and validated Fuel database archive.'
