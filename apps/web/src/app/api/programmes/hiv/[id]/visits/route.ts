import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { logHospitalAudit } from '../../../../../../lib/hospital-shared'
import { dbError, invalid, isContextError, programmeAccess, readJson } from '../../../../../../lib/programmes/access'
import { artVisitSchema } from '../../../../../../lib/programmes/hiv'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Record an ART visit. The database keeps the enrolment current (regimen,
 * next appointment, back on ART after an interruption) in the same insert.
 * A live missed-appointment tracing task for the client is closed as
 * "back in care".
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await programmeAccess('hiv_art', { module: 'hiv', resource: 'care', action: 'write' })
  if (isContextError(ctx)) return ctx
  const { id } = await params
  if (!UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const parsed = artVisitSchema.safeParse(await readJson(req))
  if (!parsed.success) return invalid(parsed.error)
  const v = parsed.data

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data: enrolment, error: readError } = await db
    .from('hiv_enrolments')
    .select('id, patient_id, status, regimen')
    .eq('id', id)
    .eq('tenant_id', ctx.tenantId)
    .maybeSingle()
  if (readError) return dbError(readError)
  if (!enrolment) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (enrolment.status === 'died' || enrolment.status === 'transferred_out') {
    return NextResponse.json({ error: `This client is recorded as ${enrolment.status === 'died' ? 'having died' : 'transferred out'}.` }, { status: 409 })
  }
  if (enrolment.regimen && v.regimen !== enrolment.regimen && !v.regimenChangeReason) {
    return NextResponse.json({ error: 'Give the reason for changing the regimen.', field: 'regimenChangeReason' }, { status: 400 })
  }

  const { data, error } = await db
    .from('hiv_art_visits')
    .insert({
      tenant_id: ctx.tenantId,
      enrolment_id: id,
      patient_id: enrolment.patient_id,
      visit_date: v.visitDate,
      weight_kg: v.weightKg ?? null,
      who_stage: v.whoStage ?? null,
      tb_screen: v.tbScreen,
      adherence_percent: v.adherencePercent ?? null,
      regimen: v.regimen,
      regimen_change_reason: v.regimenChangeReason ?? null,
      days_dispensed: v.daysDispensed,
      next_appointment: v.nextAppointment,
      side_effects: v.sideEffects ?? null,
      notes: v.notes ?? null,
      recorded_by: ctx.userId,
    })
    .select('id')
    .single()
  if (error) return dbError(error)

  // The client came back: close live tracing for a missed appointment or interruption.
  await db
    .from('programme_tracing_tasks')
    .update({ outcome: 'returned_to_care', outcome_on: v.visitDate, outcome_note: 'Seen at the ART clinic', updated_by: ctx.userId })
    .eq('tenant_id', ctx.tenantId)
    .eq('patient_id', enrolment.patient_id)
    .in('reason', ['missed_art_appointment', 'art_interruption'])
    .in('status', ['open', 'assigned'])

  await logHospitalAudit({ ctx, action: 'HIV_ART_VISIT', tableName: 'hiv_art_visits', recordId: data.id, newValue: { enrolment_id: id, regimen: v.regimen, days: v.daysDispensed } })
  return NextResponse.json({ id: data.id }, { status: 201 })
}
