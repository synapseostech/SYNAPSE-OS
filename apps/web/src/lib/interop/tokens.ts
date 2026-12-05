import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'

/**
 * Short-lived bearer tokens for partner clients (OAuth 2.0 client_credentials,
 * SMART Backend Services style). HS256 with INTEROP_TOKEN_SECRET; the token
 * carries the tenant and the granted scopes, and the client row is re-checked
 * on every request so revocation is immediate.
 */

export const TOKEN_TTL_SECONDS = 900
export const TOKEN_AUDIENCE = 'synapse-fhir'

export type PartnerTokenClaims = {
  iss: string
  aud: string
  sub: string // client_id
  cid: string // interop_partner_clients.id
  tid: string // tenant id
  scope: string
  iat: number
  exp: number
  jti: string
}

function b64(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj)).toString('base64url')
}

export function tokenSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const s = env.INTEROP_TOKEN_SECRET
  return s && s.length >= 32 ? s : null
}

export function signPartnerToken(
  input: { clientId: string; clientRowId: string; tenantId: string; scopes: string[] },
  secret: string,
  now = Date.now(),
): { token: string; claims: PartnerTokenClaims } {
  const iat = Math.floor(now / 1000)
  const claims: PartnerTokenClaims = {
    iss: 'https://synapseos.tech/fhir',
    aud: TOKEN_AUDIENCE,
    sub: input.clientId,
    cid: input.clientRowId,
    tid: input.tenantId,
    scope: input.scopes.join(' '),
    iat,
    exp: iat + TOKEN_TTL_SECONDS,
    jti: randomUUID(),
  }
  const head = b64({ alg: 'HS256', typ: 'JWT' })
  const body = b64(claims)
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')
  return { token: `${head}.${body}.${sig}`, claims }
}

export function verifyPartnerToken(token: string, secret: string, now = Date.now()): PartnerTokenClaims | null {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const [head, body, sig] = parts as [string, string, string]
  let header: { alg?: string }
  try {
    header = JSON.parse(Buffer.from(head, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (header.alg !== 'HS256') return null
  const expected = createHmac('sha256', secret).update(`${head}.${body}`).digest()
  const given = Buffer.from(sig, 'base64url')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  let claims: PartnerTokenClaims
  try {
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (claims.aud !== TOKEN_AUDIENCE || typeof claims.exp !== 'number' || claims.exp * 1000 <= now) return null
  if (!claims.tid || !claims.cid || !claims.sub) return null
  return claims
}
