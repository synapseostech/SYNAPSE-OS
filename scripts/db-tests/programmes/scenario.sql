-- Proves migration 20261209100000 on a throwaway PostgreSQL 16 (run.sh).
\set ON_ERROR_STOP 1
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create table public.tenants (id uuid primary key);
create table public.hospitals (id uuid primary key);
create table public.profiles (id uuid primary key, tenant_id uuid);
create table public.patients (id uuid primary key, tenant_id uuid);
create table public.capabilities (id uuid primary key default gen_random_uuid(), module text, resource text, action text, description text, unique (module, resource, action));
create table public.role_capabilities (role text, facility_type text, capability_id uuid references public.capabilities(id), unique (role, facility_type, capability_id));
create table public.platform_billing_config (key text primary key, value jsonb);
insert into public.platform_billing_config values ('hospital_module_registry', '[{"key":"core","label":"Facility Core","feature_key":null,"default_enabled":true}]');
create table public.community_health_workers (id uuid primary key default gen_random_uuid(), hospital_id uuid not null references public.hospitals(id), tenant_id uuid, chw_code text not null, full_name text not null, phone text not null, is_active boolean not null default true);
create table public.chw_visits (id uuid primary key default gen_random_uuid(), chw_id uuid not null references public.community_health_workers(id), patient_id uuid, hospital_id uuid, tenant_id uuid,
  visit_date date not null, visit_type text not null constraint chw_visits_visit_type_check check (visit_type in ('follow_up', 'other')),
  outcome text not null check (outcome in ('completed', 'no_show', 'refused', 'referred', 'deceased')));

insert into public.tenants values ('aaaaaaaa-0000-0000-0000-000000000000'), ('bbbbbbbb-0000-0000-0000-000000000000');
insert into public.hospitals values ('aaaaaaaa-0000-0000-0000-000000000000');
insert into public.patients values ('00000000-0000-0000-0000-0000000000a1', 'aaaaaaaa-0000-0000-0000-000000000000'), ('00000000-0000-0000-0000-0000000000a2', 'aaaaaaaa-0000-0000-0000-000000000000');
insert into public.community_health_workers (id, hospital_id, tenant_id, chw_code, full_name, phone) values ('cccccccc-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000000', 'aaaaaaaa-0000-0000-0000-000000000000', 'CHW-1', 'Nomsa', '+27 600000000');

\ir ../../../supabase/migrations/20261209100000_hiv_mental_community_programmes.sql

do $$
declare
  t constant uuid := 'aaaaaaaa-0000-0000-0000-000000000000';
  p1 constant uuid := '00000000-0000-0000-0000-0000000000a1';
  p2 constant uuid := '00000000-0000-0000-0000-0000000000a2';
  e1 uuid; e2 uuid; a uuid; task uuid; r record;
begin
  -- HIV: enrol (not yet on ART), first ART visit starts ART and sets the appointment
  insert into public.hiv_enrolments (tenant_id, patient_id, art_number, enrolled_on, entry_point) values (t, p1, 'ZW-0001', '2026-01-05', 'hiv_testing') returning id into e1;
  insert into public.hiv_art_visits (tenant_id, enrolment_id, patient_id, visit_date, tb_screen, regimen, days_dispensed, next_appointment)
    values (t, e1, p1, '2026-01-05', 'no_symptoms', 'TDF/3TC/DTG', 30, '2026-02-04');
  select * into r from public.hiv_enrolments where id = e1;
  if r.status <> 'on_art' or r.art_started_on <> '2026-01-05' or r.next_appointment <> '2026-02-04' or r.regimen <> 'TDF/3TC/DTG' then raise exception 'first visit did not start ART: %', row_to_json(r); end if;

  -- a later visit moves the appointment; back-entering an older paper visit does not
  insert into public.hiv_art_visits (tenant_id, enrolment_id, patient_id, visit_date, tb_screen, regimen, days_dispensed, next_appointment)
    values (t, e1, p1, '2026-02-04', 'no_symptoms', 'TDF/3TC/DTG', 90, '2026-05-05');
  insert into public.hiv_art_visits (tenant_id, enrolment_id, patient_id, visit_date, tb_screen, regimen, days_dispensed, next_appointment)
    values (t, e1, p1, '2026-01-20', 'no_symptoms', 'TDF/FTC/EFV', 14, '2026-02-03');
  select * into r from public.hiv_enrolments where id = e1;
  if r.next_appointment <> '2026-05-05' or r.regimen <> 'TDF/3TC/DTG' or r.last_visit_on <> '2026-02-04' then raise exception 'back-entered visit moved the appointment: %', row_to_json(r); end if;

  -- one enrolment per client, one ART number per facility
  begin insert into public.hiv_enrolments (tenant_id, patient_id, enrolled_on, entry_point) values (t, p1, '2026-01-05', 'opd'); raise exception 'DOUBLE_ENROL'; exception when unique_violation then null; end;
  begin insert into public.hiv_enrolments (tenant_id, patient_id, art_number, enrolled_on, entry_point) values (t, p2, 'ZW-0001', '2026-01-05', 'opd'); raise exception 'DUP_ART_NUMBER'; exception when unique_violation then null; end;
  begin insert into public.hiv_enrolments (tenant_id, patient_id, enrolled_on, entry_point, status) values (t, p2, '2026-01-05', 'opd', 'died'); raise exception 'UNDATED_OUTCOME'; exception when check_violation then null; end;

  -- viral load bands
  insert into public.hiv_viral_loads (tenant_id, enrolment_id, patient_id, sample_date) values (t, e1, p1, '2026-07-01');
  insert into public.hiv_viral_loads (tenant_id, enrolment_id, patient_id, sample_date, result_date, copies) values (t, e1, p1, '2026-07-02', '2026-07-09', 49);
  insert into public.hiv_viral_loads (tenant_id, enrolment_id, patient_id, sample_date, result_date, copies) values (t, e1, p1, '2026-07-03', '2026-07-09', 999);
  insert into public.hiv_viral_loads (tenant_id, enrolment_id, patient_id, sample_date, result_date, below_detection) values (t, e1, p1, '2026-07-04', '2026-07-09', true);
  insert into public.hiv_viral_loads (tenant_id, enrolment_id, patient_id, sample_date, result_date, copies) values (t, e1, p1, '2026-07-05', '2026-07-09', 1000);
  if (select string_agg(band, ',' order by sample_date) from public.hiv_viral_loads where enrolment_id = e1) <> 'pending,suppressed,low_level,suppressed,unsuppressed' then raise exception 'bands wrong'; end if;
  begin insert into public.hiv_viral_loads (tenant_id, enrolment_id, patient_id, sample_date, copies, below_detection) values (t, e1, p1, '2026-07-01', 10, true); raise exception 'BOTH_VALUES'; exception when check_violation then null; end;

  -- mental health: the database scores, ignoring any total sent; item 9 opens an alert
  insert into public.mental_health_assessments (tenant_id, patient_id, instrument, answers, total, band, assessed_on)
    values (t, p2, 'phq9', '{1,1,1,1,1,1,1,1,1}', 0, 'minimal', '2026-03-01') returning id into a;
  select * into r from public.mental_health_assessments where id = a;
  if r.total <> 9 or r.band <> 'mild' or not r.self_harm_risk then raise exception 'phq9 scoring wrong: %', row_to_json(r); end if;
  if not exists (select 1 from public.mental_health_risk_alerts where assessment_id = a and status = 'open') then raise exception 'no risk alert'; end if;
  begin update public.mental_health_risk_alerts set status = 'reviewed' where assessment_id = a; raise exception 'REVIEW_WITHOUT_ACTION'; exception when check_violation then null; end;
  insert into public.mental_health_assessments (tenant_id, patient_id, instrument, answers, total, band, assessed_on) values (t, p2, 'gad7', '{3,3,3,3,3,0,0}', 0, 'x', '2026-03-01') returning id into a;
  if (select band from public.mental_health_assessments where id = a) <> 'severe' or exists (select 1 from public.mental_health_risk_alerts where assessment_id = a) then raise exception 'gad7 wrong'; end if;
  begin insert into public.mental_health_assessments (tenant_id, patient_id, instrument, answers, total, band, assessed_on) values (t, p2, 'gad7', '{0,0,0}', 0, 'x', '2026-03-01'); raise exception 'SHORT_ANSWERS'; exception when check_violation then null; end;
  begin insert into public.mental_health_assessments (tenant_id, patient_id, instrument, answers, total, band, assessed_on) values (t, p2, 'gad7', '{4,0,0,0,0,0,0}', 0, 'x', '2026-03-01'); raise exception 'ANSWER_RANGE'; exception when check_violation then null; end;

  -- tracing: one live task per client and reason; a visit counts an attempt; "died" closes it and updates HIV
  insert into public.programme_tracing_tasks (tenant_id, patient_id, reason) values (t, p1, 'missed_art_appointment') returning id into task;
  begin insert into public.programme_tracing_tasks (tenant_id, patient_id, reason) values (t, p1, 'missed_art_appointment'); raise exception 'DUP_TASK'; exception when unique_violation then null; end;
  insert into public.chw_visits (chw_id, patient_id, hospital_id, tenant_id, visit_date, visit_type, outcome, tracing_task_id)
    values ('cccccccc-0000-0000-0000-000000000001', p1, t, t, '2026-06-01', 'art_tracing', 'no_show', task);
  select * into r from public.programme_tracing_tasks where id = task;
  if r.attempts <> 1 or r.status <> 'assigned' or r.chw_id is null then raise exception 'visit not counted: %', row_to_json(r); end if;
  update public.programme_tracing_tasks set outcome = 'not_found', outcome_on = '2026-06-01' where id = task;
  if (select status from public.programme_tracing_tasks where id = task) <> 'assigned' then raise exception 'not_found closed the task'; end if;
  update public.programme_tracing_tasks set outcome = 'died', outcome_on = '2026-06-03', outcome_note = 'Family reported' where id = task;
  if (select status from public.programme_tracing_tasks where id = task) <> 'done' then raise exception 'died did not close the task'; end if;
  select * into r from public.hiv_enrolments where id = e1;
  if r.status <> 'died' or r.status_date <> '2026-06-03' then raise exception 'HIV status not updated: %', row_to_json(r); end if;
  -- a visit after death no longer reopens ART
  insert into public.hiv_art_visits (tenant_id, enrolment_id, patient_id, visit_date, tb_screen, regimen, days_dispensed, next_appointment)
    values (t, e1, p1, '2026-06-10', 'no_symptoms', 'TDF/3TC/DTG', 30, '2026-07-10');
  if (select status from public.hiv_enrolments where id = e1) <> 'died' then raise exception 'died client back on ART'; end if;
  -- after closing, a new task for the same reason is allowed
  insert into public.programme_tracing_tasks (tenant_id, patient_id, reason) values (t, p1, 'missed_art_appointment');

  -- a transfer needs the facility and is written onto the enrolment
  insert into public.hiv_enrolments (tenant_id, patient_id, enrolled_on, entry_point) values (t, p2, '2026-01-05', 'opd') returning id into e2;
  insert into public.programme_tracing_tasks (tenant_id, patient_id, reason) values (t, p2, 'art_interruption') returning id into task;
  begin update public.programme_tracing_tasks set outcome = 'transferred_out', outcome_on = '2026-06-01' where id = task; raise exception 'UNNAMED_TRANSFER'; exception when check_violation then null; end;
  update public.programme_tracing_tasks set outcome = 'transferred_out', outcome_on = '2026-06-01', transferred_to = 'Motherwell CHC' where id = task;
  if (select status || '|' || transfer_out_to from public.hiv_enrolments where id = e2) <> 'transferred_out|Motherwell CHC' then raise exception 'transfer not applied'; end if;

  -- modules and capabilities
  if (select count(*) from public.platform_billing_config c, jsonb_array_elements(c.value) e where e->>'key' in ('hiv_art', 'mental_health', 'community_health')) <> 3 then raise exception 'modules missing'; end if;
  if (select count(*) from public.capabilities where module in ('hiv', 'mental_health', 'community')) <> 8 then raise exception 'capabilities missing'; end if;
end $$;

-- nobody but the service role reads or writes the new tables directly
do $$
declare r text; t text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    foreach t in array array['hiv_enrolments', 'hiv_art_visits', 'hiv_viral_loads', 'mental_health_assessments', 'mental_health_risk_alerts', 'programme_tracing_tasks'] loop
      execute format('set local role %I', r);
      begin
        execute format('select 1 from public.%I limit 1', t);
        raise exception 'READABLE % %', r, t;
      exception when insufficient_privilege then null;
      end;
      reset role;
    end loop;
  end loop;
end $$;

-- idempotent (modules and capabilities are not duplicated)
\ir ../../../supabase/migrations/20261209100000_hiv_mental_community_programmes.sql
do $$ begin
  if (select count(*) from public.platform_billing_config c, jsonb_array_elements(c.value) e where e->>'key' = 'hiv_art') <> 1 then raise exception 'module duplicated'; end if;
end $$;
select 'PROGRAMMES_SCENARIO_PASS';
