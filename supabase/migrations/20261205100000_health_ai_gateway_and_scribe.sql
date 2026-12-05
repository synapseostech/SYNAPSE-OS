-- 20261205100000_health_ai_gateway_and_scribe
--
-- Health AI, part 1: one log for every model call, and the ambient scribe.
--
--   ai_call_logs     One metadata row per AI call made through the gateway
--                    (apps/web/src/lib/ai/gateway): feature, provider, model,
--                    outcome, latency, prompt/output sizes and how many
--                    identifiers were stripped before sending. Never the
--                    prompt or the answer. Read by the platform admin AI page.
--   scribe_sessions  Each ambient-scribe run on an OPD encounter: the
--                    transcript, the AI-drafted write-up, who recorded it, and
--                    that the patient agreed to recording. The draft only
--                    reaches the encounter when the clinician applies it, and
--                    the note is still signed through the normal flow. Audio
--                    is never stored.
--   lab_ai_interpretations  Rule findings plus the AI explanation for a set
--                    of lab results, and the scientist's accept/reject
--                    decision. Advisory: it never verifies or releases a
--                    result and never clears a critical value.
--   cxr_tb_screenings  Chest X-ray TB screening by a CAD service: the TB
--                    score, the facility threshold, and the clinician's
--                    decision on who goes on for a confirmatory test. Above
--                    threshold means presumptive TB, never a diagnosis. The
--                    image is not stored here.
--
-- Access: the server writes with the service role. For `authenticated`, RLS
-- allows reads to platform admins (every table) and to staff of the row's own
-- facility (facility admins only for ai_call_logs). No client
-- writes. Every foreign key is indexed.

begin;

create table if not exists public.ai_call_logs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  feature text not null,
  provider text,
  model text,
  success boolean not null,
  failure text,
  latency_ms integer not null default 0 check (latency_ms >= 0),
  attempts jsonb not null default '[]'::jsonb,
  tenant_id uuid references public.tenants(id) on delete set null,
  user_id uuid,
  request_id text,
  prompt_chars integer not null default 0,
  output_chars integer not null default 0,
  identifiers_removed integer not null default 0
);

create index if not exists ai_call_logs_created_idx on public.ai_call_logs (created_at desc);
create index if not exists ai_call_logs_feature_idx on public.ai_call_logs (feature, created_at desc);
create index if not exists ai_call_logs_tenant_idx on public.ai_call_logs (tenant_id, created_at desc) where tenant_id is not null;

comment on table public.ai_call_logs is
  'One metadata row per AI gateway call. No prompt or response text is stored.';

create table if not exists public.scribe_sessions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  encounter_id uuid not null references public.encounters(id) on delete cascade,
  patient_id uuid references public.patients(id) on delete set null,
  clinician_id uuid references public.profiles(id) on delete set null,
  consent_confirmed boolean not null check (consent_confirmed),
  source text not null default 'audio' check (source in ('audio', 'text')),
  language text,
  audio_seconds numeric,
  transcript text not null,
  draft jsonb not null default '{}'::jsonb,
  provider text,
  model text,
  transcribe_model text,
  status text not null default 'drafted' check (status in ('drafted', 'applied', 'discarded')),
  applied_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists scribe_sessions_encounter_idx on public.scribe_sessions (encounter_id, created_at desc);
create index if not exists scribe_sessions_tenant_idx on public.scribe_sessions (tenant_id, created_at desc);
create index if not exists scribe_sessions_patient_idx on public.scribe_sessions (patient_id) where patient_id is not null;
create index if not exists scribe_sessions_clinician_idx on public.scribe_sessions (clinician_id) where clinician_id is not null;

create table if not exists public.lab_ai_interpretations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  lab_order_id uuid references public.lab_orders(id) on delete cascade,
  lab_result_id uuid references public.lab_results(id) on delete set null,
  patient_id uuid references public.patients(id) on delete set null,
  result_ids uuid[] not null default '{}',
  rule_findings jsonb not null default '[]'::jsonb,
  ai jsonb,
  ai_failure text,
  provider text,
  model text,
  prompt_version text not null,
  requested_by uuid references public.profiles(id) on delete set null,
  review_status text not null default 'pending' check (review_status in ('pending', 'accepted', 'rejected')),
  review_note text,
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists lab_ai_interpretations_order_idx on public.lab_ai_interpretations (lab_order_id, created_at desc) where lab_order_id is not null;
create index if not exists lab_ai_interpretations_result_idx on public.lab_ai_interpretations (lab_result_id) where lab_result_id is not null;
create index if not exists lab_ai_interpretations_tenant_idx on public.lab_ai_interpretations (tenant_id, created_at desc);
create index if not exists lab_ai_interpretations_patient_idx on public.lab_ai_interpretations (patient_id) where patient_id is not null;
create index if not exists lab_ai_interpretations_requested_by_idx on public.lab_ai_interpretations (requested_by) where requested_by is not null;
create index if not exists lab_ai_interpretations_reviewed_by_idx on public.lab_ai_interpretations (reviewed_by) where reviewed_by is not null;

create table if not exists public.cxr_tb_screenings (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  encounter_id uuid references public.encounters(id) on delete set null,
  imaging_study_id uuid references public.imaging_studies(id) on delete set null,
  requested_by uuid references public.profiles(id) on delete set null,
  vendor text not null,
  model_version text,
  status text not null check (status in ('scored', 'failed')),
  failure text,
  tb_score numeric check (tb_score is null or (tb_score >= 0 and tb_score <= 1)),
  abnormality_score numeric check (abnormality_score is null or (abnormality_score >= 0 and abnormality_score <= 1)),
  threshold numeric check (threshold is null or (threshold > 0 and threshold <= 1)),
  above_threshold boolean,
  findings jsonb not null default '[]'::jsonb,
  heatmap_url text,
  symptoms text[] not null default '{}',
  review_status text not null default 'pending' check (review_status in ('pending', 'presumptive_tb', 'not_presumptive')),
  review_note text,
  next_step text,
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists cxr_tb_screenings_worklist_idx on public.cxr_tb_screenings (tenant_id, review_status, above_threshold, created_at desc);
create index if not exists cxr_tb_screenings_patient_idx on public.cxr_tb_screenings (patient_id, created_at desc);
create index if not exists cxr_tb_screenings_encounter_idx on public.cxr_tb_screenings (encounter_id) where encounter_id is not null;
create index if not exists cxr_tb_screenings_study_idx on public.cxr_tb_screenings (imaging_study_id) where imaging_study_id is not null;
create index if not exists cxr_tb_screenings_requested_by_idx on public.cxr_tb_screenings (requested_by) where requested_by is not null;
create index if not exists cxr_tb_screenings_reviewed_by_idx on public.cxr_tb_screenings (reviewed_by) where reviewed_by is not null;

do $$
declare
  t text;
begin
  foreach t in array array['ai_call_logs', 'scribe_sessions', 'lab_ai_interpretations', 'cxr_tb_screenings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public, anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

drop policy if exists ai_call_logs_admin_read on public.ai_call_logs;
create policy ai_call_logs_admin_read on public.ai_call_logs
  for select to authenticated
  using (
    (select public.is_platform_admin())
    or exists (select 1 from public.profiles p
               where p.id = (select auth.uid())
                 and p.tenant_id = ai_call_logs.tenant_id
                 and p.role in ('admin', 'hospital_admin'))
  );

drop policy if exists scribe_sessions_tenant_read on public.scribe_sessions;
create policy scribe_sessions_tenant_read on public.scribe_sessions
  for select to authenticated
  using (
    (select public.is_platform_admin())
    or exists (select 1 from public.profiles p
               where p.id = (select auth.uid())
                 and p.tenant_id = scribe_sessions.tenant_id)
  );

drop policy if exists lab_ai_interpretations_tenant_read on public.lab_ai_interpretations;
create policy lab_ai_interpretations_tenant_read on public.lab_ai_interpretations
  for select to authenticated
  using (
    (select public.is_platform_admin())
    or exists (select 1 from public.profiles p
               where p.id = (select auth.uid())
                 and p.tenant_id = lab_ai_interpretations.tenant_id)
  );

drop policy if exists cxr_tb_screenings_tenant_read on public.cxr_tb_screenings;
create policy cxr_tb_screenings_tenant_read on public.cxr_tb_screenings
  for select to authenticated
  using (
    (select public.is_platform_admin())
    or exists (select 1 from public.profiles p
               where p.id = (select auth.uid())
                 and p.tenant_id = cxr_tb_screenings.tenant_id)
  );

commit;
