-- Import file retention.
--
-- Tally imports keep their working files (uploaded exports, normalised plan
-- chunks) in the private `pharmacy-imports` bucket and nothing removed them,
-- so two test imports alone took the project past the 1 GB free storage tier.
--
-- * pharmacy_import_sessions.files_purged_at records that an import's files
--   were removed, so its rollback / replay screens can say so instead of
--   failing on a missing plan.
-- * platform_import_storage() measures the bucket per import for the admin
--   console and the nightly retention job.
-- * platform_import_objects() lists one import's object names for removal
--   through the Storage API (deleting rows in storage.objects is refused, and
--   would leave the stored bytes behind).
-- Both functions are service-role only.

begin;

alter table public.pharmacy_import_sessions
  add column if not exists files_purged_at timestamptz;

create or replace function public.platform_import_storage()
returns table (
  tenant_id        uuid,
  session_id       uuid,
  tenant_name      text,
  status           text,
  created_at       timestamptz,
  completed_at     timestamptz,
  files_purged_at  timestamptz,
  first_file_at    timestamptz,
  files            bigint,
  bytes            bigint,
  source_files     bigint,
  source_bytes     bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  with f as (
    select
      pg_catalog.split_part(o.name, '/', 2) as tenant_text,
      pg_catalog.split_part(o.name, '/', 4) as session_text,
      o.name,
      o.created_at,
      coalesce((o.metadata->>'size')::bigint, 0) as size
    from storage.objects o
    where o.bucket_id = 'pharmacy-imports'
      and o.name like 'tenants/%/imports/%/%'
  ),
  g as (
    select
      f.tenant_text::uuid as tenant_id,
      f.session_text::uuid as session_id,
      min(f.created_at) as first_file_at,
      count(*) as files,
      sum(f.size) as bytes,
      count(*) filter (where f.name !~ '\.json$') as source_files,
      coalesce(sum(f.size) filter (where f.name !~ '\.json$'), 0) as source_bytes
    from f
    where f.tenant_text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and f.session_text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    group by 1, 2
  )
  select g.tenant_id, g.session_id, t.name, s.status, s.created_at, s.completed_at, s.files_purged_at,
         g.first_file_at, g.files, g.bytes, g.source_files, g.source_bytes
  from g
  left join public.pharmacy_import_sessions s on s.id = g.session_id and s.tenant_id = g.tenant_id
  left join public.tenants t on t.id = g.tenant_id
  order by g.bytes desc;
$$;

create or replace function public.platform_import_objects(
  p_tenant_id uuid,
  p_session_id uuid,
  p_sources_only boolean default false
)
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select o.name
  from storage.objects o
  where o.bucket_id = 'pharmacy-imports'
    and o.name like 'tenants/' || p_tenant_id::text || '/imports/' || p_session_id::text || '/%'
    and (not coalesce(p_sources_only, false) or o.name !~ '\.json$')
  order by o.name
  limit 20000;
$$;

revoke all on function public.platform_import_storage() from public, anon, authenticated;
revoke all on function public.platform_import_objects(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.platform_import_storage() to service_role;
grant execute on function public.platform_import_objects(uuid, uuid, boolean) to service_role;

commit;
