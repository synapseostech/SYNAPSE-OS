/**
 * Once-a-day email code on the APK.
 *
 * A correct email code trusts that phone, for that person in that facility,
 * until the next midnight in Kampala. Signing in again on the same phone the
 * same day needs only the password. The code is asked again on a new phone,
 * on a new day, in another facility, or after the password changes.
 *
 * The phone sends a random 256-bit secret it keeps in SecureStore
 * (`deviceSecret`). Only its SHA-256 is stored. The secret proves nothing on
 * its own: the password is always checked first, and every account-state gate
 * of the normal sign-in runs before trust is consulted.
 *
 * Trust is also bound to the password itself: each row keeps a fingerprint of
 * the password hash it was granted under. Any route that changes the password
 * changes the hash, which ends the trust, even a route that forgets to set
 * `password_changed_at`.
 */
import { createHash } from 'node:crypto'

/** Kampala has no daylight saving: UTC+3 all year. */
const KAMPALA_OFFSET_MS = 3 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

/** base64url of 32 bytes is 43 characters; allow standard base64 and padding too. */
const DEVICE_SECRET = /^[A-Za-z0-9_\-+/]{43,88}={0,2}$/

export const TRUSTED_DEVICES_TABLE = 'mobile_trusted_devices'

/** The next 00:00 in Africa/Kampala strictly after `now`. */
export function nextKampalaMidnight(now: Date): Date {
  const localMs = now.getTime() + KAMPALA_OFFSET_MS
  const nextLocalMidnight = Math.floor(localMs / DAY_MS) * DAY_MS + DAY_MS
  return new Date(nextLocalMidnight - KAMPALA_OFFSET_MS)
}

/** SHA-256 hex of a well-formed device secret; null for anything else. */
export function hashDeviceSecret(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const secret = value.trim()
  if (!DEVICE_SECRET.test(secret)) return null
  return createHash('sha256').update(secret, 'utf8').digest('hex')
}

/**
 * Fingerprint of the stored password hash at the moment trust was granted.
 * Domain-separated SHA-256 of the hash (never of the password), so the row
 * reveals nothing usable about the credential.
 */
export function passwordFingerprint(passwordHash: unknown): string | null {
  if (typeof passwordHash !== 'string' || passwordHash.length === 0) return null
  return createHash('sha256').update(`synapse.mobile-trust.v1:${passwordHash}`, 'utf8').digest('hex')
}

export type TrustedDeviceRow = {
  id: string
  trusted_at: string
  trusted_until: string
  revoked_at: string | null
  password_fingerprint: string | null
}

/**
 * Whether a stored row lets this sign-in skip the code. Fails closed on any
 * missing or unparseable date.
 */
export function isTrustCurrent(
  row: TrustedDeviceRow | null | undefined,
  now: Date,
  passwordChangedAt: string | null | undefined,
  currentPasswordFingerprint: string | null,
): boolean {
  if (!row || row.revoked_at) return false
  // Granted under a different password hash (or either side unknown): ask.
  if (!row.password_fingerprint || !currentPasswordFingerprint) return false
  if (row.password_fingerprint !== currentPasswordFingerprint) return false
  const until = Date.parse(row.trusted_until)
  const since = Date.parse(row.trusted_at)
  if (!Number.isFinite(until) || !Number.isFinite(since)) return false
  if (until <= now.getTime()) return false
  // Trust given before a password change does not survive it — whichever
  // portal or route changed the password.
  if (passwordChangedAt) {
    const changed = Date.parse(passwordChangedAt)
    if (!Number.isFinite(changed) || changed >= since) return false
  }
  return true
}

type Db = {
  from: (table: string) => any
}

export async function findCurrentTrust(
  db: Db,
  params: {
    profileId: string
    tenantId: string
    deviceHash: string
    now: Date
    passwordChangedAt: string | null
    passwordFingerprint: string | null
  },
): Promise<TrustedDeviceRow | null> {
  const { data, error } = await db
    .from(TRUSTED_DEVICES_TABLE)
    .select('id, trusted_at, trusted_until, revoked_at, password_fingerprint')
    .eq('profile_id', params.profileId)
    .eq('tenant_id', params.tenantId)
    .eq('device_hash', params.deviceHash)
    .maybeSingle()
  // A missing table (migration not applied yet) or any read error means the
  // code is asked, exactly as before this change.
  if (error || !data) return null
  const row = data as TrustedDeviceRow
  return isTrustCurrent(row, params.now, params.passwordChangedAt, params.passwordFingerprint) ? row : null
}

export async function recordTrustUse(db: Db, row: TrustedDeviceRow, now: Date): Promise<void> {
  const { data } = await db
    .from(TRUSTED_DEVICES_TABLE)
    .select('use_count')
    .eq('id', row.id)
    .maybeSingle()
  await db
    .from(TRUSTED_DEVICES_TABLE)
    .update({ last_used_at: now.toISOString(), use_count: Number(data?.use_count ?? 0) + 1 })
    .eq('id', row.id)
}

/** Called after a correct email code: trust this phone until the next Kampala midnight. */
export async function trustDevice(
  db: Db,
  params: {
    profileId: string
    tenantId: string
    deviceHash: string
    now: Date
    userAgent: string | null
    passwordFingerprint: string | null
  },
): Promise<void> {
  // No fingerprint (no password on the account): never trust, always ask.
  if (!params.passwordFingerprint) return
  const { error } = await db.from(TRUSTED_DEVICES_TABLE).upsert(
    {
      profile_id: params.profileId,
      tenant_id: params.tenantId,
      device_hash: params.deviceHash,
      password_fingerprint: params.passwordFingerprint,
      trusted_at: params.now.toISOString(),
      trusted_until: nextKampalaMidnight(params.now).toISOString(),
      user_agent: params.userAgent ? params.userAgent.slice(0, 300) : null,
      revoked_at: null,
      revoked_reason: null,
      use_count: 0,
      last_used_at: null,
    },
    { onConflict: 'profile_id,tenant_id,device_hash' },
  )
  if (error) {
    // Sign-in already succeeded; the only cost is a code next time.
    console.error('[auth/mobile] could not record trusted device', { code: error.code })
  }
}
