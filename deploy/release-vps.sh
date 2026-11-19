#!/usr/bin/env bash
set -euo pipefail

revision=${1:-}
archive=${2:-}
if [[ $EUID != 0 || ! $revision =~ ^[0-9a-f]{40}$ || ! -f $archive ]]; then
  echo 'Usage: as root, bash release-vps.sh <full git SHA> <git archive .tar>' >&2
  exit 2
fi
if [[ $(git get-tar-commit-id < "$archive") != "$revision" ]]; then
  echo 'Archive commit differs from the requested revision.' >&2
  exit 2
fi

app=/opt/fuel
release="$app/releases/$revision"
current="$app/current"
unit=/etc/systemd/system/fuel.service
codex_unit=/etc/systemd/system/fuel-codex.service
codex_available=false
if [[ -x $app/codex/node_modules/.bin/codex ]] && id fuel-codex >/dev/null 2>&1; then codex_available=true; fi
lock=/root/.deploy-lock
if ! mkdir -- "$lock"; then
  echo 'A shared VPS deployment is in progress. Retry when its lock is released.' >&2
  exit 1
fi
stage=
previous=
switched=false

cleanup() {
  local status=$?
  set +e
  if ((status != 0)) && $switched; then
    systemctl stop fuel.service
    if $codex_available; then
      systemctl stop fuel-codex.service
      if [[ -f $stage/previous-codex.service ]]; then
        install -m 0644 "$stage/previous-codex.service" "$codex_unit"
      else
        rm -f -- "$codex_unit"
      fi
    fi
    if [[ -n $previous ]]; then
      ln -s -- "$previous" "$stage/rollback"
      mv -Tf -- "$stage/rollback" "$current"
    else
      rm -f -- "$current"
    fi
    if [[ -f $stage/previous.service ]]; then
      install -m 0644 "$stage/previous.service" "$unit"
    else
      rm -f -- "$unit"
    fi
    systemctl daemon-reload
    if [[ -n $previous ]]; then systemctl start fuel.service; fi
    if [[ -f $stage/previous-codex.service ]]; then systemctl start fuel-codex.service; fi
  fi
  if [[ -n $stage ]]; then rm -rf -- "$stage"; fi
  rmdir -- "$lock"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if ! id fuel >/dev/null 2>&1; then
  useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin fuel
fi
install -d -m 0755 "$app" "$app/releases"
install -d -m 0750 /etc/fuel
if [[ ! -e /etc/fuel/fuel.env ]]; then
  install -m 0600 /dev/null /etc/fuel/fuel.env
  cat > /etc/fuel/fuel.env <<'ENV'
DATABASE_URL=postgresql://fuel@localhost/fuel?host=/var/run/postgresql
HOST=127.0.0.1
PORT=8791
ENV
fi

runuser -u postgres -- psql -Xq -v ON_ERROR_STOP=1 -d postgres <<'SQL'
SELECT 'CREATE ROLE fuel LOGIN CONNECTION LIMIT 12'
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'fuel') \gexec

DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_authid WHERE rolname = 'fuel'
             AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolpassword IS NOT NULL))
     OR EXISTS (SELECT FROM pg_auth_members WHERE member = 'fuel'::regrole) THEN
    RAISE EXCEPTION 'Existing fuel role has unexpected privileges';
  END IF;
END $$;

SELECT 'CREATE DATABASE fuel OWNER fuel'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'fuel') \gexec

DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_database WHERE datname = 'fuel' AND datdba <> 'fuel'::regrole) THEN
    RAISE EXCEPTION 'Existing fuel database has a different owner';
  END IF;
END $$;

REVOKE ALL PRIVILEGES ON DATABASE fuel FROM PUBLIC;
SQL

stage=$(mktemp -d "$app/.release.XXXXXXXX")
if [[ ! -d $release ]]; then
  install -d -o fuel -g fuel -m 0755 "$stage/build" "$stage/build/source"
  chmod 0711 "$stage"
  tar -xf "$archive" --no-same-owner --no-same-permissions -C "$stage/build/source"
  chown -hR fuel:fuel "$stage/build/source"
  (
    cd "$stage/build/source"
    runuser -u fuel -- env HOME="$stage/build" COREPACK_DEFAULT_TO_LATEST=0 CI=true bash -eu <<'BUILD'
nice -n 10 corepack pnpm install --frozen-lockfile --ignore-scripts
nice -n 10 corepack pnpm build
corepack pnpm install --prod --frozen-lockfile --ignore-scripts
BUILD
  )
  chown -hR root:root "$stage/build/source"
  mv -T -- "$stage/build/source" "$release"
fi

previous=$(readlink -- "$current" || true)
if [[ -f $unit ]]; then cp -- "$unit" "$stage/previous.service"; fi
if $codex_available && [[ -f $codex_unit ]]; then cp -- "$codex_unit" "$stage/previous-codex.service"; fi
ln -s -- "$release" "$stage/next"
mv -Tf -- "$stage/next" "$current"
switched=true
install -m 0644 "$release/deploy/fuel.service" "$unit"
if $codex_available; then install -m 0644 "$release/deploy/fuel-codex.service" "$codex_unit"; fi
systemctl daemon-reload
systemctl restart fuel.service

# The local health probe verifies the application and its migrated database.
for attempt in {1..15}; do
  if systemctl is-active --quiet fuel.service \
    && [[ $(curl -fsS --max-time 3 http://127.0.0.1:8791/health 2>/dev/null) == '{"status":"ok"}' ]]; then
    systemctl enable fuel.service
    if $codex_available; then
      systemctl enable fuel-codex.service
      systemctl restart fuel-codex.service
    fi
    printf 'Fuel %s is healthy on 127.0.0.1:8791.\n' "$revision"
    exit 0
  fi
  sleep 1
done
journalctl -u fuel.service --no-pager -n 12 >&2
exit 1
