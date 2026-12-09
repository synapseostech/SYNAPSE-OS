-- 20261209100000_hiv_mental_community_programmes
--
-- Three clinic programmes, each a hospital module a facility can switch on:
--
--   hiv_art           HIV care and ART: enrolment (ART number, entry point,
--                     WHO stage, baseline CD4), ART visits (regimen, TB
--                     screen, adherence, days dispensed, next appointment)
--                     and viral loads (banded <50 / 50-999 / >=1000).
--   mental_health     PHQ-9 and GAD-7 screening. The database computes the
--                     total, the band and the self-harm flag from the answers;
--                     any answer above 0 on PHQ-9 item 9 opens a risk alert
--                     that stays open until a clinician records what was done.
--   community_health  Community health workers (existing table), their visits
--                     (existing table, widened) and tracing tasks: finding
--                     clients who missed care. A tracing outcome of "died" or
--                     "transferred out" updates the HIV enrolment in the same
--                     transaction; a CHW visit on a task counts as an attempt.
--
-- Privacy: HIV status and mental-health answers are special personal
-- information (POPIA s26; Uganda DPPA). None of the new tables is readable by
-- `authenticated` or `anon`; staff reach them only through the API, which
-- checks session, role capability, hospital module and tenant on every call.
--
-- Capabilities: hiv.care.read/write, mental_health.assessment.read/write,
-- mental_health.risk.review, community.chw.manage, community.tracing.read/write.
--
-- Free-tier notes: every foreign key is indexed; lists read through
-- (tenant_id, ...) indexes and are capped by the API.

begin;

-- ---------------------------------------------------------------------------
-- 1. HIV enrolments
-- ---------------------------------------------------------------------------

create table if not exists public.hiv_enrolments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  art_number text check (art_number is null or char_length(art_number) between 1 and 40),
  enrolled_on date not null,
  hiv_confirmed_on date,
  entry_point text not null check (entry_point in ('hiv_testing', 'pmtct', 'tb', 'opd', 'inpatient', 'transfer_in', 'community', 'other')),
  transfer_in_from text check (transfer_in_from is null or char_length(transfer_in_from) <= 200),
  who_stage smallint check (who_stage between 1 and 4),
  baseline_cd4 integer check (baseline_cd4 between 0 and 5000),
  art_started_on date,
  regimen text check (regimen is null or char_length(regimen) <= 40),
  status text not null default 'pre_art' check (status in ('pre_art', 'on_art', 'stopped', 'transferred_out', 'ltfu', 'died')),
  status_date date,
  status_reason text check (status_reason is null or char_length(status_reason) <= 500),
  transfer_out_to text check (transfer_out_to is null or char_length(transfer_out_to) <= 200),
  last_visit_on date,
  next_appointment date,
  notes text check (notes is null or char_length(notes) <= 2000),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint hiv_enrolments_art_needs_regimen check (art_started_on is null or regimen is not null),
  constraint hiv_enrolments_on_art_needs_start check (status <> 'on_art' or art_started_on is not null),
  constraint hiv_enrolments_outcome_dated check (status in ('pre_art', 'on_art') or status_date is not null)
);

create unique index if not exists hiv_enrolments_patient_uidx on public.hiv_enrolments (tenant_id, patient_id);
create unique index if not exists hiv_enrolments_art_number_uidx on public.hiv_enrolments (tenant_id, art_number) where art_number is not null;
create index if not exists hiv_enrolments_status_idx on public.hiv_enrolments (tenant_id, status, next_appointment);
create index if not exists hiv_enrolments_patient_id_idx on public.hiv_enrolments (patient_id);
create index if not exists hiv_enrolments_created_by_idx on public.hiv_enrolments (created_by) where created_by is not null;

-- ---------------------------------------------------------------------------
-- 2. ART visits
-- ---------------------------------------------------------------------------

create table if not exists public.hiv_art_visits (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  enrolment_id uuid not null references public.hiv_enrolments(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  visit_date date not null,
  weight_kg numeric(5, 1) check (weight_kg between 0.5 and 300),
  who_stage smallint check (who_stage between 1 and 4),
  tb_screen text not null check (tb_screen in ('no_symptoms', 'symptomatic', 'on_tb_treatment', 'on_tpt')),
  adherence_percent smallint check (adherence_percent between 0 and 100),
  regimen text not null check (char_length(regimen) <= 40),
  regimen_change_reason text check (regimen_change_reason is null or char_length(regimen_change_reason) <= 500),
  days_dispensed smallint not null check (days_dispensed between 0 and 366),
  next_appointment date not null,
  side_effects text check (side_effects is null or char_length(side_effects) <= 500),
  notes text check (notes is null or char_length(notes) <= 2000),
  recorded_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint hiv_art_visits_next_after_visit check (next_appointment > visit_date)
);

create index if not exists hiv_art_visits_enrolment_idx on public.hiv_art_visits (enrolment_id, visit_date desc);
create index if not exists hiv_art_visits_tenant_idx on public.hiv_art_visits (tenant_id, visit_date desc);
create index if not exists hiv_art_visits_patient_id_idx on public.hiv_art_visits (patient_id);
create index if not exists hiv_art_visits_recorded_by_idx on public.hiv_art_visits (recorded_by) where recorded_by is not null;

-- A visit with ART dispensed keeps the enrolment current: regimen, last visit,
-- next appointment and stage. A client who had stopped, was lost to follow-up
-- or had not started is now on ART again. Only the latest visit moves the
-- appointment, so back-entering an old paper visit cannot hide a missed one.
create or replace function public.hiv_art_visit_apply()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  latest date;
begin
  select max(v.visit_date) into latest from public.hiv_art_visits v where v.enrolment_id = new.enrolment_id;
  update public.hiv_enrolments e
     set regimen = coalesce(case when new.visit_date >= latest then new.regimen end, e.regimen, new.regimen),
         last_visit_on = latest,
         next_appointment = case when new.visit_date >= latest then new.next_appointment else e.next_appointment end,
         who_stage = coalesce(case when new.visit_date >= latest then new.who_stage end, e.who_stage),
         art_started_on = coalesce(e.art_started_on, case when new.days_dispensed > 0 then new.visit_date end),
         status = case
                    when e.status in ('pre_art', 'ltfu', 'stopped') and new.days_dispensed > 0 and new.visit_date >= latest then 'on_art'
                    else e.status
                  end,
         status_date = case
                         when e.status in ('pre_art', 'ltfu', 'stopped') and new.days_dispensed > 0 and new.visit_date >= latest then null
                         else e.status_date
                       end,
         updated_at = now()
   where e.id = new.enrolment_id
     and e.status not in ('died', 'transferred_out');
  return new;
end;
$$;

drop trigger if exists hiv_art_visit_apply on public.hiv_art_visits;
create trigger hiv_art_visit_apply after insert on public.hiv_art_visits
  for each row execute function public.hiv_art_visit_apply();

-- ---------------------------------------------------------------------------
-- 3. Viral loads
-- ---------------------------------------------------------------------------

create table if not exists public.hiv_viral_loads (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  enrolment_id uuid not null references public.hiv_enrolments(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  sample_date date not null,
  result_date date,
  copies integer check (copies between 0 and 100000000),
  below_detection boolean not null default false,
  band text generated always as (
    case
      when below_detection then 'suppressed'
      when copies is null then 'pending'
      when copies < 50 then 'suppressed'
      when copies < 1000 then 'low_level'
      else 'unsuppressed'
    end
  ) stored,
  lab_reference text check (lab_reference is null or char_length(lab_reference) <= 80),
  recorded_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint hiv_viral_loads_one_value check (not (below_detection and copies is not null)),
  constraint hiv_viral_loads_result_has_value check (result_date is null or below_detection or copies is not null),
  constraint hiv_viral_loads_result_after_sample check (result_date is null or result_date >= sample_date)
);

create index if not exists hiv_viral_loads_enrolment_idx on public.hiv_viral_loads (enrolment_id, sample_date desc);
create index if not exists hiv_viral_loads_tenant_idx on public.hiv_viral_loads (tenant_id, sample_date desc);
create index if not exists hiv_viral_loads_pending_idx on public.hiv_viral_loads (tenant_id, sample_date) where copies is null and not below_detection;
create index if not exists hiv_viral_loads_patient_id_idx on public.hiv_viral_loads (patient_id);
create index if not exists hiv_viral_loads_recorded_by_idx on public.hiv_viral_loads (recorded_by) where recorded_by is not null;

-- ---------------------------------------------------------------------------
-- 4. Mental-health assessments and risk alerts
-- ---------------------------------------------------------------------------

create table if not exists public.mental_health_assessments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  instrument text not null check (instrument in ('phq9', 'gad7')),
  answers smallint[] not null,
  total smallint not null,
  band text not null,
  self_harm_risk boolean not null default false,
  assessed_on date not null,
  notes text check (notes is null or char_length(notes) <= 2000),
  assessed_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint mental_health_assessments_answer_count check (
    cardinality(answers) = case instrument when 'phq9' then 9 else 7 end
  ),
  constraint mental_health_assessments_answer_range check (0 <= all (answers) and 3 >= all (answers))
);

create index if not exists mental_health_assessments_patient_idx on public.mental_health_assessments (patient_id, assessed_on desc);
create index if not exists mental_health_assessments_tenant_idx on public.mental_health_assessments (tenant_id, assessed_on desc);
create index if not exists mental_health_assessments_assessed_by_idx on public.mental_health_assessments (assessed_by) where assessed_by is not null;

-- The score is always the database's own: whatever total or band a caller
-- sends is replaced.
create or replace function public.mental_health_assessment_score()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  t smallint;
begin
  select coalesce(sum(a), 0)::smallint into t from unnest(new.answers) as a;
  new.total := t;
  new.self_harm_risk := new.instrument = 'phq9' and new.answers[9] > 0;
  new.band := case
    when new.instrument = 'phq9' then
      case when t >= 20 then 'severe' when t >= 15 then 'moderately_severe' when t >= 10 then 'moderate' when t >= 5 then 'mild' else 'minimal' end
    else
      case when t >= 15 then 'severe' when t >= 10 then 'moderate' when t >= 5 then 'mild' else 'minimal' end
  end;
  return new;
end;
$$;

drop trigger if exists mental_health_assessment_score on public.mental_health_assessments;
create trigger mental_health_assessment_score before insert or update on public.mental_health_assessments
  for each row execute function public.mental_health_assessment_score();

create table if not exists public.mental_health_risk_alerts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  assessment_id uuid not null unique references public.mental_health_assessments(id) on delete cascade,
  status text not null default 'open' check (status in ('open', 'reviewed')),
  action text check (action in ('safety_plan', 'referred_specialist', 'admitted', 'community_follow_up', 'no_current_risk')),
  note text check (note is null or char_length(note) <= 2000),
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint mental_health_risk_alerts_review_complete check (
    status = 'open' or (action is not null and note is not null and reviewed_at is not null)
  )
);

create index if not exists mental_health_risk_alerts_open_idx on public.mental_health_risk_alerts (tenant_id, created_at) where status = 'open';
create index if not exists mental_health_risk_alerts_patient_id_idx on public.mental_health_risk_alerts (patient_id);
create index if not exists mental_health_risk_alerts_reviewed_by_idx on public.mental_health_risk_alerts (reviewed_by) where reviewed_by is not null;

create or replace function public.mental_health_open_risk_alert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.self_harm_risk then
    insert into public.mental_health_risk_alerts (tenant_id, patient_id, assessment_id)
    values (new.tenant_id, new.patient_id, new.id)
    on conflict (assessment_id) do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists mental_health_open_risk_alert on public.mental_health_assessments;
create trigger mental_health_open_risk_alert after insert on public.mental_health_assessments
  for each row execute function public.mental_health_open_risk_alert();

-- ---------------------------------------------------------------------------
-- 5. Community: tracing tasks, and wider CHW visit types
-- ---------------------------------------------------------------------------

create table if not exists public.programme_tracing_tasks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  reason text not null check (reason in (
    'missed_art_appointment', 'art_interruption', 'unsuppressed_vl', 'mental_health_risk',
    'mental_health_follow_up', 'referral_follow_up', 'tb_contact', 'other'
  )),
  chw_id uuid references public.community_health_workers(id) on delete set null,
  status text not null default 'open' check (status in ('open', 'assigned', 'done', 'cancelled')),
  due_on date,
  note text check (note is null or char_length(note) <= 1000),
  attempts smallint not null default 0,
  last_attempt_on date,
  outcome text check (outcome in (
    'returned_to_care', 'will_return', 'refused', 'moved_away', 'transferred_out', 'died', 'not_found', 'wrong_contact'
  )),
  outcome_on date,
  outcome_note text check (outcome_note is null or char_length(outcome_note) <= 1000),
  transferred_to text check (transferred_to is null or char_length(transferred_to) <= 200),
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint programme_tracing_tasks_done_has_outcome check (status <> 'done' or (outcome is not null and outcome_on is not null)),
  constraint programme_tracing_tasks_transfer_named check (outcome is distinct from 'transferred_out' or transferred_to is not null)
);

-- One live task per client and reason: the missed-appointment list cannot
-- pile up duplicates for the same person.
create unique index if not exists programme_tracing_tasks_live_uidx
  on public.programme_tracing_tasks (tenant_id, patient_id, reason)
  where status in ('open', 'assigned');
create index if not exists programme_tracing_tasks_list_idx on public.programme_tracing_tasks (tenant_id, status, due_on);
create index if not exists programme_tracing_tasks_chw_idx on public.programme_tracing_tasks (chw_id, status) where chw_id is not null;
create index if not exists programme_tracing_tasks_patient_id_idx on public.programme_tracing_tasks (patient_id);
create index if not exists programme_tracing_tasks_created_by_idx on public.programme_tracing_tasks (created_by) where created_by is not null;
create index if not exists programme_tracing_tasks_updated_by_idx on public.programme_tracing_tasks (updated_by) where updated_by is not null;

-- A definite outcome closes the task; "died" and "transferred out" are
-- written onto the client's HIV enrolment in the same transaction.
create or replace function public.programme_tracing_outcome_apply()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.updated_at := now();
  if new.outcome is not null and new.outcome is distinct from old.outcome then
    if new.outcome in ('returned_to_care', 'refused', 'moved_away', 'transferred_out', 'died') then
      new.status := 'done';
    end if;
    if new.outcome = 'died' then
      update public.hiv_enrolments
         set status = 'died', status_date = new.outcome_on,
             status_reason = coalesce(nullif(new.outcome_note, ''), 'Reported by community tracing'), updated_at = now()
       where tenant_id = new.tenant_id and patient_id = new.patient_id and status <> 'died';
    elsif new.outcome = 'transferred_out' then
      update public.hiv_enrolments
         set status = 'transferred_out', status_date = new.outcome_on, transfer_out_to = new.transferred_to,
             status_reason = 'Reported by community tracing', updated_at = now()
       where tenant_id = new.tenant_id and patient_id = new.patient_id and status not in ('died', 'transferred_out');
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists programme_tracing_outcome_apply on public.programme_tracing_tasks;
create trigger programme_tracing_outcome_apply before update on public.programme_tracing_tasks
  for each row execute function public.programme_tracing_outcome_apply();

do $$
begin
  if to_regclass('public.chw_visits') is null then
    raise exception 'chw_visits is missing';
  end if;
end;
$$;

alter table public.chw_visits add column if not exists tracing_task_id uuid references public.programme_tracing_tasks(id) on delete set null;
create index if not exists chw_visits_tracing_task_id_idx on public.chw_visits (tracing_task_id) where tracing_task_id is not null;
create index if not exists chw_visits_tenant_date_idx on public.chw_visits (tenant_id, visit_date desc);

alter table public.chw_visits drop constraint if exists chw_visits_visit_type_check;
alter table public.chw_visits add constraint chw_visits_visit_type_check check (visit_type in (
  'household', 'art_tracing', 'tb_contact', 'mental_health',
  'follow_up', 'anc', 'immunization', 'growth_monitoring', 'screening', 'referral_follow_up', 'other'
));

-- A CHW visit on a tracing task is an attempt; an assigned task stays with
-- the CHW until an outcome is recorded.
create or replace function public.chw_visit_counts_attempt()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.tracing_task_id is not null then
    update public.programme_tracing_tasks t
       set attempts = t.attempts + 1,
           last_attempt_on = greatest(coalesce(t.last_attempt_on, new.visit_date), new.visit_date),
           chw_id = coalesce(t.chw_id, new.chw_id),
           status = case when t.status = 'open' then 'assigned' else t.status end,
           updated_at = now()
     where t.id = new.tracing_task_id and t.tenant_id = new.tenant_id;
  end if;
  return new;
end;
$$;

drop trigger if exists chw_visit_counts_attempt on public.chw_visits;
create trigger chw_visit_counts_attempt after insert on public.chw_visits
  for each row execute function public.chw_visit_counts_attempt();

create index if not exists community_health_workers_tenant_idx on public.community_health_workers (tenant_id, is_active);

-- ---------------------------------------------------------------------------
-- 6. Access: API only (service role). Trigger functions are not callable.
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array['hiv_enrolments', 'hiv_art_visits', 'hiv_viral_loads', 'mental_health_assessments', 'mental_health_risk_alerts', 'programme_tracing_tasks'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end;
$$;

revoke all on function public.hiv_art_visit_apply() from public, anon, authenticated;
revoke all on function public.mental_health_assessment_score() from public, anon, authenticated;
revoke all on function public.mental_health_open_risk_alert() from public, anon, authenticated;
revoke all on function public.programme_tracing_outcome_apply() from public, anon, authenticated;
revoke all on function public.chw_visit_counts_attempt() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Hospital modules (switched on per facility from the admin console)
-- ---------------------------------------------------------------------------

update public.platform_billing_config c
   set value = c.value || (
     select coalesce(jsonb_agg(m), '[]'::jsonb)
       from jsonb_array_elements('[
         {"key": "hiv_art", "label": "HIV / ART", "feature_key": null, "default_enabled": false},
         {"key": "mental_health", "label": "Mental Health", "feature_key": null, "default_enabled": false},
         {"key": "community_health", "label": "Community Health", "feature_key": null, "default_enabled": false}
       ]'::jsonb) m
      where not exists (select 1 from jsonb_array_elements(c.value) e where e->>'key' = m->>'key')
   )
 where c.key = 'hospital_module_registry' and jsonb_typeof(c.value) = 'array';

-- ---------------------------------------------------------------------------
-- 8. Capabilities
-- ---------------------------------------------------------------------------

insert into public.capabilities (module, resource, action, description) values
  ('hiv', 'care', 'read', 'See HIV enrolments, ART visits, viral loads and the cohort'),
  ('hiv', 'care', 'write', 'Enrol clients in HIV care, record ART visits, viral loads and outcomes'),
  ('mental_health', 'assessment', 'read', 'See PHQ-9 / GAD-7 screening results'),
  ('mental_health', 'assessment', 'write', 'Record PHQ-9 / GAD-7 screening'),
  ('mental_health', 'risk', 'review', 'Review a self-harm risk alert and record the action taken'),
  ('community', 'chw', 'manage', 'Register and deactivate community health workers'),
  ('community', 'tracing', 'read', 'See tracing tasks and community visits'),
  ('community', 'tracing', 'write', 'Create and assign tracing tasks, record visits and outcomes')
on conflict (module, resource, action) do nothing;

with grants(role, facility_type, module, resource, action) as (
  values
    ('doctor', 'any', 'hiv', 'care', 'read'), ('doctor', 'any', 'hiv', 'care', 'write'),
    ('clinical_officer', 'any', 'hiv', 'care', 'read'), ('clinical_officer', 'any', 'hiv', 'care', 'write'),
    ('nurse', 'any', 'hiv', 'care', 'read'), ('nurse', 'any', 'hiv', 'care', 'write'),
    ('art_clinician', 'any', 'hiv', 'care', 'read'), ('art_clinician', 'any', 'hiv', 'care', 'write'),
    ('hiv_counselor', 'any', 'hiv', 'care', 'read'), ('hiv_counselor', 'any', 'hiv', 'care', 'write'),
    ('hospital_admin', 'hospital', 'hiv', 'care', 'read'), ('hospital_admin', 'hospital', 'hiv', 'care', 'write'),

    ('doctor', 'any', 'mental_health', 'assessment', 'read'), ('doctor', 'any', 'mental_health', 'assessment', 'write'), ('doctor', 'any', 'mental_health', 'risk', 'review'),
    ('clinical_officer', 'any', 'mental_health', 'assessment', 'read'), ('clinical_officer', 'any', 'mental_health', 'assessment', 'write'), ('clinical_officer', 'any', 'mental_health', 'risk', 'review'),
    ('nurse', 'any', 'mental_health', 'assessment', 'read'), ('nurse', 'any', 'mental_health', 'assessment', 'write'), ('nurse', 'any', 'mental_health', 'risk', 'review'),
    ('psychiatrist', 'any', 'mental_health', 'assessment', 'read'), ('psychiatrist', 'any', 'mental_health', 'assessment', 'write'), ('psychiatrist', 'any', 'mental_health', 'risk', 'review'),
    ('social_worker', 'any', 'mental_health', 'assessment', 'read'), ('social_worker', 'any', 'mental_health', 'assessment', 'write'),
    ('hiv_counselor', 'any', 'mental_health', 'assessment', 'read'), ('hiv_counselor', 'any', 'mental_health', 'assessment', 'write'),
    ('hospital_admin', 'hospital', 'mental_health', 'assessment', 'read'), ('hospital_admin', 'hospital', 'mental_health', 'assessment', 'write'), ('hospital_admin', 'hospital', 'mental_health', 'risk', 'review'),

    ('hospital_admin', 'hospital', 'community', 'chw', 'manage'),
    ('nurse', 'any', 'community', 'chw', 'manage'),
    ('doctor', 'any', 'community', 'tracing', 'read'), ('doctor', 'any', 'community', 'tracing', 'write'),
    ('clinical_officer', 'any', 'community', 'tracing', 'read'), ('clinical_officer', 'any', 'community', 'tracing', 'write'),
    ('nurse', 'any', 'community', 'tracing', 'read'), ('nurse', 'any', 'community', 'tracing', 'write'),
    ('art_clinician', 'any', 'community', 'tracing', 'read'), ('art_clinician', 'any', 'community', 'tracing', 'write'),
    ('hiv_counselor', 'any', 'community', 'tracing', 'read'), ('hiv_counselor', 'any', 'community', 'tracing', 'write'),
    ('social_worker', 'any', 'community', 'tracing', 'read'), ('social_worker', 'any', 'community', 'tracing', 'write'),
    ('chw', 'any', 'community', 'tracing', 'read'), ('chw', 'any', 'community', 'tracing', 'write'),
    ('hospital_admin', 'hospital', 'community', 'tracing', 'read'), ('hospital_admin', 'hospital', 'community', 'tracing', 'write')
)
insert into public.role_capabilities (role, facility_type, capability_id)
select g.role, g.facility_type, c.id
from grants g
join public.capabilities c on c.module = g.module and c.resource = g.resource and c.action = g.action
on conflict (role, facility_type, capability_id) do nothing;

commit;
