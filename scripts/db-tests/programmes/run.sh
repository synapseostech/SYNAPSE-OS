#!/usr/bin/env bash
# Runs the HIV, mental-health and community programme scenario on a throwaway local PostgreSQL 16.
# Needs the server binaries (apt install postgresql-16). Nothing else is touched.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
BIN="${PG_BIN:-/usr/lib/postgresql/16/bin}"
WORK="$(mktemp -d)"; SOCK="$(mktemp -d /tmp/progpg.XXXX)"; PORT="${PG_PORT:-55443}"
trap '"$BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK" "$SOCK"' EXIT
"$BIN/initdb" -D "$WORK/data" -U postgres -A trust >/dev/null
"$BIN/pg_ctl" -D "$WORK/data" -o "-p $PORT -k $SOCK -c listen_addresses=''" -l "$WORK/log" -w start >/dev/null
psql -h "$SOCK" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q -X -f "$DIR/scenario.sql" 2>&1 | grep -v NOTICE
