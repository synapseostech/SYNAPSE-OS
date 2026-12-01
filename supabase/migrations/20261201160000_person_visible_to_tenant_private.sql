-- 20261201160000_person_visible_to_tenant_private
--
-- Security: take person_visible_to_tenant(uuid, uuid) off the public API.
--
-- The function is SECURITY DEFINER and answers "does this person have an
-- identifier, patient record or pharmacy customer record at this facility?"
-- for ANY person id and ANY facility id. It is in `public`, which PostgREST
-- exposes, so any signed-in user could call
-- /rest/v1/rpc/person_visible_to_tenant with a known person id and walk
-- facility ids to learn where that person is treated (Supabase advisor 0029).
--
-- It cannot simply lose EXECUTE for `authenticated`: the RLS policies on
-- persons, person_identifiers, person_contacts, person_consents,
-- person_clinical_facts, emergency_profiles and insurance_memberships call it
-- for signed-in users, and they would all start failing.
--
-- Instead it moves to a `private` schema that PostgREST does not expose
-- (supabase/config.toml [api] schemas = public, graphql_public). Policies
-- store the function by OID, so they follow the move unchanged, and the
-- function keeps its grants (authenticated + service_role, not anon/PUBLIC).
-- `authenticated` gets no USAGE on `private`: a policy's stored call does not
-- resolve the name, so it does not need it, and without it the function
-- cannot be named from client SQL either.
--
-- Any later migration that (re)creates one of those policies must write
-- private.person_visible_to_tenant(...).
--
-- Idempotent: a no-op where the function is already in `private` or absent.
--
-- Rollback:
--   alter function private.person_visible_to_tenant(uuid, uuid) set schema public;

create schema if not exists private;
revoke all on schema private from public;
revoke all on schema private from anon, authenticated;

do $$
begin
  if to_regprocedure('public.person_visible_to_tenant(uuid,uuid)') is not null then
    alter function public.person_visible_to_tenant(uuid, uuid) set schema private;
  end if;

  if to_regprocedure('private.person_visible_to_tenant(uuid,uuid)') is null then
    raise exception 'private.person_visible_to_tenant(uuid,uuid) is missing after the move';
  end if;

  -- The move must not have widened or narrowed who can run it.
  if has_function_privilege('anon', 'private.person_visible_to_tenant(uuid,uuid)', 'execute') then
    raise exception 'anon can execute private.person_visible_to_tenant';
  end if;
  if not has_function_privilege('authenticated', 'private.person_visible_to_tenant(uuid,uuid)', 'execute') then
    raise exception 'authenticated lost EXECUTE on private.person_visible_to_tenant; the person_* RLS policies need it';
  end if;
end
$$;
