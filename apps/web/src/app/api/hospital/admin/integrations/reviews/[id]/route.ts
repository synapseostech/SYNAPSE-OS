import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { isContextError, logHospitalAudit, requireHospitalAdminContext, requireHospitalCapability } from '../../../../../../../lib/hospital-admin'

export const dynamic = 'force-dynamic'

/**
 * Close a duplicate-review item. "rejected" tells the partner's next resend to
 * stay out; "dismissed" clears it so the next resend is matched again (after
 * staff fixed or merged the local record).
 */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const ctx = await requireHospitalAdminContext()
  if (isContextError(ctx)) return ctx
  const cap = await requireHospitalCapability(ctx, 'settings', 'write')
  if (cap) return cap
  const { id } = await context.params
  const body = (await req.json().catch(() => ({}))) as { decision?: string; linkPatientId?: string }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data: rec } = await db.from('interop_import_records').select('id, candidate_ids, action').eq('id', id).eq('tenant_id', ctx.tenantId).maybeSingle()
  if (!rec || rec.action !== 'review') return NextResponse.json({ error: 'Not found' }, { status: 404 })

  let patch: Record<string, unknown>
  if (body.decision === 'link') {
    if (!body.linkPatientId || !(rec.candidate_ids ?? []).includes(body.linkPatientId)) {
      return NextResponse.json({ error: 'Choose one of the candidate patients' }, { status: 400 })
    }
    patch = { action: 'linked', local_id: body.linkPatientId, reason: 'linked by staff after review' }
  } else if (body.decision === 'reject') {
    patch = { action: 'rejected', reason: 'rejected by staff after review' }
  } else if (body.decision === 'dismiss') {
    const { error } = await db.from('interop_import_records').delete().eq('id', id).eq('tenant_id', ctx.tenantId)
    if (error) return NextResponse.json({ error: 'Could not dismiss' }, { status: 500 })
    await logHospitalAudit({ ctx, action: 'DELETE', tableName: 'interop_import_records', recordId: id, newValue: { decision: 'dismiss' } })
    return NextResponse.json({ ok: true })
  } else {
    return NextResponse.json({ error: 'decision must be link, reject or dismiss' }, { status: 400 })
  }
  const { error } = await db.from('interop_import_records')
    .update({ ...patch, resolved_at: new Date().toISOString(), resolved_by: ctx.userId, updated_at: new Date().toISOString() })
    .eq('id', id).eq('tenant_id', ctx.tenantId)
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  await logHospitalAudit({ ctx, action: 'UPDATE', tableName: 'interop_import_records', recordId: id, newValue: { decision: body.decision } })
  return NextResponse.json({ ok: true })
}
