-- 20261207100000_close_anonymous_table_writes
--
-- Six tables accepted INSERT from anyone holding the public anon key, straight
-- through PostgREST and around every server-side check:
--
--   nin_access_log, passport_access_log   audit trails of who looked up a
--       National ID or passport. Anyone could forge entries, and the
--       `tenant_isolation` / `platform_admin_bypass` ALL policies on
--       nin_access_log also let signed-in staff edit or delete their
--       facility's entries. An audit log nobody can trust.
--   apk_waitlist, newsletter_subscribers, professional_leads,
--   beta_access_requests   public sign-up tables: bots could fill them
--       directly, skipping the per-IP throttle on the website forms.
--
-- Every writer in the code base uses the service role (the website forms were
-- moved to it in the same change), which bypasses RLS and these grants. So:
-- drop the open INSERT policies and take write privileges away from anon and
-- authenticated. Reads are untouched: existing SELECT policies still decide
-- who can see what.
--
-- Idempotent; no data change. Re-opening anonymous writes is the bug, so no
-- rollback is scripted.

do $$
declare
  t text;
begin
  foreach t in array array[
    'nin_access_log', 'passport_access_log',
    'apk_waitlist', 'newsletter_subscribers', 'professional_leads', 'beta_access_requests'
  ] loop
    if to_regclass(format('public.%I', t)) is not null then
      execute format('revoke insert, update, delete, truncate on table public.%I from anon, authenticated', t);
    end if;
  end loop;

  if to_regclass('public.nin_access_log') is not null then
    execute 'drop policy if exists nin_access_log_insert_system on public.nin_access_log';
  end if;
  if to_regclass('public.passport_access_log') is not null then
    execute 'drop policy if exists insert_on_access on public.passport_access_log';
  end if;
  if to_regclass('public.apk_waitlist') is not null then
    execute 'drop policy if exists anon_insert on public.apk_waitlist';
  end if;
  if to_regclass('public.newsletter_subscribers') is not null then
    execute 'drop policy if exists newsletter_public_insert on public.newsletter_subscribers';
  end if;
  if to_regclass('public.professional_leads') is not null then
    execute 'drop policy if exists "anyone can submit a lead" on public.professional_leads';
  end if;
  if to_regclass('public.beta_access_requests') is not null then
    execute 'drop policy if exists beta_access_requests_insert_anon on public.beta_access_requests';
  end if;
end;
$$;
