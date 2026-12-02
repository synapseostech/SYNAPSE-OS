-- 20261202090000_function_search_path_pinned
--
-- Security: pin search_path on the functions that decide access or mint
-- identifiers (Supabase advisor 0011, function_search_path_mutable).
--
-- None of the 38 flagged functions is SECURITY DEFINER; all are owned by
-- postgres and run with the caller's rights. A mutable search_path still
-- matters where a function decides access or runs in a privileged context:
-- an object a caller plants earlier on their search_path (e.g. pg_temp) can
-- shadow an unqualified name such as `consult_queue` or `patient_profiles`.
-- This migration covers those:
--
--   RLS helpers         same_tenant(uuid) (8 policies), is_admin(uuid) (5)
--   tenant resolution   resolve_tenant_from_host(text)
--   queue / counters    claim_next_consult(uuid), allocate_lab_accession(uuid,text,text)
--   identity            generate_synapse_id(), generate_synapse_id(text),
--                       assign_synapse_id(), persons_assign_synapse_id(),
--                       find_duplicate_patients(...)
--   called by DEFINER   billing_grace_days() (advance_subscription_state)
--
-- Function bodies are not changed. Paths:
--   * generate_synapse_id (both overloads) call gen_random_bytes(), which is
--     pgcrypto in the `extensions` schema: they get `public, extensions`.
--     With `public` alone every person/profile insert would fail.
--   * everything else gets `public`. find_duplicate_patients uses
--     similarity() from pg_trgm, which is installed in `public`.
--   pg_catalog is always searched first, so built-ins are unaffected.
--
-- Note: a SQL function with a SET clause is no longer inlined by the planner.
-- same_tenant and is_admin are now called per row in their policies instead
-- of being folded into the query; correctness is unchanged.
--
-- Idempotent (ALTER ... SET replaces any earlier value) and tolerant of a
-- function that does not exist in a given database (skipped via
-- to_regprocedure). Fails if a present function did not take the setting.
--
-- Rollback (per function):
--   alter function public.<name>(<args>) reset search_path;

do $$
declare
  target record;
  fn regprocedure;
begin
  for target in
    select * from (values
      ('public.same_tenant(uuid)',                                   'public'),
      ('public.is_admin(uuid)',                                      'public'),
      ('public.resolve_tenant_from_host(text)',                      'public'),
      ('public.claim_next_consult(uuid)',                            'public'),
      ('public.allocate_lab_accession(uuid,text,text)',              'public'),
      ('public.generate_synapse_id()',                               'public, extensions'),
      ('public.generate_synapse_id(text)',                           'public, extensions'),
      ('public.assign_synapse_id()',                                 'public'),
      ('public.persons_assign_synapse_id()',                         'public'),
      ('public.find_duplicate_patients(uuid,text,date,character varying,character varying,double precision)', 'public'),
      ('public.billing_grace_days()',                                'public')
    ) as t(signature, path)
  loop
    fn := to_regprocedure(target.signature);
    if fn is null then
      raise notice 'skipped (absent): %', target.signature;
      continue;
    end if;

    execute format('alter function %s set search_path = %s', fn, target.path);

    if not exists (
      select 1
      from pg_proc p, unnest(p.proconfig) as c
      where p.oid = fn and c = 'search_path=' || target.path
    ) then
      raise exception 'search_path not pinned on %', target.signature;
    end if;
  end loop;
end
$$;
