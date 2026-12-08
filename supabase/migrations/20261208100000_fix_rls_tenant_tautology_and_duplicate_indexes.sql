-- 20261208100000_fix_rls_tenant_tautology_and_duplicate_indexes
--
-- 1. Cross-facility read/write through always-true policies.
--
--    Fifteen tables carry staff policies (sixteen in all) written as
--
--      exists (select 1 from profiles p
--              where p.id = auth.uid() and p.hospital_id = hospital_id ...)
--
--    Inside the subquery the bare `hospital_id` resolves to the nearest
--    table, `p`, so Postgres stored `p.hospital_id = p.hospital_id`, which
--    is always true. Policies are OR-ed, so any signed-in staff member at
--    any facility (with the listed role, where there is one) could read —
--    and for the ALL policies change — every facility's imaging studies,
--    radiology reports, insurance claims, payer contracts, timeline events,
--    handovers, CHW visits, devices, campaigns and SMS reminders.
--
--    Fix: compare the profile's facility with the row's facility, using
--    tenant_id (what `tenant_isolation` on the same tables already uses;
--    profiles.hospital_id is not kept in step with tenant_id). Same-facility
--    staff keep exactly the access they had, through these policies and
--    through tenant_isolation; other facilities lose it. Rows without a
--    tenant_id are left to the service role and platform admins.
--
--    Done generically from pg_policies so every affected policy is caught,
--    with an assertion that none remain.
--
-- 2. Sixteen plain indexes duplicate a unique constraint's index on the
--    same columns (for example idx_pharm_txn_no, 4.4 MB, mirrors
--    pharmacy_transactions_tenant_id_transaction_no_key). Each costs a write
--    on every insert/update and space on the 500 MB plan. Dropped only when
--    an equivalent index (same columns, operator classes, ordering,
--    collation, no predicate or expression) still exists on the table.
--
-- Idempotent.

do $$
declare
  pol record;
  tautology constant text := 'p.hospital_id = p.hospital_id';
  scoped text;
  new_using text;
  new_check text;
  stmt text;
begin
  for pol in
    select tablename, policyname, qual, with_check
      from pg_policies
     where schemaname = 'public'
       and (position(tautology in coalesce(qual, '')) > 0 or position(tautology in coalesce(with_check, '')) > 0)
  loop
    if not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = pol.tablename and column_name = 'tenant_id'
    ) then
      raise exception 'policy % on % uses the always-true hospital check but the table has no tenant_id', pol.policyname, pol.tablename;
    end if;

    scoped := format('p.tenant_id = %I.tenant_id', pol.tablename);
    new_using := replace(pol.qual, tautology, scoped);
    new_check := replace(pol.with_check, tautology, scoped);

    stmt := format('alter policy %I on public.%I', pol.policyname, pol.tablename);
    if new_using is not null then
      stmt := stmt || format(' using (%s)', new_using);
    end if;
    if new_check is not null then
      stmt := stmt || format(' with check (%s)', new_check);
    end if;
    execute stmt;
  end loop;

  if exists (
    select 1 from pg_policies
     where schemaname = 'public'
       and coalesce(qual, '') || ' ' || coalesce(with_check, '') ~ '(\m[a-z_]+\.[a-z_]+\M) = \1\M'
  ) then
    raise exception 'a policy still compares a column with itself';
  end if;
end;
$$;

do $$
declare
  idx text;
  victim oid;
begin
  foreach idx in array array[
    'idx_calls_room',
    'idx_consult_queue_token',
    'idx_facility_invitations_token',
    'idx_facility_provisioning_steps_run',
    'idx_lab_results_order',
    'idx_mfa_enrollments_user_id',
    'idx_passport_tokens_token',
    'idx_patient_profiles_synapse_id',
    'idx_pharmacy_inventory_tenant_drug',
    'idx_pharmacy_profiles_custom_domain',
    'idx_pharmacy_profiles_tenant',
    'idx_pharm_txn_no',
    'idx_profiles_synapse_id',
    'idx_synapse_sessions_hash',
    'idx_tenant_logging_policies_hospital',
    'tenant_subs_tenant_id_idx'
  ] loop
    victim := to_regclass(format('public.%I', idx));
    continue when victim is null;
    -- Never drop an index that backs a constraint.
    continue when exists (select 1 from pg_constraint where conindid = victim);
    if exists (
      select 1
        from pg_index a
        join pg_index b on b.indrelid = a.indrelid and b.indexrelid <> a.indexrelid
       where a.indexrelid = victim
         and b.indkey::text = a.indkey::text
         and b.indclass::text = a.indclass::text
         and b.indoption::text = a.indoption::text
         and b.indcollation::text = a.indcollation::text
         and a.indpred is null and b.indpred is null
         and a.indexprs is null and b.indexprs is null
         and b.indisvalid
    ) then
      execute format('drop index public.%I', idx);
    end if;
  end loop;
end;
$$;
