import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { isContextError, logHospitalAudit } from '@/lib/hospital-shared'
import { requireHospitalStaffContext } from '@/lib/hospital-dept'
import { CXR_REVIEW_ROLES } from '../../../../../lib/ai/cxr/roles'

export const dynamic = 'force-dynamic'

/**
 * The clinician's decision on a screening: presumptive TB (goes on for a
 * confirmatory test) or not. The CAD score informs it; it does not make it.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireHospitalStaffContext()
  if (isContextError(ctx)) return ctx
  if (!CXR_REVIEW_ROLES.has(ctx.role)) {
    return NextResponse.json({ error: 'Only clinicians and radiologists can review a screening' }, { status: 403 })
  }
  const { id } = await params
  const body = (await req.json().catch(() => ({}))) as { decision?: string; note?: string; nextStep?: string }
  if (body.decision !== 'presumptive_tb' && body.decision !== 'not_presumptive') {
    return NextResponse.json({ error: 'decision must be presumptive_tb or not_presumptive' }, { status: 400 })
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data, error } = await db
    .from('cxr_tb_screenings')
    .update({
      review_status: body.decision,
      review_note: typeof body.note === 'string' ? body.note.slice(0, 1000) : null,
      next_step: typeof body.nextStep === 'string' ? body.nextStep.slice(0, 300) : body.decision === 'presumptive_tb' ? 'GeneXpert MTB/RIF Ultra on sputum' : null,
      reviewed_by: ctx.userId,
      reviewed_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('tenant_id', ctx.tenantId)
    .eq('review_status', 'pending')
    .select('id, review_status, next_step')
    .maybeSingle()
  if (error) return NextResponse.json({ error: 'Could not save the review' }, { status: 500 })
  if (!data) return NextResponse.json({ error: 'Screening not found or already reviewed' }, { status: 404 })
  await logHospitalAudit({ ctx, action: 'CXR_TB_REVIEW', tableName: 'cxr_tb_screenings', recordId: id, newValue: { decision: body.decision } })
  return NextResponse.json({ ok: true, id: data.id, reviewStatus: data.review_status, nextStep: data.next_step })
}
