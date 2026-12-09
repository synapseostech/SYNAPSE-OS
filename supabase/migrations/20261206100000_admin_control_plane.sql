-- 20261206100000_admin_control_plane
--
-- admin.synapseos.tech: platform switches and live database facts.
--
--   platform_settings     One row per platform-wide switch, written only by the
--                         server (service role) from /platform/system/settings.
--                         read_only_mode    {enabled, message}: facility apps
--                                           refuse writes while it is on.
--                         public_applications {open, message}: the public
--                                           pilot / professional / hospital
--                                           interest forms accept submissions.
--   platform_db_facts()   One JSON answer for /platform/database: newest
--                         applied migration, table and RLS facts, size. Only
--                         the service role may call it.
--
-- AI kill switches use the existing feature_flags table (keys `ai.<feature>`),
-- so no table is needed for them.

begin;

create table if not exists public.platform_settings (
  key text primary key check (key ~ '^[a-z][a-z0-9_]{1,62}$'),
  value jsonb not null default '{}'::jsonb,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

create index if not exists platform_settings_updated_by_idx
  on public.platform_settings (updated_by) where updated_by is not null;

comment on table public.platform_settings is
  'Platform-wide switches set from admin.synapseos.tech. Service role only.';

alter table public.platform_settings enable row level security;
alter table public.platform_settings force row level security;
revoke all on public.platform_settings from public, anon, authenticated;
grant all on public.platform_settings to service_role;

drop policy if exists platform_settings_service_all on public.platform_settings;
create policy platform_settings_service_all on public.platform_settings
  for all to service_role using (true) with check (true);

insert into public.platform_settings (key, value) values
  ('read_only_mode', '{"enabled": false, "message": ""}'::jsonb),
  ('public_applications', '{"open": true, "message": ""}'::jsonb)
on conflict (key) do nothing;

create or replace function public.platform_db_facts()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  latest jsonb := null;
  applied integer := null;
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    execute $q$
      select jsonb_build_object('version', version, 'name', name)
      from supabase_migrations.schema_migrations
      order by version desc
      limit 1
    $q$ into latest;
    execute 'select count(*)::int from supabase_migrations.schema_migrations' into applied;
  end if;

  return jsonb_build_object(
    'checked_at', now(),
    'latest_migration', latest,
    'applied_migrations', applied,
    'database_bytes', pg_catalog.pg_database_size(pg_catalog.current_database()),
    'public_tables', (
      select count(*) from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p')
    ),
    'tables_without_rls', coalesce((
      select jsonb_agg(c.relname order by c.relname) from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
    ), '[]'::jsonb),
    'rls_tables_without_policies', coalesce((
      select jsonb_agg(c.relname order by c.relname) from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relrowsecurity
        and not exists (select 1 from pg_catalog.pg_policy p where p.polrelid = c.oid)
    ), '[]'::jsonb),
    'policies', (
      select count(*) from pg_catalog.pg_policy p
      join pg_catalog.pg_class c on c.oid = p.polrelid
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
    ),
    'largest_tables', coalesce((
      select jsonb_agg(t order by (t->>'bytes')::bigint desc) from (
        select jsonb_build_object(
          'name', c.relname,
          'bytes', pg_catalog.pg_total_relation_size(c.oid),
          'rows_estimate', greatest(c.reltuples, 0)::bigint
        ) as t
        from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r', 'p')
        order by pg_catalog.pg_total_relation_size(c.oid) desc
        limit 12
      ) s
    ), '[]'::jsonb),
    'extensions_in_public', coalesce((
      select jsonb_agg(e.extname order by e.extname) from pg_catalog.pg_extension e
      join pg_catalog.pg_namespace n on n.oid = e.extnamespace
      where n.nspname = 'public'
    ), '[]'::jsonb)
  );
end;
$$;

comment on function public.platform_db_facts() is
  'Read-only database facts for the platform admin database page. Service role only.';

revoke all on function public.platform_db_facts() from public, anon, authenticated;
grant execute on function public.platform_db_facts() to service_role;

commit;
