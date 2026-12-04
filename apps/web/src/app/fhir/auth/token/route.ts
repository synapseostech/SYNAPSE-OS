import { NextRequest, NextResponse } from 'next/server'
import { intersectScopes } from '@synapse/interop/fhir'
import { supabaseAdmin } from '@synapse/db/admin'
import { parseBasic, verifyClientSecret } from '../../../../lib/interop/fhir-auth'
import { signPartnerToken, tokenSecret, TOKEN_TTL_SECONDS } from '../../../../lib/interop/tokens'
import { interopRateLimit } from '../../../../lib/interop/rate-limit'
import { clientIp, recordExchange } from '../../../../lib/interop/audit'

export const dynamic = 'force-dynamic'

/**
 * OAuth 2.0 token endpoint, client_credentials grant (RFC 6749 §4.4),
 * client_secret_basic or client_secret_post. Errors follow RFC 6749 §5.2.
 */

function oauthError(error: string, description: string, status = 400) {
  return NextResponse.json({ error, error_description: description }, { status, headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } })
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now()
  const ip = clientIp(req)
  const ipLimit = await interopRateLimit(`token-ip:${ip ?? 'unknown'}`, 30)
  if (!ipLimit.success) return oauthError('slow_down', 'Too many token requests', 429)

  const secret = tokenSecret()
  if (!secret) return oauthError('temporarily_unavailable', 'Token signing is not configured', 503)

  const form = new URLSearchParams(await req.text().then((t) => t.slice(0, 4000)))
  if (form.get('grant_type') !== 'client_credentials') return oauthError('unsupported_grant_type', 'Only client_credentials is supported')

  const auth = req.headers.get('authorization') ?? ''
  const basic = /^basic\s+/i.test(auth) ? parseBasic(auth) : null
  const clientId = basic?.clientId ?? form.get('client_id') ?? ''
  const clientSecret = basic?.secret ?? form.get('client_secret') ?? ''

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const row = clientId && clientSecret ? await verifyClientSecret(db, clientId, clientSecret) : null
  if (!row) {
    await recordExchange(db, { tenantId: null, direction: 'inbound', system: 'fhir', operation: 'token', outcome: 'denied', httpStatus: 401, errorCode: 'INVALID_CLIENT', ip, startedAt })
    return oauthError('invalid_client', 'Client authentication failed', 401)
  }

  const scopes = intersectScopes(form.get('scope'), row.scopes ?? [])
  if (!scopes.length) return oauthError('invalid_scope', 'None of the requested scopes is granted to this client')

  const { token } = signPartnerToken({ clientId: row.client_id, clientRowId: row.id, tenantId: row.tenant_id, scopes }, secret)
  await db.from('interop_partner_clients').update({ last_used_at: new Date().toISOString() }).eq('id', row.id)
  await recordExchange(db, { tenantId: row.tenant_id, partnerClientId: row.id, direction: 'inbound', system: 'fhir', operation: 'token', outcome: 'ok', httpStatus: 200, ip, startedAt })
  return NextResponse.json(
    { access_token: token, token_type: 'Bearer', expires_in: TOKEN_TTL_SECONDS, scope: scopes.join(' ') },
    { headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } },
  )
}
