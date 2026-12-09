import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { requireTenantPatient } from '../../../../lib/hospital-dept'
import { logHospitalAudit } from '../../../../lib/hospital-shared'
import { dbError, invalid, isContextError, programmeAccess, readJson, todayIso } from '../../../../lib/programmes/access'
import { appointmentState, enrolmentSchema, nextViralLoadDue, REGIMENS, summariseCohort, viralLoadBand, type VlResult } from '../../../../lib/programmes/hiv'

export const dynamic = 'force-dynamic'

const READ = { module: 'hiv', resource: 'care', action: 'read' }
const WRITE = { module: 'hiv', resource: 'care', action: 'write' }
const LIMIT = 2000

type EnrolmentRow = {
  id: string
  patient_id: string
  art_number: string | null
  enrolled_on: string
  art_started_on: string | null
  regimen: string | null
  status: 'pre_art' | 'on_art' | 'stopped' | 'transferred_out' | 'ltfu' | 'died'
  status_date: string | null
  last_visit_on: string | null
  next_appointment: string | null
  patients: { full_name: string | null; mrn: string | null; sex: string | null; dob: string | null } | null
}

/** The facility's HIV cohort: every client with their appointment and viral-load state, and the numbers. */
export async function GET() {
  const ctx = await programmeAccess('hiv_art', READ)
  if (isContextError(ctx)) return ctx
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const [enrolments, loads] = await Promise.all([
    db
      .from('hiv_enrolments')
      .select('id, patient_id, art_number, enrolled_on, art_started_on, regimen, status, status_date, last_visit_on, next_appointment, patients(full_name, mrn, sex, dob)')
      .eq('tenant_id', ctx.tenantId)
      .order('enrolled_on', { ascending: false })
      .limit(LIMIT),
    db
      .from('hiv_viral_loads')
      .select('enrolment_id, sample_date, copies, below_detection')
      .eq('tenant_id', ctx.tenantId)
      .order('sample_date', { ascending: false })
      .limit(LIMIT * 4),
  ])
  if (enrolments.error) return dbError(enrolments.error)
  if (loads.error) return dbError(loads.error)

  const byEnrolment = new Map<string, VlResult[]>()
  for (const v of (loads.data ?? []) as Array<VlResult & { enrolment_id: string }>) {
    const list = byEnrolment.get(v.enrolment_id) ?? []
    list.push(v)
    byEnrolment.set(v.enrolment_id, list)
  }

  const today = todayIso()
  const clients = ((enrolments.data ?? []) as EnrolmentRow[]).map((e) => {
    const results = byEnrolment.get(e.id) ?? []
    const lastWithValue = results.find((r) => viralLoadBand(r.copies, r.below_detection) !== 'pending') ?? null
    const vlDue = e.status === 'on_art' ? nextViralLoadDue(e.art_started_on, results) : null
    const appointment = e.status === 'on_art' ? appointmentState(e.next_appointment, today) : { state: 'none' as const, daysLate: 0 }
    return {
      id: e.id,
      patientId: e.patient_id,
      name: e.patients?.full_name ?? null,
      mrn: e.patients?.mrn ?? null,
      sex: e.patients?.sex ?? null,
      dob: e.patients?.dob ?? null,
      artNumber: e.art_number,
      status: e.status,
      statusDate: e.status_date,
      regimen: e.regimen,
      artStartedOn: e.art_started_on,
      lastVisitOn: e.last_visit_on,
      nextAppointment: e.next_appointment,
      appointment: appointment.state,
      daysLate: appointment.daysLate,
      lastVl: lastWithValue ? { sampleDate: lastWithValue.sample_date, copies: lastWithValue.copies, belowDetection: lastWithValue.below_detection, band: viralLoadBand(lastWithValue.copies, lastWithValue.below_detection) } : null,
      vlPending: results.some((r) => viralLoadBand(r.copies, r.below_detection) === 'pending'),
      vlDue,
      _cohort: { status: e.status, art_started_on: e.art_started_on, next_appointment: e.next_appointment, last_vl: lastWithValue, vl_due: vlDue },
    }
  })

  return NextResponse.json({
    today,
    summary: summariseCohort(clients.map((c) => c._cohort), today),
    clients: clients.map(({ _cohort: _ignored, ...c }) => c),
    regimens: REGIMENS,
    truncated: (enrolments.data ?? []).length >= LIMIT,
  })
}

/** Enrol a client in HIV care, optionally already on ART (a transfer-in or a paper-record backlog). */
export async function POST(req: NextRequest) {
  const ctx = await programmeAccess('hiv_art', WRITE)
  if (isContextError(ctx)) return ctx
  const parsed = enrolmentSchema.safeParse(await readJson(req))
  if (!parsed.success) return invalid(parsed.error)
  const v = parsed.data
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const missing = await requireTenantPatient(db, ctx.tenantId, v.patientId)
  if (missing) return missing

  const { data, error } = await db
    .from('hiv_enrolments')
    .insert({
      tenant_id: ctx.tenantId,
      patient_id: v.patientId,
      art_number: v.artNumber ?? null,
      enrolled_on: v.enrolledOn,
      hiv_confirmed_on: v.hivConfirmedOn ?? null,
      entry_point: v.entryPoint,
      transfer_in_from: v.transferInFrom ?? null,
      who_stage: v.whoStage ?? null,
      baseline_cd4: v.baselineCd4 ?? null,
      art_started_on: v.artStartedOn ?? null,
      regimen: v.regimen ?? null,
      status: v.artStartedOn ? 'on_art' : 'pre_art',
      notes: v.notes ?? null,
      created_by: ctx.userId,
    })
    .select('id')
    .single()
  if (error) return dbError(error, 'This client is already enrolled, or the ART number is taken.')

  await logHospitalAudit({ ctx, action: 'HIV_ENROLLED', tableName: 'hiv_enrolments', recordId: data.id, newValue: { entry_point: v.entryPoint, on_art: Boolean(v.artStartedOn) } })
  return NextResponse.json({ id: data.id }, { status: 201 })
}
