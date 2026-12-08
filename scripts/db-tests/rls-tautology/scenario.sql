-- Proves migration 20261208100000 on a throwaway PostgreSQL 16 (run.sh).
\set ON_ERROR_STOP 1
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon') $$;
grant usage on schema auth to anon, authenticated, service_role;
create table public.profiles (id uuid primary key, tenant_id uuid, hospital_id uuid, role text);
create table public.imaging_studies (id serial primary key, tenant_id uuid, hospital_id uuid, note text);
create table public.insurance_claims (id serial primary key, tenant_id uuid, hospital_id uuid not null, note text);
alter table public.imaging_studies enable row level security;
alter table public.insurance_claims enable row level security;
grant select on public.profiles to authenticated;
grant all on public.imaging_studies, public.insurance_claims to authenticated, service_role;
grant usage on all sequences in schema public to authenticated, service_role;
-- the policies exactly as originally written: bare hospital_id inside the subquery
create policy imaging_studies_staff_read on public.imaging_studies for select using (
  (auth.role() = 'service_role') or exists (select 1 from public.profiles p where p.id = auth.uid() and (p.hospital_id = hospital_id or p.role = 'admin')));
create policy claims_billing_staff_all on public.insurance_claims for all
  using ((auth.role() = 'service_role') or exists (select 1 from public.profiles p where p.id = auth.uid() and p.hospital_id = hospital_id and p.role in ('admin', 'billing_officer')))
  with check ((auth.role() = 'service_role') or exists (select 1 from public.profiles p where p.id = auth.uid() and p.hospital_id = hospital_id and p.role in ('admin', 'billing_officer')));
-- a duplicate index next to a unique constraint, and one outside the list that only looks like it (different order)
create table public.pharmacy_transactions (id serial primary key, tenant_id uuid, transaction_no text, unique (tenant_id, transaction_no));
create index idx_pharm_txn_no on public.pharmacy_transactions (tenant_id, transaction_no);
create table public.app_releases (id serial primary key, platform text, version_code int, unique (platform, version_code));
create index app_releases_latest_idx on public.app_releases (platform, version_code desc);

insert into public.profiles values
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000000', 'aaaaaaaa-0000-0000-0000-000000000000', 'doctor'),
  ('00000000-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000000', 'cccccccc-0000-0000-0000-000000000000', 'billing_officer');
insert into public.imaging_studies (tenant_id, note) values ('aaaaaaaa-0000-0000-0000-000000000000', 'A study'), ('bbbbbbbb-0000-0000-0000-000000000000', 'B study');
insert into public.insurance_claims (tenant_id, hospital_id, note) values ('aaaaaaaa-0000-0000-0000-000000000000', gen_random_uuid(), 'A claim'), ('bbbbbbbb-0000-0000-0000-000000000000', gen_random_uuid(), 'B claim');

create function pg_temp.as_user(sub text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', sub, false), set_config('request.jwt.claim.role', 'authenticated', false) $$;

-- before: facility B's billing officer sees facility A's claim, facility A's doctor sees B's study
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b'); set role authenticated;
do $$ begin if (select count(*) from public.insurance_claims) <> 2 then raise exception 'scenario did not reproduce the leak'; end if; end $$;
reset role;

\ir ../../../supabase/migrations/20261208100000_fix_rls_tenant_tautology_and_duplicate_indexes.sql

select pg_temp.as_user('00000000-0000-0000-0000-00000000000b'); set role authenticated;
do $$ begin
  if (select string_agg(note, ',') from public.insurance_claims) is distinct from 'B claim' then raise exception 'B still sees other claims'; end if;
  if (select string_agg(note, ',') from public.imaging_studies) is distinct from 'B study' then raise exception 'B sees: %', (select string_agg(note, ',') from public.imaging_studies); end if;
end $$;
-- cannot move a claim into another facility
do $$ begin
  begin
    insert into public.insurance_claims (tenant_id, hospital_id, note) values ('aaaaaaaa-0000-0000-0000-000000000000', gen_random_uuid(), 'forged');
    raise exception 'CROSS_TENANT_INSERT_ALLOWED';
  exception when insufficient_privilege then null; end;
end $$;
insert into public.insurance_claims (tenant_id, hospital_id, note) values ('bbbbbbbb-0000-0000-0000-000000000000', gen_random_uuid(), 'own claim');
reset role;

select pg_temp.as_user('00000000-0000-0000-0000-00000000000a'); set role authenticated;
do $$ begin
  if (select string_agg(note, ',') from public.imaging_studies) is distinct from 'A study' then raise exception 'A sees: %', (select string_agg(note, ',') from public.imaging_studies); end if;
  if exists (select 1 from public.insurance_claims) then raise exception 'A doctor sees claims'; end if;
end $$;
reset role;

do $$ begin
  if to_regclass('public.idx_pharm_txn_no') is not null then raise exception 'duplicate index kept'; end if;
  if to_regclass('public.app_releases_latest_idx') is null then raise exception 'non-duplicate (desc) index dropped'; end if;
end $$;

\ir ../../../supabase/migrations/20261208100000_fix_rls_tenant_tautology_and_duplicate_indexes.sql
select 'RLS_TAUTOLOGY_FIX_PASS';
