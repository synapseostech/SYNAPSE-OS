import { parseScopes, type ParsedScope } from '@synapse/interop/fhir'
import { safeEqualHex, sha256Hex } from './secrets'
import { tokenSecret, verifyPartnerToken } from './tokens'

/**
 * Who is calling the FHIR API, for which facility, with which scopes.
 *
 *   Authorization: Bearer <token from /fhir/auth/token>   partner (preferred)
 *   Authorization: Basic base64(client_id:client_secret)  partner API key
 *   no Authorization, Synapse session cookie               staff, read-only
 *
 * The tenant always comes from the credential, never from the request.
 */

export type FhirCaller = {
  kind: 'partner' | 'staff'
  tenantId: string
  partnerClientId: string | null
  clientId: string | null
  partnerKind: string | null
  actorProfileId: string | null
  scopes: ParsedScope[]
  shareNationalId: boolean
  rateKey: string
  perMinute: number
}

export type FhirAuthFailure = { status: 401 | 403 | 503; code: string; message: string; tenantId?: string | null; partnerClientId?: string | null }

/** Roles that may read clinical FHIR resources with their own session. */
export const STAFF_FHIR_ROLES = new Set([
  'admin', 'hospital_admin', 'doctor', 'clinician', 'clinical_officer', 'medical_officer', 'nurse', 'midwife',
  'lab_technician', 'lab_scientist', 'lab_admin', 'pharmacist',
])

const CLIENT_COLUMNS = 'id, tenant_id, client_id, secret_hash, scopes, share_national_id, rate_limit_per_minute, is_active, expires_at, revoked_at, partner_kind'

type ClientRow = {
  id: string
  tenant_id: string
  client_id: string
  secret_hash: string
  scopes: string[] | null
  share_national_id: boolean | null
  rate_limit_per_minute: number | null
  is_active: boolean
  expires_at: string | null
  revoked_at: string | null
  partner_kind: string | null
}

function usable(row: ClientRow | null, now: number): row is ClientRow {
  if (!row || !row.is_active || row.revoked_at) return false
  if (row.expires_at && new Date(row.expires_at).getTime() <= now) return false
  return true
}

function partnerCaller(row: ClientRow, scopes: string[]): FhirCaller {
  return {
    kind: 'partner',
    tenantId: row.tenant_id,
    partnerClientId: row.id,
    clientId: row.client_id,
    partnerKind: row.partner_kind,
    actorProfileId: null,
    scopes: parseScopes(scopes).filter((s) => s.context === 'system'),
    shareNationalId: !!row.share_national_id,
    rateKey: `client:${row.id}`,
    perMinute: row.rate_limit_per_minute ?? 300,
  }
}

export function parseBasic(header: string): { clientId: string; secret: string } | null {
  try {
    const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8')
    const i = decoded.indexOf(':')
    if (i <= 0) return null
    return { clientId: decodeURIComponent(decoded.slice(0, i)), secret: decodeURIComponent(decoded.slice(i + 1)) }
  } catch {
    return null
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function verifyClientSecret(db: any, clientId: string, secret: string, now = Date.now()): Promise<ClientRow | null> {
  if (!/^syn_[a-z0-9]{24}$/.test(clientId) || secret.length < 16 || secret.length > 200) return null
  const { data } = await db.from('interop_partner_clients').select(CLIENT_COLUMNS).eq('client_id', clientId).maybeSingle()
  const row = data as ClientRow | null
  if (!usable(row, now)) return null
  return safeEqualHex(sha256Hex(secret), row.secret_hash) ? row : null
}

export async function authenticateFhir(
  req: { headers: Headers },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  loadStaff: () => Promise<{ id: string; role?: string; tenantId?: string | null } | null>,
  now = Date.now(),
): Promise<FhirCaller | FhirAuthFailure> {
  const header = req.headers.get('authorization') ?? ''

  if (/^bearer\s+/i.test(header)) {
    const secret = tokenSecret()
    if (!secret) return { status: 503, code: 'TOKEN_SIGNING_NOT_CONFIGURED', message: 'Partner tokens are not configured on this server' }
    const claims = verifyPartnerToken(header.replace(/^bearer\s+/i, '').trim(), secret, now)
    if (!claims) return { status: 401, code: 'INVALID_TOKEN', message: 'Bearer token is invalid or expired' }
    const { data } = await db.from('interop_partner_clients').select(CLIENT_COLUMNS).eq('id', claims.cid).eq('tenant_id', claims.tid).maybeSingle()
    const row = data as ClientRow | null
    if (!usable(row, now) || row.client_id !== claims.sub) {
      return { status: 401, code: 'CLIENT_REVOKED', message: 'The partner client is no longer active', tenantId: claims.tid }
    }
    // A token can only carry scopes the client still holds.
    const current = new Set(row.scopes ?? [])
    return partnerCaller(row, claims.scope.split(/\s+/).filter((s) => current.has(s)))
  }

  if (/^basic\s+/i.test(header)) {
    const creds = parseBasic(header)
    if (!creds) return { status: 401, code: 'INVALID_CREDENTIALS', message: 'Malformed Basic credentials' }
    const row = await verifyClientSecret(db, creds.clientId, creds.secret, now)
    if (!row) return { status: 401, code: 'INVALID_CREDENTIALS', message: 'Unknown client or wrong secret' }
    return partnerCaller(row, row.scopes ?? [])
  }

  if (header) return { status: 401, code: 'UNSUPPORTED_AUTH', message: 'Use a Bearer token or Basic client credentials' }

  const staff = await loadStaff()
  if (!staff) return { status: 401, code: 'LOGIN_REQUIRED', message: 'Authentication required' }
  if (!staff.tenantId) return { status: 403, code: 'NO_TENANT', message: 'Tenant context required' }
  if (!STAFF_FHIR_ROLES.has(String(staff.role ?? ''))) {
    return { status: 403, code: 'ROLE_FORBIDDEN', message: 'Your role cannot read clinical records over FHIR', tenantId: staff.tenantId }
  }
  return {
    kind: 'staff',
    tenantId: staff.tenantId,
    partnerClientId: null,
    clientId: null,
    partnerKind: null,
    actorProfileId: staff.id,
    scopes: parseScopes('user/*.read'),
    shareNationalId: false,
    rateKey: `staff:${staff.id}`,
    perMinute: 120,
  }
}

export function isAuthFailure(v: FhirCaller | FhirAuthFailure): v is FhirAuthFailure {
  return 'status' in v
}
