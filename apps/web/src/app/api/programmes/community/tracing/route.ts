import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { requireTenantPatient } from '../../../../../lib/hospital-dept'
import { logHospitalAudit } from '../../../../../lib/hospital-shared'
import { dbError, invalid, isContextError, programmeAccess, readJson } from '../../../../../lib/programmes/access'
import { tracingTaskSchema } from '../../../../../lib/programmes/community'

export const dynamic = 'force-dynamic'

/** Open a tracing task, optionally assigned to a CHW straight away. */
export async function POST(req: NextRequest) {
  const ctx = await programmeAccess('community_health', { module: 'community', resource: 'tracing', action: 'write' })
  if (isContextError(ctx)) return ctx
  const parsed = tracingTaskSchema.safeParse(await readJson(req))
  if (!parsed.success) return invalid(parsed.error)
  const v = parsed.data
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const missing = await requireTenantPatient(db, ctx.tenantId, v.patientId)
  if (missing) return missing
  if (v.chwId) {
    const { data: chw } = await db.from('community_health_workers').select('id, is_active').eq('id', v.chwId).eq('tenant_id', ctx.tenantId).maybeSingle()
    if (!chw?.is_active) return NextResponse.json({ error: 'Choose an active CHW from this facility.', field: 'chwId' }, { status: 400 })
  }

  const { data, error } = await db
    .from('programme_tracing_tasks')
    .insert({
      tenant_id: ctx.tenantId,
      patient_id: v.patientId,
      reason: v.reason,
      chw_id: v.chwId ?? null,
      status: v.chwId ? 'assigned' : 'open',
      due_on: v.dueOn ?? null,
      note: v.note ?? null,
      created_by: ctx.userId,
    })
    .select('id')
    .single()
  if (error) return dbError(error, 'This client already has a live tracing task for this reason.')

  await logHospitalAudit({ ctx, action: 'TRACING_OPENED', tableName: 'programme_tracing_tasks', recordId: data.id, newValue: { reason: v.reason } })
  return NextResponse.json({ id: data.id }, { status: 201 })
}
