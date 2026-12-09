import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { logHospitalAudit } from '../../../../../../lib/hospital-shared'
import { dbError, invalid, isContextError, programmeAccess, readJson } from '../../../../../../lib/programmes/access'
import { viralLoadSchema } from '../../../../../../lib/programmes/hiv'
import { openUnsuppressedTrace } from '../../../../../../lib/programmes/tracing.server'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Record a viral-load sample (result to follow) or a sample with its result.
 * A result of 1000 or more opens a community tracing task so the client is
 * brought in for enhanced adherence counselling.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await programmeAccess('hiv_art', { module: 'hiv', resource: 'care', action: 'write' })
  if (isContextError(ctx)) return ctx
  const { id } = await params
  if (!UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const parsed = viralLoadSchema.safeParse(await readJson(req))
  if (!parsed.success) return invalid(parsed.error)
  const v = parsed.data

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data: enrolment, error: readError } = await db
    .from('hiv_enrolments')
    .select('id, patient_id')
    .eq('id', id)
    .eq('tenant_id', ctx.tenantId)
    .maybeSingle()
  if (readError) return dbError(readError)
  if (!enrolment) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const { data, error } = await db
    .from('hiv_viral_loads')
    .insert({
      tenant_id: ctx.tenantId,
      enrolment_id: id,
      patient_id: enrolment.patient_id,
      sample_date: v.sampleDate,
      result_date: v.resultDate ?? null,
      copies: v.copies ?? null,
      below_detection: v.belowDetection ?? false,
      lab_reference: v.labReference ?? null,
      recorded_by: ctx.userId,
    })
    .select('id, band')
    .single()
  if (error) return dbError(error)

  if (data.band === 'unsuppressed') await openUnsuppressedTrace(db, ctx.tenantId, enrolment.patient_id, ctx.userId)
  await logHospitalAudit({ ctx, action: 'HIV_VIRAL_LOAD', tableName: 'hiv_viral_loads', recordId: data.id, newValue: { band: data.band } })
  return NextResponse.json({ id: data.id, band: data.band }, { status: 201 })
}
