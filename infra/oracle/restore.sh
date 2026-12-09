#!/usr/bin/env bash
# Loads an unpacked nightly backup (db/ and storage/ folders, see
# .github/workflows/backup-oracle.yml) into the self-hosted Supabase on this
# machine. Run as root; normally started by .github/workflows/restore-oracle.yml.
#
#   sudo bash restore.sh /var/tmp/restore [--replace]
#
# Without --replace it refuses a database that already holds SYNAPSE data.
# With --replace it wipes the database and files first: never point that at
# the live server by accident.
set -euo pipefail

SRC="${1:?usage: restore.sh <dir> [--replace]}"
REPLACE="${2:-}"
DIR=/opt/supabase
HERE="$(cd "$(dirname "$0")" && pwd)"
log() { printf '===> %s\n' "$*"; }
for f in roles schema data; do [ -s "$SRC/db/$f.sql" ] || { echo "missing $SRC/db/$f.sql"; exit 1; }; done

cd "$DIR"
psql() { docker exec -i supabase-db psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q "$@"; }
envget() { grep "^$1=" .env | head -1 | cut -d= -f2-; }

has_data="$(psql -tAc "select to_regclass('public.tenants') is not null")"
if [ "$has_data" = "t" ]; then
  if [ "$REPLACE" != "--replace" ]; then
    echo "This database already holds SYNAPSE data. Re-run with --replace to wipe and restore."; exit 1
  fi
  log "Wiping the database and files (--replace)"
  sh run.sh stop
  docker volume ls -q | grep -E '^supabase_db-config$' | xargs -r docker volume rm >/dev/null
  rm -rf volumes/db/data volumes/storage/*
  sh run.sh start
fi

log "Restoring roles, schema and data"
{
  cat "$SRC/db/roles.sql" "$SRC/db/schema.sql"
  echo 'SET session_replication_role = replica;'
  cat "$SRC/db/data.sql"
} | psql --single-transaction

log "Row counts"
psql -tAc "select 'tenants', count(*) from public.tenants union all
           select 'patients', count(*) from public.patients union all
           select 'profiles', count(*) from public.profiles union all
           select 'auth.users', count(*) from auth.users union all
           select 'storage.objects', count(*) from storage.objects"

# PostgREST caches the schema; reload it after the restore.
psql -c "notify pgrst, 'reload schema'"

if [ -d "$SRC/storage" ]; then
  log "Uploading files"
  # Through a root-only env file, so the key never shows in the process list.
  envfile="$(mktemp)"; chmod 600 "$envfile"; trap 'rm -f "$envfile"' EXIT
  printf 'SUPABASE_URL=https://%s\nSUPABASE_SERVICE_ROLE_KEY=%s\n' "$(envget PROXY_DOMAIN)" "$(envget SERVICE_ROLE_KEY)" > "$envfile"
  docker run --rm --network host --env-file "$envfile" \
    -v "$HERE/../../scripts/backup:/app:ro" -v "$SRC/storage:/data:ro" \
    node:22-alpine node /app/import-storage.mjs /data
fi
log "Restore complete"
