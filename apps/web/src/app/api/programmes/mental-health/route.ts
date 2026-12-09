import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { requireTenantPatient } from '../../../../lib/hospital-dept'
import { logHospitalAudit } from '../../../../lib/hospital-shared'
import { dbError, invalid, isContextError, programmeAccess, readJson } from '../../../../lib/programmes/access'
import { assessmentSchema, scoreAssessment, suggestedAction } from '../../../../lib/programmes/mental-health'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Open self-harm risk alerts (oldest first: they are the work) and recent
 * screens. With ?patientId= it is that client's screening history instead.
 */
export async function GET(req: NextRequest) {
  const ctx = await programmeAccess('mental_health', { module: 'mental_health', resource: 'assessment', action: 'read' })
  if (isContextError(ctx)) return ctx
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const patientId = req.nextUrl.searchParams.get('patientId')

  if (patientId) {
    if (!UUID.test(patientId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const { data, error } = await db
      .from('mental_health_assessments')
      .select('id, instrument, answers, total, band, self_harm_risk, assessed_on, notes, mental_health_risk_alerts(status, action, note, reviewed_at)')
      .eq('tenant_id', ctx.tenantId)
      .eq('patient_id', patientId)
      .order('assessed_on', { ascending: false })
      .limit(100)
    if (error) return dbError(error)
    await logHospitalAudit({ ctx, action: 'MENTAL_HEALTH_HISTORY_VIEWED', tableName: 'mental_health_assessments', recordId: patientId })
    return NextResponse.json({ history: data ?? [] })
  }

  const [alerts, recent] = await Promise.all([
    db
      .from('mental_health_risk_alerts')
      .select('id, patient_id, created_at, assessment_id, patients(full_name, mrn, phone), mental_health_assessments(total, band, assessed_on)')
      .eq('tenant_id', ctx.tenantId)
      .eq('status', 'open')
      .order('created_at', { ascending: true })
      .limit(200),
    db
      .from('mental_health_assessments')
      .select('id, patient_id, instrument, total, band, self_harm_risk, assessed_on, patients(full_name, mrn)')
      .eq('tenant_id', ctx.tenantId)
      .order('created_at', { ascending: false })
      .limit(100),
  ])
  if (alerts.error) return dbError(alerts.error)
  if (recent.error) return dbError(recent.error)
  return NextResponse.json({ openAlerts: alerts.data ?? [], recent: recent.data ?? [] })
}

/** Record a PHQ-9 or GAD-7. The database computes the score; a self-harm answer opens an alert. */
export async function POST(req: NextRequest) {
  const ctx = await programmeAccess('mental_health', { module: 'mental_health', resource: 'assessment', action: 'write' })
  if (isContextError(ctx)) return ctx
  const parsed = assessmentSchema.safeParse(await readJson(req))
  if (!parsed.success) return invalid(parsed.error)
  const v = parsed.data
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const missing = await requireTenantPatient(db, ctx.tenantId, v.patientId)
  if (missing) return missing

  const { data, error } = await db
    .from('mental_health_assessments')
    .insert({
      tenant_id: ctx.tenantId,
      patient_id: v.patientId,
      instrument: v.instrument,
      answers: v.answers,
      // Placeholders: the database trigger replaces total and band.
      total: 0,
      band: 'pending',
      assessed_on: v.assessedOn,
      notes: v.notes ?? null,
      assessed_by: ctx.userId,
    })
    .select('id, total, band, self_harm_risk')
    .single()
  if (error) return dbError(error)

  const scored = scoreAssessment(v.instrument, v.answers)
  await logHospitalAudit({ ctx, action: 'MENTAL_HEALTH_SCREEN', tableName: 'mental_health_assessments', recordId: data.id, newValue: { instrument: v.instrument, band: data.band, risk: data.self_harm_risk } })
  return NextResponse.json(
    {
      id: data.id,
      total: data.total,
      band: data.band,
      bandLabel: scored.bandLabel,
      selfHarmRisk: data.self_harm_risk,
      suggestedAction: suggestedAction(v.instrument, { ...scored, total: data.total, selfHarmRisk: data.self_harm_risk }),
    },
    { status: 201 },
  )
}
