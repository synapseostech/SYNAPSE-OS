-- 20261201180000_close_broad_rls_and_pin_functions
--
-- Three hardening steps from the Supabase security advisor and a policy audit
-- (2026-12-01). None changes what the application does: every request reaches
-- the database through the server's service role, which bypasses RLS, and no
-- Supabase Auth user has ever signed in (sign-up and anonymous sign-in are
-- off). These policies only matter to a caller holding an `authenticated`
-- token — exactly the caller they were too generous to.
--
-- 1. Policies that granted every signed-in user access to every tenant's rows.
--    On each tenant-scoped table below, `tenant_isolation` (tenant from the
--    caller's profile) and `platform_admin_bypass` already grant what should
--    be granted; the broad policies are dropped:
--      - SELECT for any signed-in user: beta_access_requests,
--        provider_verification_checks, telemedicine_appointments,
--        telemedicine_providers, telemedicine_session_events, tenant_domains,
--        and professional_leads (sales leads; no tenant, read by the server).
--      - INSERT for any signed-in user: telemedicine_appointments,
--        telemedicine_session_events.
--      - UPDATE for any signed-in user: telemedicine_appointments.
--    The clinical-reasoning tables had one policy each, read/write for any
--    signed-in user; they get tenant-scoped ones instead.
--    The *_admin_mutate policies let an admin of any facility change every
--    facility's rows; they now also require the admin's own tenant.
--    Reference catalogues (capabilities, roles, allergens, interactions,
--    renal adjustments, expert rules, hospitals directory) stay readable by
--    signed-in users: SELECT only, no tenant data.
--
-- 2. SECURITY DEFINER trigger functions were executable through the API
--    (/rest/v1/rpc/...). Triggers fire whatever EXECUTE grants say, so revoke
--    EXECUTE from public, anon and authenticated.
--
-- 3. Pin search_path on every remaining public function that has none
--    (advisor 0011). PR #63 pins eleven named functions with their own paths;
--    those are left to it. Everything else gets `public, extensions`, a
--    superset that keeps extension functions (gen_random_bytes, ...) visible.
--
-- PREPARED, not applied to any environment by the change that added this file.

begin;

-- 1a. Broad policies on tables already covered by tenant_isolation ---------

drop policy if exists beta_access_requests_read_authenticated on public.beta_access_requests;
drop policy if exists provider_verification_checks_read_authenticated on public.provider_verification_checks;
drop policy if exists telemedicine_appointments_read_authenticated on public.telemedicine_appointments;
drop policy if exists telemedicine_appointments_insert_authenticated on public.telemedicine_appointments;
drop policy if exists telemedicine_appointments_admin_update on public.telemedicine_appointments;
drop policy if exists telemedicine_providers_read_authenticated on public.telemedicine_providers;
drop policy if exists telemedicine_session_events_read_authenticated on public.telemedicine_session_events;
drop policy if exists telemedicine_session_events_insert_authenticated on public.telemedicine_session_events;
drop policy if exists tenant_domains_read_authenticated on public.tenant_domains;
-- Sales leads carry no tenant; the server reads them, anyone may still submit.
drop policy if exists "service role reads all" on public.professional_leads;

-- 1b. Facility admins act on their own facility only ----------------------

drop policy if exists provider_verification_checks_admin_mutate on public.provider_verification_checks;
create policy provider_verification_checks_admin_mutate on public.provider_verification_checks
  for all
  using (exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin'
      and p.tenant_id = provider_verification_checks.tenant_id))
  with check (exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin'
      and p.tenant_id = provider_verification_checks.tenant_id));

drop policy if exists telemedicine_providers_admin_mutate on public.telemedicine_providers;
create policy telemedicine_providers_admin_mutate on public.telemedicine_providers
  for all
  using (exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin'
      and p.tenant_id = telemedicine_providers.tenant_id))
  with check (exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin'
      and p.tenant_id = telemedicine_providers.tenant_id));

drop policy if exists tenant_domains_mutate_admin on public.tenant_domains;
create policy tenant_domains_mutate_admin on public.tenant_domains
  for all
  using (exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin'
      and p.tenant_id = tenant_domains.tenant_id))
  with check (exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin'
      and p.tenant_id = tenant_domains.tenant_id));

-- 1c. Clinical reasoning: the caller's own tenant, or a platform admin ------

do $$
declare
  t text;
  v_old text;
begin
  foreach t in array array['reasoning_sessions', 'reasoning_hypotheses', 'reasoning_evidence', 'reasoning_actions'] loop
    v_old := case t
      when 'reasoning_sessions' then 'rsess_rw_authenticated'
      when 'reasoning_hypotheses' then 'rhyp_rw_authenticated'
      when 'reasoning_evidence' then 'revi_rw_authenticated'
      when 'reasoning_actions' then 'ract_rw_authenticated'
    end;
    execute format('drop policy if exists %I on public.%I', v_old, t);
    execute format('drop policy if exists %I on public.%I', t || '_tenant_rw', t);
    execute format(
      'create policy %I on public.%I for all to authenticated '
      'using (tenant_id = (select p.tenant_id from public.profiles p where p.id = (select auth.uid())) '
      '       or (select public.is_platform_admin())) '
      'with check (tenant_id = (select p.tenant_id from public.profiles p where p.id = (select auth.uid())) '
      '       or (select public.is_platform_admin()))',
      t || '_tenant_rw', t);
  end loop;
end;
$$;

drop policy if exists raud_read_authenticated on public.reasoning_audit;
drop policy if exists reasoning_audit_tenant_read on public.reasoning_audit;
create policy reasoning_audit_tenant_read on public.reasoning_audit
  for select to authenticated
  using (tenant_id = (select p.tenant_id from public.profiles p where p.id = (select auth.uid()))
         or (select public.is_platform_admin()));

-- reasoning_evidence_impact has no tenant column; it belongs to a session.
drop policy if exists reimp_rw_authenticated on public.reasoning_evidence_impact;
drop policy if exists reasoning_evidence_impact_tenant_rw on public.reasoning_evidence_impact;
create policy reasoning_evidence_impact_tenant_rw on public.reasoning_evidence_impact
  for all to authenticated
  using (exists (
    select 1 from public.reasoning_sessions s
    where s.id = reasoning_evidence_impact.session_id
      and (s.tenant_id = (select p.tenant_id from public.profiles p where p.id = (select auth.uid()))
           or (select public.is_platform_admin()))))
  with check (exists (
    select 1 from public.reasoning_sessions s
    where s.id = reasoning_evidence_impact.session_id
      and (s.tenant_id = (select p.tenant_id from public.profiles p where p.id = (select auth.uid()))
           or (select public.is_platform_admin()))));

-- 2. Trigger functions are not an API -----------------------------------------

do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as fn
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.prosecdef
      and p.prorettype in ('trigger'::regtype, 'event_trigger'::regtype)
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', r.fn);
  end loop;
end;
$$;

-- 3. Pin search_path on the remaining public functions ------------------------

do $$
declare
  r record;
  v_pinned integer := 0;
begin
  for r in
    select p.oid::regprocedure as fn
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.prokind = 'f'
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
      -- Pinned by PR #63 with paths chosen per function.
      and p.oid not in (
        select f from unnest(array[
          to_regprocedure('public.allocate_lab_accession(uuid,text,text)'),
          to_regprocedure('public.assign_synapse_id()'),
          to_regprocedure('public.billing_grace_days()'),
          to_regprocedure('public.claim_next_consult(uuid)'),
          to_regprocedure('public.find_duplicate_patients(uuid,text,date,character varying,character varying,double precision)'),
          to_regprocedure('public.generate_synapse_id()'),
          to_regprocedure('public.generate_synapse_id(text)'),
          to_regprocedure('public.is_admin(uuid)'),
          to_regprocedure('public.persons_assign_synapse_id()'),
          to_regprocedure('public.resolve_tenant_from_host(text)'),
          to_regprocedure('public.same_tenant(uuid)')
        ]::oid[]) as f where f is not null
      )
  loop
    execute format('alter function %s set search_path = public, extensions', r.fn);
    v_pinned := v_pinned + 1;
  end loop;
  raise notice 'close_broad_rls_and_pin_functions: % functions pinned', v_pinned;
end;
$$;

-- Fail closed: nothing above may be left behind ------------------------------

do $$
declare
  v_broad integer;
  v_trigger_exec integer;
begin
  -- No policy may grant every signed-in user access outside the reference
  -- catalogues, which stay SELECT-only.
  select count(*) into v_broad
  from pg_policies
  where schemaname = 'public'
    and (btrim(regexp_replace(coalesce(qual, ''), '\s+', ' ', 'g')) in (
           '(( SELECT auth.role() AS role) = ''authenticated''::text)',
           '(auth.role() = ''authenticated''::text)')
      or btrim(regexp_replace(coalesce(with_check, ''), '\s+', ' ', 'g')) in (
           '(( SELECT auth.role() AS role) = ''authenticated''::text)',
           '(auth.role() = ''authenticated''::text)'))
    and not (cmd = 'SELECT' and tablename in (
      'capabilities', 'role_capabilities', 'role_hierarchy', 'facility_type_inheritance',
      'allergens_catalog', 'drug_interactions_catalog', 'renal_adjustments_catalog',
      'expert_rules', 'hospitals'));
  if v_broad > 0 then
    raise exception 'BROAD_RLS_REMAINS: % policies still grant every signed-in user', v_broad;
  end if;

  select count(*) into v_trigger_exec
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.prosecdef
    and p.prorettype in ('trigger'::regtype, 'event_trigger'::regtype)
    and has_function_privilege('authenticated', p.oid, 'execute');
  if v_trigger_exec > 0 then
    raise exception 'TRIGGER_FUNCTION_EXECUTABLE: % trigger functions still callable', v_trigger_exec;
  end if;
end;
$$;

commit;
