-- 20261130190000_mobile_trusted_devices
--
-- PREPARED ONLY — NOT APPLIED TO ANY DATABASE BY THIS CHANGE.
--
-- Once-a-day email code on the APK.
--
-- After a person enters a correct email code on a phone, that phone is trusted
-- for that person, in that facility, until the next midnight in Kampala. Until
-- then, signing in again on the same phone needs only the password. A new
-- phone, a new day, another facility, or a password change asks for a code.
--
--   mobile_trusted_devices   one row per (person, facility, phone). The phone
--                            is identified by a random 256-bit secret the app
--                            keeps in SecureStore; only its SHA-256 is stored.
--
-- Service role only: RLS on with no policies (deny-all to clients), as for the
-- other auth tables. Rows are revoked, never deleted, so the history of which
-- phones skipped a code stays readable.

create table if not exists public.mobile_trusted_devices (
  id               uuid primary key default gen_random_uuid(),
  profile_id       uuid not null references public.profiles(id) on delete cascade,
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  device_hash      text not null check (device_hash ~ '^[0-9a-f]{64}$'),
  -- SHA-256 of the password hash the trust was granted under: any password
  -- change, by any route, ends the trust.
  password_fingerprint text not null check (password_fingerprint ~ '^[0-9a-f]{64}$'),
  trusted_at       timestamptz not null default now(),
  trusted_until    timestamptz not null,
  last_used_at     timestamptz,
  use_count        integer not null default 0 check (use_count >= 0),
  user_agent       text,
  revoked_at       timestamptz,
  revoked_reason   text,
  created_at       timestamptz not null default now(),
  constraint mobile_trusted_devices_window check (trusted_until > trusted_at),
  constraint mobile_trusted_devices_once unique (profile_id, tenant_id, device_hash)
);

comment on table public.mobile_trusted_devices is
  'Phones on which a person entered an email code today; they skip the code until trusted_until (next midnight Africa/Kampala). Service role only.';

create index if not exists mobile_trusted_devices_lookup
  on public.mobile_trusted_devices (profile_id, tenant_id, device_hash)
  where revoked_at is null;

alter table public.mobile_trusted_devices enable row level security;
revoke all on public.mobile_trusted_devices from anon, authenticated;
grant select, insert, update on public.mobile_trusted_devices to service_role;
