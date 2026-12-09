import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { dbError, isContextError, programmeAccess, todayIso } from '../../../../lib/programmes/access'
import { appointmentState } from '../../../../lib/programmes/hiv'
import { isHospitalModuleActive } from '../../../../lib/hospital-shared'

export const dynamic = 'force-dynamic'

/**
 * The community desk: CHWs, live tracing tasks (with the client's phone and
 * area, which tracing needs), recent visits, and HIV clients who are late
 * for an appointment but have no tracing task yet.
 */
export async function GET() {
  const ctx = await programmeAccess('community_health', { module: 'community', resource: 'tracing', action: 'read' })
  if (isContextError(ctx)) return ctx
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const [chws, tasks, visits] = await Promise.all([
    db
      .from('community_health_workers')
      .select('id, chw_code, full_name, phone, coverage_area, training_level, is_active')
      .eq('tenant_id', ctx.tenantId)
      .or('is_deleted.is.null,is_deleted.eq.false')
      .order('full_name')
      .limit(300),
    db
      .from('programme_tracing_tasks')
      .select('id, patient_id, reason, chw_id, status, due_on, note, attempts, last_attempt_on, outcome, outcome_on, created_at, patients(full_name, mrn, phone, village, district)')
      .eq('tenant_id', ctx.tenantId)
      .in('status', ['open', 'assigned'])
      .order('created_at', { ascending: true })
      .limit(500),
    db
      .from('chw_visits')
      .select('id, chw_id, patient_id, visit_date, visit_type, outcome, village, findings, referral_needed, tracing_task_id, patients(full_name, mrn)')
      .eq('tenant_id', ctx.tenantId)
      .order('visit_date', { ascending: false })
      .limit(100),
  ])
  if (chws.error) return dbError(chws.error)
  if (tasks.error) return dbError(tasks.error)
  if (visits.error) return dbError(visits.error)

  // Suggestions only when the facility runs the HIV programme.
  let suggestions: Array<Record<string, unknown>> = []
  if (await isHospitalModuleActive(ctx.hospitalId, 'hiv_art')) {
    const today = todayIso()
    const { data: late } = await db
      .from('hiv_enrolments')
      .select('patient_id, next_appointment, art_number, patients(full_name, mrn, phone, village)')
      .eq('tenant_id', ctx.tenantId)
      .eq('status', 'on_art')
      .lt('next_appointment', today)
      .order('next_appointment', { ascending: true })
      .limit(300)
    const traced = new Set(((tasks.data ?? []) as Array<{ patient_id: string; reason: string }>).filter((t) => t.reason === 'missed_art_appointment' || t.reason === 'art_interruption').map((t) => t.patient_id))
    suggestions = ((late ?? []) as Array<{ patient_id: string; next_appointment: string; art_number: string | null; patients: Record<string, unknown> | null }>)
      .filter((e) => !traced.has(e.patient_id))
      .map((e) => {
        const a = appointmentState(e.next_appointment, today)
        return {
          patientId: e.patient_id,
          name: e.patients?.full_name ?? null,
          mrn: e.patients?.mrn ?? null,
          artNumber: e.art_number,
          missedOn: e.next_appointment,
          daysLate: a.daysLate,
          reason: a.state === 'late' ? 'missed_art_appointment' : 'art_interruption',
        }
      })
  }

  return NextResponse.json({ chws: chws.data ?? [], tasks: tasks.data ?? [], visits: visits.data ?? [], suggestions })
}
