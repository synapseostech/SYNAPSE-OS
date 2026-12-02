import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { supabaseAdmin } from '@synapse/db/admin'
import { isContextError, logHospitalAudit, requireHospitalAdminContext, requireHospitalCapability } from '../../../../../../lib/hospital-admin'
import { isIntegrationSystem, publicView, saveConnection } from '../../../../../../lib/interop/connections'

export const dynamic = 'force-dynamic'

const schema = z.object({
  system: z.string().refine(isIntegrationSystem, 'unknown system'),
  instanceKey: z.string().regex(/^[a-z0-9_-]{1,40}$/).default('default'),
  displayName: z.string().max(120).optional(),
  mode: z.enum(['disabled', 'sandbox', 'live']),
  config: z.record(z.string(), z.string().max(300)).default({}),
  secrets: z.record(z.string(), z.string().max(4000).nullable()).default({}),
})

export async function PUT(req: NextRequest) {
  const ctx = await requireHospitalAdminContext()
  if (isContextError(ctx)) return ctx
  const cap = await requireHospitalCapability(ctx, 'settings', 'write')
  if (cap) return cap

  const parsed = schema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  const input = { ...parsed.data, system: parsed.data.system as "dhis2" | "nira" | "cphl" | "insurer" | "efris" }
  if (input.system !== 'insurer' && input.instanceKey !== 'default') {
    return NextResponse.json({ error: 'Only insurers can have more than one connection' }, { status: 400 })
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const saved = await saveConnection(db, ctx.tenantId, ctx.userId, input)
  if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: saved.status })

  // Audit says what changed, never the secret values.
  await logHospitalAudit({
    ctx,
    action: 'UPDATE',
    tableName: 'interop_tenant_connections',
    recordId: saved.row.id,
    newValue: { system: input.system, instance_key: input.instanceKey, mode: input.mode, config_keys: Object.keys(input.config), secrets_changed: saved.changedSecrets },
  })
  return NextResponse.json({ connection: publicView(saved.row) })
}
