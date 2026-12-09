import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { isContextError, logHospitalAudit } from '@/lib/hospital-shared'
import { requireHospitalStaffContext } from '@/lib/hospital-dept'
import { checkRateLimit, rateLimiters } from '@/lib/rate-limit'
// Relative so the route's tests (root vitest, no `@/` alias) load the real modules.
import { cxrConfigured, cxrFailureMessage, cxrThreshold, MAX_CXR_BYTES, screenChestXray } from '../../../../lib/ai/cxr/screening'
import { checkAiSwitch } from '../../../../lib/ai/gateway/switches'
import { CXR_REVIEW_ROLES, CXR_SCREEN_ROLES, TB_SYMPTOMS } from '../../../../lib/ai/cxr/roles'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SAFETY = 'CAD screening only. A score above threshold means presumptive TB: confirm with GeneXpert. It never diagnoses or rules out TB.'

/**
 * The worklist: unreviewed screenings above threshold first, then the rest,
 * newest first. `?status=pending|presumptive_tb|not_presumptive|all`.
 */
export async function GET(req: NextRequest) {
  const ctx = await requireHospitalStaffContext()
  if (isContextError(ctx)) return ctx
  if (!CXR_SCREEN_ROLES.has(ctx.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const status = req.nextUrl.searchParams.get('status') ?? 'pending'
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  let query = db
    .from('cxr_tb_screenings')
    .select('id, patient_id, encounter_id, vendor, model_version, status, failure, tb_score, abnormality_score, threshold, above_threshold, findings, heatmap_url, symptoms, review_status, review_note, next_step, reviewed_at, created_at, patients(full_name, mrn, sex, dob)')
    .eq('tenant_id', ctx.tenantId)
    .order('above_threshold', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(100)
  if (status !== 'all') query = query.eq('review_status', ['pending', 'presumptive_tb', 'not_presumptive'].includes(status) ? status : 'pending')
  const { data, error } = await query
  if (error) return NextResponse.json({ error: 'Could not load the worklist' }, { status: 500 })
  const switchedOff = (await checkAiSwitch('imaging_assist', ctx.tenantId)).disabled
  return NextResponse.json({
    configured: cxrConfigured() && !switchedOff,
    switchedOff,
    threshold: cxrThreshold(),
    canReview: CXR_REVIEW_ROLES.has(ctx.role),
    label: SAFETY,
    screenings: data ?? [],
  })
}

/**
 * Screen one chest X-ray. Multipart: `image` (JPEG/PNG/DICOM, ≤ 4 MB),
 * `patientId`, optional `encounterId`, `imagingStudyId`, and `symptoms`
 * (repeated). The image goes to the CAD service and is not kept.
 */
export async function POST(req: NextRequest) {
  const ctx = await requireHospitalStaffContext()
  if (isContextError(ctx)) return ctx
  if (!CXR_SCREEN_ROLES.has(ctx.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const rate = await checkRateLimit(rateLimiters.ai, `cxr:${ctx.userId}`)
  if (!rate.success) return NextResponse.json({ error: 'Too many screening requests. Wait a minute.' }, { status: 429 })

  const form = await req.formData().catch(() => null)
  const image = form?.get('image')
  const patientId = String(form?.get('patientId') ?? '')
  const encounterId = String(form?.get('encounterId') ?? '') || null
  const imagingStudyId = String(form?.get('imagingStudyId') ?? '') || null
  const symptoms = (form?.getAll('symptoms') ?? []).map(String).filter((s) => (TB_SYMPTOMS as readonly string[]).includes(s))
  if (!(image instanceof Blob) || image.size === 0) return NextResponse.json({ error: 'No image received.' }, { status: 400 })
  if (image.size > MAX_CXR_BYTES) return NextResponse.json({ error: cxrFailureMessage('too_large') }, { status: 413 })
  if (!UUID.test(patientId) || (encounterId && !UUID.test(encounterId)) || (imagingStudyId && !UUID.test(imagingStudyId))) {
    return NextResponse.json({ error: 'patientId (and any encounterId / imagingStudyId) must be valid ids.' }, { status: 400 })
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data: patient } = await db.from('patients').select('id, dob').eq('id', patientId).eq('tenant_id', ctx.tenantId).maybeSingle()
  if (!patient) return NextResponse.json({ error: 'Patient not found' }, { status: 404 })
  if (encounterId) {
    const { data: enc } = await db.from('encounters').select('id').eq('id', encounterId).eq('tenant_id', ctx.tenantId).eq('patient_id', patientId).maybeSingle()
    if (!enc) return NextResponse.json({ error: 'Encounter not found for this patient' }, { status: 404 })
  }
  if (imagingStudyId) {
    const { data: study } = await db.from('imaging_studies').select('id').eq('id', imagingStudyId).eq('tenant_id', ctx.tenantId).eq('patient_id', patientId).maybeSingle()
    if (!study) return NextResponse.json({ error: 'Imaging study not found for this patient' }, { status: 404 })
  }

  const outcome = await screenChestXray({
    image,
    filename: image instanceof File ? image.name : undefined,
    context: { tenantId: ctx.tenantId, userId: ctx.userId, requestId: patientId },
  })
  if (!outcome.ok && (outcome.failure === 'not_configured' || outcome.failure === 'disabled')) {
    return NextResponse.json({ error: cxrFailureMessage(outcome.failure), unavailable: true }, { status: 503 })
  }
  if (!outcome.ok && (outcome.failure === 'unsupported_type' || outcome.failure === 'too_large')) {
    return NextResponse.json({ error: cxrFailureMessage(outcome.failure) }, { status: 400 })
  }

  const row = {
    tenant_id: ctx.tenantId,
    patient_id: patientId,
    encounter_id: encounterId,
    imaging_study_id: imagingStudyId,
    requested_by: ctx.userId,
    vendor: outcome.vendor,
    symptoms,
    ...(outcome.ok
      ? {
          status: 'scored',
          model_version: outcome.modelVersion,
          tb_score: outcome.tbScore,
          abnormality_score: outcome.abnormalityScore,
          threshold: outcome.threshold,
          above_threshold: outcome.aboveThreshold,
          findings: outcome.findings,
          heatmap_url: outcome.heatmapUrl,
        }
      : { status: 'failed', failure: outcome.failure }),
  }
  const { data: saved, error } = await db.from('cxr_tb_screenings').insert(row).select('id').maybeSingle()
  if (error) return NextResponse.json({ error: 'Could not save the screening' }, { status: 500 })

  await logHospitalAudit({
    ctx,
    action: 'AI_CXR_TB_SCREEN',
    tableName: 'cxr_tb_screenings',
    recordId: saved?.id ?? null,
    newValue: { patientId, vendor: outcome.vendor, ok: outcome.ok, aboveThreshold: outcome.ok ? outcome.aboveThreshold : null },
  })

  if (!outcome.ok) return NextResponse.json({ screeningId: saved?.id ?? null, error: cxrFailureMessage(outcome.failure) }, { status: 502 })
  return NextResponse.json({
    screeningId: saved?.id ?? null,
    vendor: outcome.vendor,
    modelVersion: outcome.modelVersion,
    tbScore: outcome.tbScore,
    threshold: outcome.threshold,
    aboveThreshold: outcome.aboveThreshold,
    findings: outcome.findings,
    heatmapUrl: outcome.heatmapUrl,
    nextStep: outcome.aboveThreshold ? 'Presumptive TB: collect sputum for GeneXpert MTB/RIF Ultra.' : 'Below threshold. If TB symptoms persist, still assess clinically.',
    label: SAFETY,
  })
}
