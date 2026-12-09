import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { supabaseAdmin } from '@synapse/db/admin'
import { logHospitalAudit } from '../../../../../../lib/hospital-shared'
import { dbError, invalid, isContextError, programmeAccess, readJson } from '../../../../../../lib/programmes/access'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const patchSchema = z.object({ isActive: z.boolean() }).strict()

/** Deactivate (or reactivate) a CHW. Their visits stay on record. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await programmeAccess('community_health', { module: 'community', resource: 'chw', action: 'manage' })
  if (isContextError(ctx)) return ctx
  const { id } = await params
  if (!UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const parsed = patchSchema.safeParse(await readJson(req))
  if (!parsed.success) return invalid(parsed.error)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data, error } = await db
    .from('community_health_workers')
    .update({ is_active: parsed.data.isActive, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('tenant_id', ctx.tenantId)
    .select('id')
    .maybeSingle()
  if (error) return dbError(error)
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  await logHospitalAudit({ ctx, action: parsed.data.isActive ? 'CHW_REACTIVATED' : 'CHW_DEACTIVATED', tableName: 'community_health_workers', recordId: id })
  return NextResponse.json({ ok: true })
}
