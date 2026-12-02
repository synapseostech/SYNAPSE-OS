#!/usr/bin/env bash
# Feature-contract test for supabase/migrations/20261202120000_interop_partner_gateway.sql
# on a disposable PostgreSQL 16 (Docker, or local binaries when Docker cannot
# fetch the image), with stub tenants/profiles/auth.uid().
# Checks: applies twice (idempotent), facility admins read only their own
# facility, other roles and other tenants read nothing, clients cannot write,
# secret columns are not selectable, and the exchange log is append-only.
#
# Run: bash scripts/db-tests/interop-gateway.isolated.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
name="synapse-interop-gateway-test-$$"
export PGHOST=127.0.0.1 PGUSER=postgres PGDATABASE=postgres
export PGPASSWORD="$(openssl rand -hex 24)"
datadir=""
pgbin=""
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  if [ -n "$datadir" ]; then
    "$pgbin/pg_ctl" -D "$datadir" -m immediate stop >/dev/null 2>&1 || true
    rm -rf "$(dirname "$datadir")"
  fi
}
trap cleanup EXIT

if docker run --name "$name" --label synapse.disposable-test=true -d \
    -e POSTGRES_PASSWORD="$PGPASSWORD" -p 127.0.0.1::5432 postgres:16-alpine >/dev/null 2>&1; then
  export PGPORT="$(docker port "$name" 5432/tcp | awk -F: '{print $NF}')"
else
  pgbin="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)"
  [ -x "$pgbin/initdb" ] || { echo "Neither Docker nor local PostgreSQL binaries are available" >&2; exit 1; }
  root="$(mktemp -d)"
  pwfile="$root/pw"; printf '%s' "$PGPASSWORD" > "$pwfile"
  "$pgbin/initdb" -D "$root/data" -U postgres --pwfile="$pwfile" -A scram-sha-256 >/dev/null
  rm -f "$pwfile"
  datadir="$root/data"
  export PGPORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
  "$pgbin/pg_ctl" -D "$datadir" -o "-p $PGPORT -k $datadir -c listen_addresses=127.0.0.1" -l "$datadir/log" -w start >/dev/null
fi
for attempt in {1..30}; do
  if pg_isready -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" >/dev/null 2>&1; then break; fi
  sleep 1
done

psql -X -q -v ON_ERROR_STOP=1 <<'SQL'
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
grant usage on schema public to anon, authenticated, service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to authenticated;
create table public.tenants (id uuid primary key, slug text);
create table public.profiles (id uuid primary key, tenant_id uuid, role text);
grant select on public.profiles to authenticated;
create function public.is_platform_admin() returns boolean language sql stable as $$ select false $$;
insert into public.tenants values ('aaaaaaaa-0000-4000-8000-000000000001','a'),('bbbbbbbb-0000-4000-8000-000000000002','b');
insert into public.profiles values
  ('a0000000-0000-4000-8000-0000000000a1','aaaaaaaa-0000-4000-8000-000000000001','hospital_admin'),
  ('a0000000-0000-4000-8000-0000000000a2','aaaaaaaa-0000-4000-8000-000000000001','nurse'),
  ('b0000000-0000-4000-8000-0000000000b1','bbbbbbbb-0000-4000-8000-000000000002','hospital_admin');
SQL

psql -X -q -v ON_ERROR_STOP=1 -f supabase/migrations/20261202120000_interop_partner_gateway.sql
psql -X -q -v ON_ERROR_STOP=1 -f supabase/migrations/20261202120000_interop_partner_gateway.sql

psql -X -q -v ON_ERROR_STOP=1 <<'SQL'
insert into public.interop_partner_clients (tenant_id, name, client_id, secret_hash, secret_hint, scopes)
values ('aaaaaaaa-0000-4000-8000-000000000001','UgandaEMR A','syn_aaaaaaaaaaaaaaaaaaaaaaaa', repeat('a',64),'abcd', '{system/Patient.read}'),
       ('bbbbbbbb-0000-4000-8000-000000000002','UgandaEMR B','syn_bbbbbbbbbbbbbbbbbbbbbbbb', repeat('b',64),'efgh', '{system/Patient.read}');
insert into public.interop_tenant_connections (tenant_id, system, display_name, mode, secret_ciphertext)
values ('aaaaaaaa-0000-4000-8000-000000000001','nira','NIRA','sandbox','v1:aaa:bbb:ccc'),
       ('bbbbbbbb-0000-4000-8000-000000000002','efris','EFRIS','live','v1:ddd:eee:fff');
insert into public.interop_exchange_log (tenant_id, direction, system, operation, outcome)
values ('aaaaaaaa-0000-4000-8000-000000000001','inbound','fhir','search Patient','ok'),
       ('bbbbbbbb-0000-4000-8000-000000000002','inbound','fhir','search Patient','ok');
insert into public.dhis2_hmis_mappings (tenant_id, category_key, age_band, sex, data_element)
values (null,'malaria_confirmed','*','*','DeMalaria01'), ('bbbbbbbb-0000-4000-8000-000000000002','pneumonia','*','*','DePneumon01');

do $$
declare n int; ok boolean;
begin
  -- facility admin of A
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-0000000000a1', true);
  select count(*) into n from public.interop_partner_clients; if n <> 1 then raise exception 'admin A sees % clients', n; end if;
  select count(*) into n from public.interop_exchange_log; if n <> 1 then raise exception 'admin A sees % log rows', n; end if;
  select count(*) into n from public.dhis2_hmis_mappings; if n <> 1 then raise exception 'admin A sees % mappings (global only)', n; end if;
  select count(*) into n from public.interop_tenant_connections where tenant_id = 'bbbbbbbb-0000-4000-8000-000000000002';
  if n <> 0 then raise exception 'admin A sees tenant B connections'; end if;
  ok := false;
  begin perform secret_ciphertext from public.interop_tenant_connections; exception when insufficient_privilege then ok := true; end;
  if not ok then raise exception 'secret_ciphertext selectable by authenticated'; end if;
  ok := false;
  begin perform secret_hash from public.interop_partner_clients; exception when insufficient_privilege then ok := true; end;
  if not ok then raise exception 'secret_hash selectable by authenticated'; end if;
  ok := false;
  begin insert into public.interop_exchange_log (tenant_id, direction, system, operation, outcome)
        values ('aaaaaaaa-0000-4000-8000-000000000001','inbound','x','y','ok');
  exception when insufficient_privilege then ok := true; end;
  if not ok then raise exception 'authenticated can write the exchange log'; end if;

  -- nurse of A: no access
  perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-0000000000a2', true);
  select count(*) into n from public.interop_partner_clients; if n <> 0 then raise exception 'nurse sees clients'; end if;
  select count(*) into n from public.interop_exchange_log; if n <> 0 then raise exception 'nurse sees log'; end if;

  -- no session at all
  perform set_config('request.jwt.claim.sub', '', true);
  select count(*) into n from public.interop_import_records; if n <> 0 then raise exception 'anonymous sees imports'; end if;
  reset role;
end $$;

do $$
declare ok boolean := false;
begin
  begin update public.interop_exchange_log set outcome = 'error'; exception when raise_exception then ok := true; end;
  if not ok then raise exception 'exchange log update was allowed'; end if;
  ok := false;
  begin delete from public.interop_exchange_log; exception when raise_exception then ok := true; end;
  if not ok then raise exception 'exchange log delete was allowed'; end if;
end $$;
SQL
echo "INTEROP_GATEWAY_SCENARIO_PASS"
