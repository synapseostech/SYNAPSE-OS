import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { supabaseAdmin } from '@synapse/db/admin'
import { logHospitalAudit } from '../../../../../../../lib/hospital-shared'
import { dbError, invalid, isContextError, programmeAccess, readJson } from '../../../../../../../lib/programmes/access'
import { openUnsuppressedTrace } from '../../../../../../../lib/programmes/tracing.server'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const resultSchema = z
  .object({
    resultDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    copies: z.number().int().min(0).max(100_000_000).optional(),
    belowDetection: z.boolean().optional(),
    labReference: z.string().trim().max(80).optional(),
  })
  .strict()
  .refine((v) => (v.copies !== undefined) !== Boolean(v.belowDetection), { message: 'Give copies/mL or tick "lower than detectable"', path: ['copies'] })

/** Enter the result for a sample sent earlier. A result already entered is not overwritten. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string; vlId: string }> }) {
  const ctx = await programmeAccess('hiv_art', { module: 'hiv', resource: 'care', action: 'write' })
  if (isContextError(ctx)) return ctx
  const { id, vlId } = await params
  if (!UUID.test(id) || !UUID.test(vlId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const parsed = resultSchema.safeParse(await readJson(req))
  if (!parsed.success) return invalid(parsed.error)
  const v = parsed.data

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data: sample, error: readError } = await db
    .from('hiv_viral_loads')
    .select('id, patient_id, sample_date, copies, below_detection')
    .eq('id', vlId)
    .eq('enrolment_id', id)
    .eq('tenant_id', ctx.tenantId)
    .maybeSingle()
  if (readError) return dbError(readError)
  if (!sample) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (sample.copies !== null || sample.below_detection) return NextResponse.json({ error: 'This result is already entered.' }, { status: 409 })
  if (v.resultDate < sample.sample_date) return NextResponse.json({ error: 'The result cannot come before the sample.', field: 'resultDate' }, { status: 400 })

  const { data, error } = await db
    .from('hiv_viral_loads')
    .update({
      result_date: v.resultDate,
      copies: v.copies ?? null,
      below_detection: v.belowDetection ?? false,
      lab_reference: v.labReference ?? undefined,
      recorded_by: ctx.userId,
      updated_at: new Date().toISOString(),
    })
    .eq('id', vlId)
    .eq('tenant_id', ctx.tenantId)
    .is('copies', null)
    .eq('below_detection', false)
    .select('id, band')
    .maybeSingle()
  if (error) return dbError(error)
  if (!data) return NextResponse.json({ error: 'This result is already entered.' }, { status: 409 })

  if (data.band === 'unsuppressed') await openUnsuppressedTrace(db, ctx.tenantId, sample.patient_id, ctx.userId)
  await logHospitalAudit({ ctx, action: 'HIV_VIRAL_LOAD_RESULT', tableName: 'hiv_viral_loads', recordId: vlId, newValue: { band: data.band } })
  return NextResponse.json({ id: vlId, band: data.band })
}
