import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { logHospitalAudit } from '../../../../../lib/hospital-shared'
import { dbError, invalid, isContextError, programmeAccess, readJson } from '../../../../../lib/programmes/access'
import { enrolmentPatchSchema, nextViralLoadDue } from '../../../../../lib/programmes/hiv'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** One client's HIV record: enrolment, ART visits and viral loads, newest first. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await programmeAccess('hiv_art', { module: 'hiv', resource: 'care', action: 'read' })
  if (isContextError(ctx)) return ctx
  const { id } = await params
  if (!UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data: enrolment, error } = await db
    .from('hiv_enrolments')
    .select('*, patients(full_name, mrn, sex, dob, phone, village)')
    .eq('id', id)
    .eq('tenant_id', ctx.tenantId)
    .maybeSingle()
  if (error) return dbError(error)
  if (!enrolment) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const [visits, loads] = await Promise.all([
    db.from('hiv_art_visits').select('*').eq('enrolment_id', id).eq('tenant_id', ctx.tenantId).order('visit_date', { ascending: false }).limit(200),
    db.from('hiv_viral_loads').select('*').eq('enrolment_id', id).eq('tenant_id', ctx.tenantId).order('sample_date', { ascending: false }).limit(100),
  ])
  if (visits.error) return dbError(visits.error)
  if (loads.error) return dbError(loads.error)

  await logHospitalAudit({ ctx, action: 'HIV_RECORD_VIEWED', tableName: 'hiv_enrolments', recordId: id })
  return NextResponse.json({
    enrolment,
    visits: visits.data ?? [],
    viralLoads: loads.data ?? [],
    vlDue: enrolment.status === 'on_art' ? nextViralLoadDue(enrolment.art_started_on, loads.data ?? []) : null,
  })
}

/** ART number, stage, notes, or an outcome (stopped, transferred out, lost to follow-up, died). */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await programmeAccess('hiv_art', { module: 'hiv', resource: 'care', action: 'write' })
  if (isContextError(ctx)) return ctx
  const { id } = await params
  if (!UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const parsed = enrolmentPatchSchema.safeParse(await readJson(req))
  if (!parsed.success) return invalid(parsed.error)
  const v = parsed.data

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data: current, error: readError } = await db
    .from('hiv_enrolments')
    .select('id, status, art_started_on')
    .eq('id', id)
    .eq('tenant_id', ctx.tenantId)
    .maybeSingle()
  if (readError) return dbError(readError)
  if (!current) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (current.status === 'died' && v.status && v.status !== 'died') {
    return NextResponse.json({ error: 'This client is recorded as having died. Correct it with a note to the records officer.' }, { status: 409 })
  }
  if (v.status === 'on_art' && !current.art_started_on) {
    return NextResponse.json({ error: 'Record an ART visit to start ART.' }, { status: 409 })
  }

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (v.artNumber !== undefined) patch.art_number = v.artNumber
  if (v.whoStage !== undefined) patch.who_stage = v.whoStage
  if (v.notes !== undefined) patch.notes = v.notes
  if (v.status) {
    patch.status = v.status
    patch.status_date = ['pre_art', 'on_art'].includes(v.status) ? null : v.statusDate
    patch.status_reason = v.statusReason ?? null
    patch.transfer_out_to = v.status === 'transferred_out' ? v.transferOutTo : null
  }

  const { error } = await db.from('hiv_enrolments').update(patch).eq('id', id).eq('tenant_id', ctx.tenantId)
  if (error) return dbError(error, 'That ART number is already used at this facility.')

  await logHospitalAudit({
    ctx,
    action: v.status && v.status !== current.status ? 'HIV_OUTCOME_RECORDED' : 'HIV_ENROLMENT_UPDATED',
    tableName: 'hiv_enrolments',
    recordId: id,
    oldValue: { status: current.status },
    newValue: { status: v.status ?? current.status, status_date: v.statusDate ?? null },
  })
  return NextResponse.json({ ok: true })
}
