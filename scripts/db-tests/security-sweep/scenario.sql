-- Proves migration 20261207100000 on a throwaway PostgreSQL 16 (run.sh).
\set ON_ERROR_STOP 1
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create table public.nin_access_log (id serial primary key, note text);
create table public.passport_access_log (id serial primary key, note text);
create table public.apk_waitlist (id serial primary key, email text);
create table public.professional_leads (id serial primary key, email text);
alter table public.nin_access_log enable row level security;
alter table public.passport_access_log enable row level security;
alter table public.apk_waitlist enable row level security;
alter table public.professional_leads enable row level security;
grant all on public.nin_access_log, public.passport_access_log, public.apk_waitlist, public.professional_leads to anon, authenticated, service_role;
grant usage on all sequences in schema public to anon, authenticated, service_role;
create policy nin_access_log_insert_system on public.nin_access_log for insert with check (true);
create policy tenant_isolation on public.nin_access_log for all using (true);
create policy insert_on_access on public.passport_access_log for insert with check (true);
create policy anon_insert on public.apk_waitlist for insert with check (true);
create policy "anyone can submit a lead" on public.professional_leads for insert to anon, authenticated with check (true);
create policy read_all on public.nin_access_log for select using (true);
-- before: anon can forge
set role anon; insert into public.nin_access_log(note) values ('forged-before'); insert into public.apk_waitlist(email) values ('bot@x'); reset role;
\ir ../../../supabase/migrations/20261207100000_close_anonymous_table_writes.sql
-- after: anon and authenticated cannot write any of them
do $$
declare r text; t text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    foreach t in array array['nin_access_log', 'passport_access_log', 'apk_waitlist', 'professional_leads'] loop
      execute format('set local role %I', r);
      begin
        execute format('insert into public.%I default values', t);
        raise exception 'STILL_WRITABLE % %', r, t;
      exception when insufficient_privilege then null;
      end;
      begin
        execute format('delete from public.%I', t);
        raise exception 'STILL_DELETABLE % %', r, t;
      exception when insufficient_privilege then null;
      end;
      reset role;
    end loop;
  end loop;
end $$;
-- reads still follow their policies; the server still writes
set role anon; select count(*) as anon_can_still_read from public.nin_access_log; reset role;
set role service_role; insert into public.nin_access_log(note) values ('server-write'); reset role;
-- idempotent
\ir ../../../supabase/migrations/20261207100000_close_anonymous_table_writes.sql
select 'ANON_WRITE_LOCKDOWN_PASS';
