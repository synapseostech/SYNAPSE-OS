import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { normaliseGrantedScopes } from '@synapse/interop/fhir'
import { supabaseAdmin } from '@synapse/db/admin'
import { isContextError, logHospitalAudit, requireHospitalAdminContext, requireHospitalCapability } from '../../../../../../lib/hospital-admin'
import { generateClientCredentials } from '../../../../../../lib/interop/secrets'

export const dynamic = 'force-dynamic'

const schema = z.object({
  name: z.string().trim().min(2).max(120),
  partnerKind: z.enum(['ugandaemr', 'openmrs', 'insurer', 'dhis2', 'lab', 'other']),
  scopes: z.array(z.string().max(80)).min(1).max(30),
  shareNationalId: z.boolean().default(false),
  rateLimitPerMinute: z.number().int().min(10).max(6000).default(300),
  expiresInDays: z.number().int().min(1).max(730).optional(),
})

/** Issue partner credentials. The secret is returned once and stored only as a hash. */
export async function POST(req: NextRequest) {
  const ctx = await requireHospitalAdminContext()
  if (isContextError(ctx)) return ctx
  const cap = await requireHospitalCapability(ctx, 'settings', 'write')
  if (cap) return cap

  const parsed = schema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  const { granted, refused } = normaliseGrantedScopes(parsed.data.scopes)
  if (refused.length) return NextResponse.json({ error: `Scopes not allowed: ${refused.join(', ')}` }, { status: 400 })

  const creds = generateClientCredentials()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data, error } = await db
    .from('interop_partner_clients')
    .insert({
      tenant_id: ctx.tenantId,
      name: parsed.data.name,
      partner_kind: parsed.data.partnerKind,
      client_id: creds.clientId,
      secret_hash: creds.secretHash,
      secret_hint: creds.hint,
      scopes: granted,
      share_national_id: parsed.data.shareNationalId,
      rate_limit_per_minute: parsed.data.rateLimitPerMinute,
      expires_at: parsed.data.expiresInDays ? new Date(Date.now() + parsed.data.expiresInDays * 86_400_000).toISOString() : null,
      created_by: ctx.userId,
    })
    .select('id, name, partner_kind, client_id, secret_hint, scopes, share_national_id, rate_limit_per_minute, is_active, expires_at, created_at')
    .single()
  if (error || !data) return NextResponse.json({ error: 'Could not create the client' }, { status: 500 })

  await logHospitalAudit({
    ctx, action: 'INSERT', tableName: 'interop_partner_clients', recordId: data.id,
    newValue: { name: data.name, partner_kind: data.partner_kind, client_id: data.client_id, scopes: granted, share_national_id: data.share_national_id },
  })
  return NextResponse.json({ client: data, clientSecret: creds.secret }, { status: 201, headers: { 'Cache-Control': 'no-store' } })
}
