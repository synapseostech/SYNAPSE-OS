import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { requireTenantPatient } from '../../../../../lib/hospital-dept'
import { logHospitalAudit } from '../../../../../lib/hospital-shared'
import { dbError, invalid, isContextError, programmeAccess, readJson } from '../../../../../lib/programmes/access'
import { visitSchema } from '../../../../../lib/programmes/community'

export const dynamic = 'force-dynamic'

/** Record a CHW visit. On a tracing task it counts as an attempt (database trigger). */
export async function POST(req: NextRequest) {
  const ctx = await programmeAccess('community_health', { module: 'community', resource: 'tracing', action: 'write' })
  if (isContextError(ctx)) return ctx
  const parsed = visitSchema.safeParse(await readJson(req))
  if (!parsed.success) return invalid(parsed.error)
  const v = parsed.data
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any

  const { data: chw } = await db.from('community_health_workers').select('id, is_active').eq('id', v.chwId).eq('tenant_id', ctx.tenantId).maybeSingle()
  if (!chw?.is_active) return NextResponse.json({ error: 'Choose an active CHW from this facility.', field: 'chwId' }, { status: 400 })
  if (v.patientId) {
    const missing = await requireTenantPatient(db, ctx.tenantId, v.patientId)
    if (missing) return missing
  }
  if (v.tracingTaskId) {
    const { data: task } = await db
      .from('programme_tracing_tasks')
      .select('id, patient_id, status')
      .eq('id', v.tracingTaskId)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle()
    if (!task || task.patient_id !== v.patientId) return NextResponse.json({ error: 'That tracing task is not for this client.', field: 'tracingTaskId' }, { status: 400 })
    if (!['open', 'assigned'].includes(task.status)) return NextResponse.json({ error: 'That tracing task is already closed.' }, { status: 409 })
  }

  const { data, error } = await db
    .from('chw_visits')
    .insert({
      tenant_id: ctx.tenantId,
      hospital_id: ctx.hospitalId,
      chw_id: v.chwId,
      patient_id: v.patientId ?? null,
      tracing_task_id: v.tracingTaskId ?? null,
      visit_date: v.visitDate,
      visit_type: v.visitType,
      outcome: v.outcome,
      village: v.area ?? null,
      findings: v.findings ?? null,
      actions_taken: v.actionsTaken ?? null,
      referral_needed: v.outcome === 'referred',
      referral_reason: v.referralReason ?? null,
      follow_up_date: v.followUpDate ?? null,
      vitals: {},
      photos: [],
      metadata: {},
    })
    .select('id')
    .single()
  if (error) return dbError(error)

  await logHospitalAudit({ ctx, action: 'CHW_VISIT', tableName: 'chw_visits', recordId: data.id, newValue: { visit_type: v.visitType, outcome: v.outcome } })
  return NextResponse.json({ id: data.id }, { status: 201 })
}
