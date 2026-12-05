import { NextRequest, NextResponse } from "next/server"
import { LAB_CLINICIAN_ROLES, LAB_SENIOR_ROLES } from "@/lib/lab/roles"
import { supabaseAdmin } from "@synapse/db/admin"
import {
  assertCallerCannotSupplyTenant,
  assertNotForbidden,
  authorizePacketTenant,
  buildRecommendation,
  type PatientContextPacket,
} from "@synapse/interop"
import { isContextError, gateHospitalModule } from "@/lib/hospital-shared"
import { requireHospitalStaffContext } from "@/lib/hospital-dept"
// Relative so the route's tests (root vitest, no `@/` alias) load the real rules.
import { interpretLabResults, LAB_PROMPT_VERSION, type PreviousValue } from "../../../../lib/lab/interpret-ai"
import type { LabRow, Patient, RuleFinding } from "../../../../lib/lab/interpretation-rules"

export const dynamic = "force-dynamic"
export const maxDuration = 30

const SAFETY = "AI decision support only. Does not verify or release results."

type ResultRow = {
  id: string
  test_name: string | null
  code?: string | null
  value?: string | null
  result_value: string | null
  numeric_value?: number | null
  unit?: string | null
  reference_range?: string | null
  abnormal_flag: string | null
  flag?: string | null
  is_critical: boolean | null
  lab_order_id: string
  verified_at?: string | null
}

const RESULT_COLUMNS =
  "id, test_name, code, value, result_value, numeric_value, unit, reference_range, abnormal_flag, flag, is_critical, lab_order_id, verified_at"

function toRow(r: ResultRow): LabRow {
  return {
    test: r.test_name ?? r.code ?? "result",
    code: r.code ?? null,
    value: String(r.result_value ?? r.value ?? ""),
    numeric: typeof r.numeric_value === "number" ? r.numeric_value : null,
    unit: r.unit ?? null,
    referenceRange: r.reference_range ?? null,
    flag: r.abnormal_flag ?? r.flag ?? null,
    critical: Boolean(r.is_critical),
  }
}

function ageYears(dob: string | null | undefined): number | null {
  if (!dob) return null
  const born = new Date(dob)
  if (Number.isNaN(born.getTime())) return null
  return Math.floor((Date.now() - born.getTime()) / (365.25 * 24 * 3600 * 1000))
}

function sexOf(value: string | null | undefined): Patient["sex"] {
  const s = (value ?? "").toLowerCase()
  if (s.startsWith("m")) return "male"
  if (s.startsWith("f")) return "female"
  return null
}

function fallbackSummary(findings: RuleFinding[]): string {
  if (!findings.length) return "No rule-based abnormality found in these results. AI explanation unavailable."
  return `${findings.length} finding${findings.length === 1 ? "" : "s"} from the lab rules: ${findings.slice(0, 3).map((f) => f.text).join("; ")}.`
}

export async function POST(req: NextRequest) {
  const ctx = await requireHospitalStaffContext()
  if (isContextError(ctx)) return ctx
  if (!(LAB_SENIOR_ROLES.has(ctx.role) || LAB_CLINICIAN_ROLES.has(ctx.role))) {
    return NextResponse.json({ error: "Lab interpretation requires scientist, manager, or clinician access" }, { status: 403 })
  }
  const blocked = await gateHospitalModule(ctx.tenantId, ctx.hospitalId, "lab")
  if (blocked) return blocked

  const body = await req.json().catch(() => ({})) as {
    resultId?: string
    stagingId?: string
    tenantId?: string
    forbiddenAction?: string
  }

  try {
    if (body.forbiddenAction) assertNotForbidden(body.forbiddenAction)
    assertCallerCannotSupplyTenant(body.tenantId, ctx.tenantId)
  } catch (err) {
    const message = err instanceof Error ? err.message : "Forbidden"
    return NextResponse.json({ error: message, label: SAFETY }, { status: 403 })
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  let rows: LabRow[] = []
  let resultIds: string[] = []
  let anchorResultId: string | null = null
  let orderId: string | null = null
  let patientId: string | null = null
  let encounterId: string | null = null

  if (body.resultId) {
    const { data: result } = await db.from("lab_results").select(RESULT_COLUMNS).eq("id", body.resultId).eq("tenant_id", ctx.tenantId).maybeSingle()
    if (!result) return NextResponse.json({ error: "Result not found" }, { status: 404 })
    const { data: order } = await db.from("lab_orders").select("id, patient_id, encounter_id, panel_order_id").eq("id", result.lab_order_id).eq("tenant_id", ctx.tenantId).maybeSingle()
    if (!order) return NextResponse.json({ error: "Result not found" }, { status: 404 })
    patientId = order.patient_id
    encounterId = order.encounter_id
    orderId = order.panel_order_id ?? order.id ?? result.lab_order_id
    anchorResultId = result.id

    // Read the whole panel (FBC, LFT, RFT…) together: a pattern lives in the
    // set, not in one analyte.
    const orderIds = new Set<string>([result.lab_order_id])
    if (orderId) {
      orderIds.add(orderId)
      const { data: siblings } = await db.from("lab_orders").select("id").eq("tenant_id", ctx.tenantId).eq("panel_order_id", orderId)
      for (const s of (siblings as Array<{ id: string }> | null) ?? []) orderIds.add(s.id)
    }
    const { data: all } = await db.from("lab_results").select(RESULT_COLUMNS).eq("tenant_id", ctx.tenantId).in("lab_order_id", [...orderIds]).eq("is_deleted", false)
    const set = (((all as ResultRow[] | null) ?? [])).filter(Boolean)
    if (!set.some((r) => r.id === result.id)) set.unshift(result as ResultRow)
    rows = set.slice(0, 40).map(toRow)
    resultIds = set.map((r) => r.id)
  } else if (body.stagingId) {
    const { data: staging } = await db.from("lab_result_staging").select("id, mapped_test_name, analyzer_code, value, flags, lab_order_id").eq("id", body.stagingId).eq("tenant_id", ctx.tenantId).maybeSingle()
    if (!staging) return NextResponse.json({ error: "Staging result not found" }, { status: 404 })
    if (staging.lab_order_id) {
      const { data: order } = await db.from("lab_orders").select("id, patient_id, encounter_id").eq("id", staging.lab_order_id).eq("tenant_id", ctx.tenantId).maybeSingle()
      if (order) {
        orderId = order.id
        patientId = order.patient_id
        encounterId = order.encounter_id
      }
    }
    const critical = Boolean(staging.flags?.critical)
    rows = [{
      test: staging.mapped_test_name ?? staging.analyzer_code ?? "analyzer result",
      code: staging.analyzer_code ?? null,
      value: String(staging.value ?? ""),
      critical,
      flag: critical ? "critical" : null,
    }]
  } else {
    return NextResponse.json({ error: "resultId or stagingId required" }, { status: 400 })
  }

  const packet: PatientContextPacket = {
    patientId: patientId ?? "unknown",
    tenantId: ctx.tenantId,
    encounterId,
    clinicianId: ctx.userId,
    presentingComplaint: "Laboratory result review",
    laboratory: rows.map((r) => ({ test: r.test, value: r.value, flag: r.critical ? "critical" : r.flag ?? undefined })),
  }
  try {
    authorizePacketTenant(packet, ctx.tenantId)
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Tenant mismatch" }, { status: 403 })
  }

  try {
    // Age and sex shape the thresholds; name and MRN are only passed as
    // identifiers to strip before anything leaves.
    let patient: Patient = {}
    const known: string[] = []
    let previous: PreviousValue[] = []
    if (patientId) {
      const { data: p } = await db.from("patients").select("full_name, mrn, sex, dob").eq("id", patientId).eq("tenant_id", ctx.tenantId).maybeSingle()
      if (p) {
        patient = { ageYears: ageYears(p.dob), sex: sexOf(p.sex) }
        if (p.full_name) known.push(p.full_name)
        if (p.mrn) known.push(p.mrn)
      }
      const { data: earlier } = await db.from("lab_results")
        .select("id, test_name, result_value, unit, verified_at")
        .eq("tenant_id", ctx.tenantId)
        .eq("patient_id", patientId)
        .eq("is_deleted", false)
        .not("verified_at", "is", null)
        .order("verified_at", { ascending: false })
        .limit(60)
      const current = new Set(resultIds)
      previous = (((earlier as ResultRow[] | null) ?? []))
        .filter((r) => r && !current.has(r.id) && r.verified_at)
        .slice(0, 20)
        .map((r) => ({ test: r.test_name ?? "result", value: String(r.result_value ?? ""), unit: r.unit ?? null, at: String(r.verified_at) }))
    }

    const out = await interpretLabResults({
      rows,
      patient,
      previous,
      known,
      context: { tenantId: ctx.tenantId, userId: ctx.userId },
    })
    const critical = out.findings.filter((f) => f.severity === "critical")
    const abnormal = out.findings.filter((f) => f.severity !== "critical")
    const summary = out.ai?.summary ?? fallbackSummary(out.findings)

    const recommendation = buildRecommendation({
      id: crypto.randomUUID(),
      task: "lab_interpretation",
      proposal: {
        conditionName: out.ai?.pattern || (out.findings[0]?.text ?? "lab pattern review"),
        cantMiss: critical.length > 0,
        confidence: out.ai ? 0.6 : 0.45,
        aiReasoning: `${summary} This is decision support only and does not verify or release the result.`,
      },
      packet,
      model: out.model ?? "rules-only",
    })

    const { data: saved } = await db.from("lab_ai_interpretations").insert({
      tenant_id: ctx.tenantId,
      lab_order_id: orderId,
      lab_result_id: anchorResultId,
      patient_id: patientId,
      result_ids: resultIds,
      rule_findings: out.findings,
      ai: out.ai,
      ai_failure: out.aiFailure,
      provider: out.provider,
      model: out.model,
      prompt_version: LAB_PROMPT_VERSION,
      requested_by: ctx.userId,
    }).select("id").maybeSingle()

    const followUp = [
      ...out.findings.map((f) => f.followUp).filter((x): x is string => Boolean(x)),
      ...(out.ai?.suggestedFollowUp ?? []),
    ]
    return NextResponse.json({
      ok: true,
      interpretationId: saved?.id ?? null,
      provider: out.provider ?? "rules-only",
      model: out.model,
      fallback: !out.ai,
      aiFailure: out.aiFailure,
      label: SAFETY,
      recommendation,
      findings: out.findings,
      analysis: {
        summary,
        abnormal_findings: abnormal.map((f) => f.text),
        critical_findings: critical.map((f) => f.text),
        trend: previous.length ? "Earlier verified values were included in the comparison." : "No earlier verified results to compare.",
        pattern: out.ai?.pattern || recommendation.recommendation,
        possible_relevance: out.ai?.possibleRelevance || "Consider the clinical context.",
        supporting_evidence: recommendation.supportingEvidence,
        contradicting_evidence: recommendation.contradictingEvidence,
        missing_information: recommendation.missingInformation,
        suggested_follow_up: [...new Set(followUp)].slice(0, 6).join(" ") || "Human scientist verification and clinician review remain required.",
        caveats: out.ai?.caveats ?? [],
        suggested_pathway: recommendation.suggestedPathwayId,
        confidence: recommendation.confidence,
        provenance: recommendation.provenance,
      },
    })
  } catch {
    return NextResponse.json({
      ok: false,
      unavailable: true,
      label: "AI assistance unavailable",
      note: "Human Lab verification and release remain available.",
    })
  }
}

/**
 * A senior scientist records whether the interpretation is fit to pass on.
 * This judges the AI text only: it does not verify or release any result.
 */
export async function PATCH(req: NextRequest) {
  const ctx = await requireHospitalStaffContext()
  if (isContextError(ctx)) return ctx
  if (!LAB_SENIOR_ROLES.has(ctx.role)) {
    return NextResponse.json({ error: "Only lab scientists and managers can review an interpretation" }, { status: 403 })
  }
  const blocked = await gateHospitalModule(ctx.tenantId, ctx.hospitalId, "lab")
  if (blocked) return blocked

  const body = await req.json().catch(() => ({})) as { interpretationId?: string; decision?: string; note?: string }
  if (!body.interpretationId || (body.decision !== "accepted" && body.decision !== "rejected")) {
    return NextResponse.json({ error: "interpretationId and decision (accepted|rejected) required" }, { status: 400 })
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data, error } = await db.from("lab_ai_interpretations")
    .update({
      review_status: body.decision,
      review_note: typeof body.note === "string" ? body.note.slice(0, 1000) : null,
      reviewed_by: ctx.userId,
      reviewed_at: new Date().toISOString(),
    })
    .eq("id", body.interpretationId)
    .eq("tenant_id", ctx.tenantId)
    .eq("review_status", "pending")
    .select("id, review_status")
    .maybeSingle()
  if (error) return NextResponse.json({ error: "Could not save the review" }, { status: 500 })
  if (!data) return NextResponse.json({ error: "Interpretation not found or already reviewed" }, { status: 404 })
  return NextResponse.json({ ok: true, interpretationId: data.id, reviewStatus: data.review_status })
}
