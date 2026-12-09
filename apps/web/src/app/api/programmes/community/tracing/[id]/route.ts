import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { logHospitalAudit } from '../../../../../../lib/hospital-shared'
import { dbError, invalid, isContextError, programmeAccess, readJson } from '../../../../../../lib/programmes/access'
import { tracingUpdateSchema } from '../../../../../../lib/programmes/community'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Assign a task to a CHW, record an outcome, or cancel it. The database
 * closes the task on a definite outcome and writes "died" / "transferred
 * out" onto the client's HIV enrolment in the same transaction.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await programmeAccess('community_health', { module: 'community', resource: 'tracing', action: 'write' })
  if (isContextError(ctx)) return ctx
  const { id } = await params
  if (!UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const parsed = tracingUpdateSchema.safeParse(await readJson(req))
  if (!parsed.success) return invalid(parsed.error)
  const v = parsed.data

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  let patch: Record<string, unknown>
  if (v.kind === 'assign') {
    const { data: chw } = await db.from('community_health_workers').select('id, is_active').eq('id', v.chwId).eq('tenant_id', ctx.tenantId).maybeSingle()
    if (!chw?.is_active) return NextResponse.json({ error: 'Choose an active CHW from this facility.', field: 'chwId' }, { status: 400 })
    patch = { chw_id: v.chwId, status: 'assigned' }
  } else if (v.kind === 'outcome') {
    patch = { outcome: v.outcome, outcome_on: v.outcomeOn, outcome_note: v.note ?? null, transferred_to: v.transferredTo ?? null }
  } else {
    patch = { status: 'cancelled', outcome_note: v.note }
  }

  const { data, error } = await db
    .from('programme_tracing_tasks')
    .update({ ...patch, updated_by: ctx.userId })
    .eq('id', id)
    .eq('tenant_id', ctx.tenantId)
    .in('status', ['open', 'assigned'])
    .select('id, status')
    .maybeSingle()
  if (error) return dbError(error)
  if (!data) return NextResponse.json({ error: 'This task is already closed, or was not found.' }, { status: 409 })

  await logHospitalAudit({
    ctx,
    action: v.kind === 'assign' ? 'TRACING_ASSIGNED' : v.kind === 'outcome' ? 'TRACING_OUTCOME' : 'TRACING_CANCELLED',
    tableName: 'programme_tracing_tasks',
    recordId: id,
    newValue: v.kind === 'outcome' ? { outcome: v.outcome } : { status: data.status },
  })
  return NextResponse.json({ ok: true, status: data.status })
}
