import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { logHospitalAudit } from '../../../../../../lib/hospital-shared'
import { dbError, invalid, isContextError, programmeAccess, readJson } from '../../../../../../lib/programmes/access'
import { riskReviewSchema } from '../../../../../../lib/programmes/mental-health'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * A clinician records what was done about a self-harm risk alert. Choosing
 * community follow-up also opens a tracing task for the facility's CHWs.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await programmeAccess('mental_health', { module: 'mental_health', resource: 'risk', action: 'review' })
  if (isContextError(ctx)) return ctx
  const { id } = await params
  if (!UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const parsed = riskReviewSchema.safeParse(await readJson(req))
  if (!parsed.success) return invalid(parsed.error)
  const v = parsed.data

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data, error } = await db
    .from('mental_health_risk_alerts')
    .update({ status: 'reviewed', action: v.action, note: v.note, reviewed_by: ctx.userId, reviewed_at: new Date().toISOString() })
    .eq('id', id)
    .eq('tenant_id', ctx.tenantId)
    .eq('status', 'open')
    .select('id, patient_id')
    .maybeSingle()
  if (error) return dbError(error)
  if (!data) return NextResponse.json({ error: 'This alert is already reviewed, or was not found.' }, { status: 409 })

  if (v.action === 'community_follow_up') {
    const { error: taskError } = await db.from('programme_tracing_tasks').insert({
      tenant_id: ctx.tenantId,
      patient_id: data.patient_id,
      reason: 'mental_health_risk',
      note: 'Check on the client after a self-harm risk screen. Clinic note: ' + v.note.slice(0, 800),
      created_by: ctx.userId,
    })
    if (taskError && taskError.code !== '23505') console.error('[programmes] could not open MH tracing task', taskError.code)
  }

  await logHospitalAudit({ ctx, action: 'MENTAL_HEALTH_RISK_REVIEWED', tableName: 'mental_health_risk_alerts', recordId: id, newValue: { action: v.action } })
  return NextResponse.json({ ok: true })
}
