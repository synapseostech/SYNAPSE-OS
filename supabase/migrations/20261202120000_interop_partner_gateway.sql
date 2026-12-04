-- 20261202120000_interop_partner_gateway
--
-- PREPARED ONLY — NOT APPLIED TO ANY DATABASE BY THIS CHANGE.
--
-- Interoperability with the systems Ugandan facilities already use
-- (docs/interop/README.md):
--
--   interop_partner_clients     API clients a facility issues to a partner
--                               system (UgandaEMR, OpenMRS, an insurer). The
--                               secret is stored as a SHA-256 hash only; the
--                               plaintext is shown once at creation. Scopes are
--                               SMART-on-FHIR `system/` scopes.
--   interop_tenant_connections  One row per facility per external system
--                               (DHIS2, NIRA, CPHL, an insurer, EFRIS): mode
--                               (disabled / sandbox / live), non-secret config,
--                               and secrets encrypted by the application with
--                               AES-256-GCM under INTEROP_SECRETS_KEY (never in
--                               plaintext, never in code).
--   interop_exchange_log        Append-only audit of every exchange: who (partner
--                               client or staff member), what (system, operation,
--                               resource type, record ids), when, outcome. No
--                               names, identifiers, values or query strings.
--   interop_import_records      Provenance and idempotency for FHIR imports:
--                               the partner's id → the Synapse record, or a
--                               duplicate-review item when a person must decide.
--   dhis2_hmis_mappings         HMIS 105 line × age band × sex → DHIS2 data
--                               element and category option combo, per facility
--                               (or global defaults with tenant_id null).
--
-- Access: the server uses the service role. For `authenticated` callers RLS
-- allows reads to admins of the row's own facility (profiles.role admin or
-- hospital_admin, matched through (select auth.uid())) and platform admins;
-- no client-side writes. Every foreign key is indexed.

begin;

-- ---------------------------------------------------------------------------
-- 1. Partner API clients
-- ---------------------------------------------------------------------------

create table if not exists public.interop_partner_clients (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 120),
  partner_kind text not null default 'other'
    check (partner_kind in ('ugandaemr', 'openmrs', 'insurer', 'dhis2', 'lab', 'other')),
  client_id text not null unique check (client_id ~ '^syn_[a-z0-9]{24}$'),
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
  secret_hint text not null check (char_length(secret_hint) <= 8),
  scopes text[] not null default '{}',
  share_national_id boolean not null default false,
  rate_limit_per_minute integer not null default 300 check (rate_limit_per_minute between 10 and 6000),
  is_active boolean not null default true,
  expires_at timestamptz,
  last_used_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references public.profiles(id) on delete set null
);

create index if not exists interop_partner_clients_tenant_idx on public.interop_partner_clients (tenant_id, created_at desc);
create index if not exists interop_partner_clients_created_by_idx on public.interop_partner_clients (created_by) where created_by is not null;
create index if not exists interop_partner_clients_revoked_by_idx on public.interop_partner_clients (revoked_by) where revoked_by is not null;

-- ---------------------------------------------------------------------------
-- 2. Per-facility connections to external systems
-- ---------------------------------------------------------------------------

create table if not exists public.interop_tenant_connections (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  system text not null check (system in ('dhis2', 'nira', 'cphl', 'insurer', 'efris')),
  -- 'default' for single-instance systems; the insurer code for insurers.
  instance_key text not null default 'default' check (instance_key ~ '^[a-z0-9_-]{1,40}$'),
  display_name text not null check (char_length(display_name) between 2 and 120),
  mode text not null default 'disabled' check (mode in ('disabled', 'sandbox', 'live')),
  config jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  -- AES-256-GCM, "v1:<iv>:<tag>:<ciphertext>" base64url, written by the app only.
  secret_ciphertext text check (secret_ciphertext is null or secret_ciphertext ~ '^v[0-9]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]*$'),
  secret_fields text[] not null default '{}',
  last_test_at timestamptz,
  last_test_status text check (last_test_status in ('ok', 'failed')),
  last_test_detail text check (last_test_detail is null or char_length(last_test_detail) <= 300),
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, system, instance_key)
);

create index if not exists interop_tenant_connections_created_by_idx on public.interop_tenant_connections (created_by) where created_by is not null;
create index if not exists interop_tenant_connections_updated_by_idx on public.interop_tenant_connections (updated_by) where updated_by is not null;

-- ---------------------------------------------------------------------------
-- 3. Exchange audit log (append-only)
-- ---------------------------------------------------------------------------

create table if not exists public.interop_exchange_log (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references public.tenants(id) on delete set null,
  partner_client_id uuid references public.interop_partner_clients(id) on delete set null,
  connection_id uuid references public.interop_tenant_connections(id) on delete set null,
  actor_profile_id uuid references public.profiles(id) on delete set null,
  direction text not null check (direction in ('inbound', 'outbound')),
  system text not null check (char_length(system) <= 40),
  operation text not null check (char_length(operation) <= 80),
  resource_type text check (resource_type is null or char_length(resource_type) <= 60),
  -- Synapse surrogate ids of the records sent or received (never names, NINs or values).
  record_ids uuid[] not null default '{}' check (cardinality(record_ids) <= 100),
  record_count integer not null default 0 check (record_count >= 0),
  outcome text not null check (outcome in ('ok', 'denied', 'invalid', 'rate_limited', 'error', 'review')),
  http_status integer check (http_status is null or http_status between 100 and 599),
  error_code text check (error_code is null or char_length(error_code) <= 60),
  request_id text check (request_id is null or char_length(request_id) <= 80),
  -- SHA-256 of the client IP with a server-side salt: lets abuse be grouped without storing IPs.
  ip_hash text check (ip_hash is null or ip_hash ~ '^[0-9a-f]{64}$'),
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  created_at timestamptz not null default now()
);

create index if not exists interop_exchange_log_tenant_idx on public.interop_exchange_log (tenant_id, created_at desc);
create index if not exists interop_exchange_log_partner_idx on public.interop_exchange_log (partner_client_id, created_at desc) where partner_client_id is not null;
create index if not exists interop_exchange_log_connection_idx on public.interop_exchange_log (connection_id) where connection_id is not null;
create index if not exists interop_exchange_log_actor_idx on public.interop_exchange_log (actor_profile_id) where actor_profile_id is not null;

create or replace function public.interop_exchange_log_append_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'interop_exchange_log is append-only' using errcode = 'P0001';
end;
$$;

revoke execute on function public.interop_exchange_log_append_only() from public, anon, authenticated;

drop trigger if exists interop_exchange_log_no_update on public.interop_exchange_log;
create trigger interop_exchange_log_no_update
  before update or delete on public.interop_exchange_log
  for each row execute function public.interop_exchange_log_append_only();

-- ---------------------------------------------------------------------------
-- 4. FHIR import provenance and duplicate review
-- ---------------------------------------------------------------------------

create table if not exists public.interop_import_records (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  partner_client_id uuid references public.interop_partner_clients(id) on delete set null,
  source_system text not null check (char_length(source_system) between 1 and 120),
  resource_type text not null check (resource_type in ('Patient', 'Encounter')),
  source_id text not null check (char_length(source_id) between 1 and 128),
  local_id uuid,
  action text not null check (action in ('created', 'linked', 'review', 'rejected')),
  candidate_ids uuid[] not null default '{}',
  reason text check (reason is null or char_length(reason) <= 300),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, source_system, resource_type, source_id)
);

create index if not exists interop_import_records_review_idx on public.interop_import_records (tenant_id, created_at desc) where action = 'review' and resolved_at is null;
create index if not exists interop_import_records_partner_idx on public.interop_import_records (partner_client_id) where partner_client_id is not null;
create index if not exists interop_import_records_resolved_by_idx on public.interop_import_records (resolved_by) where resolved_by is not null;
create index if not exists interop_import_records_local_idx on public.interop_import_records (tenant_id, local_id) where local_id is not null;

-- ---------------------------------------------------------------------------
-- 5. HMIS 105 → DHIS2 mappings
-- ---------------------------------------------------------------------------

create table if not exists public.dhis2_hmis_mappings (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references public.tenants(id) on delete cascade,
  form text not null default 'HMIS105' check (form in ('HMIS105')),
  category_key text not null check (category_key ~ '^[a-z0-9_]{2,40}$'),
  age_band text not null check (age_band in ('0_28d', '29d_4y', '5_59y', '60y', '*')),
  sex text not null check (sex in ('M', 'F', '*')),
  data_element text not null check (data_element ~ '^[A-Za-z][A-Za-z0-9]{10}$'),
  category_option_combo text check (category_option_combo is null or category_option_combo ~ '^[A-Za-z][A-Za-z0-9]{10}$'),
  attribute_option_combo text check (attribute_option_combo is null or attribute_option_combo ~ '^[A-Za-z][A-Za-z0-9]{10}$'),
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists dhis2_hmis_mappings_cell_uidx
  on public.dhis2_hmis_mappings (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), form, category_key, age_band, sex);
create index if not exists dhis2_hmis_mappings_tenant_idx on public.dhis2_hmis_mappings (tenant_id) where tenant_id is not null;
create index if not exists dhis2_hmis_mappings_updated_by_idx on public.dhis2_hmis_mappings (updated_by) where updated_by is not null;

-- ---------------------------------------------------------------------------
-- 6. RLS: facility admins read their own facility; the server writes
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array[
    'interop_partner_clients', 'interop_tenant_connections', 'interop_exchange_log',
    'interop_import_records', 'dhis2_hmis_mappings'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public, anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- Secrets never reach a client role, even encrypted.
revoke select on public.interop_tenant_connections from authenticated;
grant select (id, tenant_id, system, instance_key, display_name, mode, config, secret_fields,
              last_test_at, last_test_status, last_test_detail, created_at, updated_at)
  on public.interop_tenant_connections to authenticated;
revoke select on public.interop_partner_clients from authenticated;
grant select (id, tenant_id, name, partner_kind, client_id, secret_hint, scopes, share_national_id,
              rate_limit_per_minute, is_active, expires_at, last_used_at, created_at, revoked_at)
  on public.interop_partner_clients to authenticated;

drop policy if exists interop_partner_clients_admin_read on public.interop_partner_clients;
create policy interop_partner_clients_admin_read on public.interop_partner_clients
  for select to authenticated
  using (
    exists (select 1 from public.profiles p
            where p.id = (select auth.uid())
              and p.tenant_id = interop_partner_clients.tenant_id
              and p.role in ('admin', 'hospital_admin'))
    or (select public.is_platform_admin())
  );

drop policy if exists interop_tenant_connections_admin_read on public.interop_tenant_connections;
create policy interop_tenant_connections_admin_read on public.interop_tenant_connections
  for select to authenticated
  using (
    exists (select 1 from public.profiles p
            where p.id = (select auth.uid())
              and p.tenant_id = interop_tenant_connections.tenant_id
              and p.role in ('admin', 'hospital_admin'))
    or (select public.is_platform_admin())
  );

drop policy if exists interop_exchange_log_admin_read on public.interop_exchange_log;
create policy interop_exchange_log_admin_read on public.interop_exchange_log
  for select to authenticated
  using (
    exists (select 1 from public.profiles p
            where p.id = (select auth.uid())
              and p.tenant_id = interop_exchange_log.tenant_id
              and p.role in ('admin', 'hospital_admin'))
    or (select public.is_platform_admin())
  );

drop policy if exists interop_import_records_admin_read on public.interop_import_records;
create policy interop_import_records_admin_read on public.interop_import_records
  for select to authenticated
  using (
    exists (select 1 from public.profiles p
            where p.id = (select auth.uid())
              and p.tenant_id = interop_import_records.tenant_id
              and p.role in ('admin', 'hospital_admin'))
    or (select public.is_platform_admin())
  );

drop policy if exists dhis2_hmis_mappings_admin_read on public.dhis2_hmis_mappings;
create policy dhis2_hmis_mappings_admin_read on public.dhis2_hmis_mappings
  for select to authenticated
  using (
    tenant_id is null
    or exists (select 1 from public.profiles p
               where p.id = (select auth.uid())
                 and p.tenant_id = dhis2_hmis_mappings.tenant_id
                 and p.role in ('admin', 'hospital_admin'))
    or (select public.is_platform_admin())
  );

comment on table public.interop_partner_clients is 'Partner API clients per facility. secret_hash = sha256(secret); the secret is shown once.';
comment on table public.interop_tenant_connections is 'Facility connections to DHIS2, NIRA, CPHL, insurers and EFRIS. secret_ciphertext is AES-256-GCM under INTEROP_SECRETS_KEY.';
comment on table public.interop_exchange_log is 'Append-only audit of interop exchanges. No PHI: ids, counts and outcomes only.';
comment on table public.interop_import_records is 'FHIR import provenance, idempotency and duplicate review.';
comment on table public.dhis2_hmis_mappings is 'HMIS 105 cell → DHIS2 data element / category option combo. tenant_id null = global default.';

commit;
