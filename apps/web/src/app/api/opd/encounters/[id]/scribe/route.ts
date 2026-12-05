import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { supabaseAdmin } from '@synapse/db/admin'
import { isContextError, requireHospitalCapability, gateHospitalModule, logHospitalAudit } from '@/lib/hospital-shared'
import { requireHospitalStaffContext } from '@/lib/hospital-dept'
import { checkRateLimit, rateLimiters } from '@/lib/rate-limit'
import { publicAiError, transcribeAudio, MAX_AUDIO_BYTES } from '@/lib/ai/gateway'
import { draftWriteupFromTranscript, SCRIBE_PROMPT_VERSION } from '@/lib/ai/scribe'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

/** Drug names and local terms that help Whisper spell what it hears. */
const VOCABULARY_HINT =
  'Clinical consultation, Uganda. Artemether-lumefantrine, Coartem, artesunate, paracetamol, amoxicillin, ceftriaxone, metronidazole, cotrimoxazole, ORS, zinc, ART, dolutegravir, TDF/3TC/DTG, malaria RDT, B/S for MPs, CBC, ESR, HIV, TB, GeneXpert, sickle cell, hypertension, diabetes, ANC.'

const textBody = z.object({
  transcript: z.string().trim().min(20).max(24_000),
  consent: z.literal(true),
})

const statusBody = z.object({
  sessionId: z.string().uuid(),
  status: z.enum(['applied', 'discarded']),
})

async function loadEncounter(db: any, tenantId: string, encounterId: string) {
  return db
    .from('encounters')
    .select('id, patient_id, is_signed, chief_complaint')
    .eq('id', encounterId)
    .eq('tenant_id', tenantId)
    .maybeSingle()
}

/**
 * Record → transcript → draft write-up. Accepts either multipart audio
 * (`audio`, `consent=true`, optional `language`) or JSON `{ transcript,
 * consent: true }` for a typed or dictated transcript. Returns the draft for
 * review; it does not change the encounter.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireHospitalStaffContext()
  if (isContextError(ctx)) return ctx
  const cap = await requireHospitalCapability(ctx, 'encounter', 'create', 'opd')
  if (cap) return cap
  const moduleBlock = await gateHospitalModule(ctx.tenantId, ctx.hospitalId, 'opd')
  if (moduleBlock) return moduleBlock

  const rate = await checkRateLimit(rateLimiters.ai, `scribe:${ctx.userId}`)
  if (!rate.success) return NextResponse.json({ error: 'Too many scribe requests. Wait a minute.' }, { status: 429 })

  const { id: encounterId } = await params
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data: encounter, error } = await loadEncounter(db, ctx.tenantId, encounterId)
  if (error) return NextResponse.json({ error: 'Could not load the encounter.' }, { status: 500 })
  if (!encounter) return NextResponse.json({ error: 'Encounter not found' }, { status: 404 })
  if (encounter.is_signed) return NextResponse.json({ error: 'This encounter is signed. Add an amendment instead.' }, { status: 409 })

  let transcript: string
  let source: 'audio' | 'text' = 'text'
  let language: string | null = null
  let audioSeconds: number | null = null
  let transcribeModel: string | null = null
  const aiContext = { tenantId: ctx.tenantId, userId: ctx.userId, requestId: encounterId }

  const contentType = req.headers.get('content-type') ?? ''
  if (contentType.includes('multipart/form-data')) {
    const form = await req.formData().catch(() => null)
    const audio = form?.get('audio')
    if (form?.get('consent') !== 'true') {
      return NextResponse.json({ error: 'Confirm the patient agreed to the consultation being recorded.' }, { status: 400 })
    }
    if (!(audio instanceof Blob) || audio.size === 0) return NextResponse.json({ error: 'No recording received.' }, { status: 400 })
    if (audio.size > MAX_AUDIO_BYTES) return NextResponse.json({ error: 'Recording is too long. Keep it under about 20 minutes.' }, { status: 413 })
    const lang = String(form.get('language') ?? '').trim().toLowerCase()
    const heard = await transcribeAudio({
      audio,
      filename: audio instanceof File && audio.name ? audio.name : 'consultation.webm',
      language: /^[a-z]{2}$/.test(lang) ? lang : undefined,
      prompt: VOCABULARY_HINT,
      context: aiContext,
    })
    if (!heard.ok) {
      const message =
        heard.failure === 'empty' || heard.failure === 'invalid_response'
          ? 'No speech was heard in the recording.'
          : heard.failure === 'too_large'
            ? 'Recording is too long.'
            : publicAiError(heard.failure)
      return NextResponse.json({ error: message }, { status: heard.failure === 'not_configured' ? 503 : 502 })
    }
    transcript = heard.text
    source = 'audio'
    language = heard.language
    audioSeconds = heard.durationSec
    transcribeModel = heard.model
  } else {
    const parsed = textBody.safeParse(await req.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Send a transcript of at least 20 characters and confirm consent.' }, { status: 400 })
    }
    transcript = parsed.data.transcript
  }

  // Names of the people in this record are stripped before the transcript leaves.
  let known: string[] = []
  if (encounter.patient_id) {
    const { data: patient } = await db
      .from('patients')
      .select('full_name, mrn')
      .eq('id', encounter.patient_id)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle()
    known = [patient?.full_name, patient?.mrn].filter(Boolean)
  }

  const { result, draft } = await draftWriteupFromTranscript({
    transcript,
    chiefComplaint: encounter.chief_complaint,
    known,
    context: aiContext,
  })
  if (!result.ok || !draft) {
    return NextResponse.json(
      { error: result.ok ? 'The AI reply could not be read. Try again.' : publicAiError(result.failure), transcript },
      { status: !result.ok && result.failure === 'not_configured' ? 503 : 502 },
    )
  }

  const { data: session, error: insertError } = await db
    .from('scribe_sessions')
    .insert({
      tenant_id: ctx.tenantId,
      encounter_id: encounterId,
      patient_id: encounter.patient_id ?? null,
      clinician_id: ctx.userId,
      consent_confirmed: true,
      source,
      language,
      audio_seconds: audioSeconds,
      transcript,
      draft,
      provider: result.provider,
      model: result.model,
      transcribe_model: transcribeModel,
    })
    .select('id')
    .single()
  if (insertError) console.warn('[scribe] session not stored', insertError.code ?? insertError.message)

  await logHospitalAudit({
    ctx,
    action: 'AI_SCRIBE_DRAFT',
    tableName: 'scribe_sessions',
    recordId: session?.id ?? null,
    newValue: { encounterId, source, provider: result.provider, model: result.model, promptVersion: SCRIBE_PROMPT_VERSION, fields: Object.keys(draft) },
  })

  return NextResponse.json({
    sessionId: session?.id ?? null,
    transcript,
    draft,
    provider: result.provider,
    model: result.model,
    promptVersion: SCRIBE_PROMPT_VERSION,
    advisory: 'AI draft from the recording. Check every line before you save or sign.',
  })
}

/** Record whether the clinician applied or discarded a draft. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireHospitalStaffContext()
  if (isContextError(ctx)) return ctx
  const cap = await requireHospitalCapability(ctx, 'encounter', 'create', 'opd')
  if (cap) return cap

  const parsed = statusBody.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const { id: encounterId } = await params
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data, error } = await db
    .from('scribe_sessions')
    .update({ status: parsed.data.status, applied_at: parsed.data.status === 'applied' ? new Date().toISOString() : null })
    .eq('id', parsed.data.sessionId)
    .eq('encounter_id', encounterId)
    .eq('tenant_id', ctx.tenantId)
    .eq('status', 'drafted')
    .select('id')
    .maybeSingle()
  if (error) return NextResponse.json({ error: 'Could not update the draft.' }, { status: 500 })
  if (!data) return NextResponse.json({ error: 'Draft not found' }, { status: 404 })
  await logHospitalAudit({ ctx, action: `AI_SCRIBE_${parsed.data.status.toUpperCase()}`, tableName: 'scribe_sessions', recordId: data.id })
  return NextResponse.json({ ok: true })
}
