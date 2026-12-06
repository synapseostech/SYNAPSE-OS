/**
 * Chest X-ray TB screening through computer-aided detection (CAD).
 *
 * WHO recommends CAD for TB screening and triage in people aged 15 and over
 * (2021 guidance) with a threshold calibrated on local data. Our job is to
 * send the image to a CAD service the facility has a contract with (qure.ai
 * qXR, Delft CAD4TB, Lunit INSIGHT CXR, or a self-hosted model), turn the
 * answer into one TB score between 0 and 1, compare it with the facility's
 * threshold, and put people above it on a worklist for a clinician.
 *
 * A score above threshold means "presumptive TB: confirm with GeneXpert or
 * another WHO-recommended rapid test". It never diagnoses TB and never rules
 * it out on its own.
 *
 * The service is reached through one HTTP contract, configured per deploy:
 *   CXR_AI_URL           endpoint that accepts a multipart image (field `file`)
 *   CXR_AI_KEY           secret for that endpoint
 *   CXR_AI_AUTH_HEADER   header for the key (default `authorization`, sent as
 *                        `Bearer <key>`; any other header gets the bare key)
 *   CXR_AI_VENDOR        label stored with each result (default `cad`)
 *   CXR_TB_THRESHOLD     0–1 or 0–100 (default 0.5). Calibrate locally.
 * Vendors answer in different shapes; `normaliseCadResponse` reads the common
 * ones. Check it against the vendor's documentation when signing up.
 *
 * The image is not stored by us. Each call is logged in ai_call_logs as
 * feature `imaging_assist`, metadata only.
 */
import { logAiCallToDatabase, type AiCallContext, type AiLogger } from "../gateway/gateway"
import { checkAiSwitch, type SwitchLoader } from "../gateway/switches"

export const MAX_CXR_BYTES = 4 * 1024 * 1024 // under Vercel's 4.5 MB request limit
export const CXR_IMAGE_TYPES = ["image/jpeg", "image/png", "application/dicom"] as const

export type CadFinding = { label: string; score: number }

export type CadResult = {
  tbScore: number
  abnormalityScore: number | null
  findings: CadFinding[]
  modelVersion: string | null
  heatmapUrl: string | null
}

export type CxrScreenOutcome =
  | ({ ok: true; vendor: string; threshold: number; aboveThreshold: boolean; latencyMs: number } & CadResult)
  | { ok: false; vendor: string; failure: "disabled" | "not_configured" | "too_large" | "unsupported_type" | "auth" | "timeout" | "unavailable" | "invalid_response"; latencyMs: number }

/** Scores from 0–100 vendors come back as 0–1. */
export function toUnit(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return null
  if (n <= 1) return n
  if (n <= 100) return n / 100
  return null
}

export function cxrThreshold(env: NodeJS.Dict<string> = process.env): number {
  return toUnit(env.CXR_TB_THRESHOLD) ?? 0.5
}

const TB_KEYS = ["tb_score", "tbScore", "tuberculosis", "tb", "tb_probability", "cad4tb_score"]
const ABNORMAL_KEYS = ["abnormality_score", "abnormal", "abnormality"]

function pick(obj: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const raw = obj[key]
    const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>).score ?? (raw as Record<string, unknown>).value : raw
    const n = toUnit(value)
    if (n !== null) return n
  }
  return null
}

/**
 * Read a TB score out of the shapes CAD services return: a flat object
 * (`{ tb_score: 72 }`), a `scores` / `results` / `predictions` map, or a list of
 * `{ label|name|finding, score|probability }`.
 */
export function normaliseCadResponse(body: unknown): CadResult | null {
  if (!body || typeof body !== "object") return null
  const root = body as Record<string, unknown>
  const maps = [root, ...["scores", "results", "result", "predictions", "data"].map((k) => root[k]).filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v))]

  const findings: CadFinding[] = []
  const lists = [root.findings, root.predictions, root.abnormalities, (root.result as Record<string, unknown> | undefined)?.findings]
  for (const list of lists) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      if (!item || typeof item !== "object") continue
      const it = item as Record<string, unknown>
      const label = String(it.label ?? it.name ?? it.finding ?? it.tag ?? "").trim()
      const score = toUnit(it.score ?? it.probability ?? it.confidence)
      if (label && score !== null) findings.push({ label, score })
    }
  }

  let tbScore: number | null = null
  let abnormalityScore: number | null = null
  for (const map of maps) {
    tbScore ??= pick(map, TB_KEYS)
    abnormalityScore ??= pick(map, ABNORMAL_KEYS)
  }
  tbScore ??= findings.find((f) => /^(tb|tuberculosis)\b/i.test(f.label))?.score ?? null
  if (tbScore === null) return null

  const modelVersion = [root.model_version, root.modelVersion, root.version, root.model].find((v) => typeof v === "string") as string | undefined
  const heatmap = [root.heatmap_url, root.heatmapUrl, root.heatmap].find((v) => typeof v === "string" && /^https:\/\//.test(v)) as string | undefined
  return {
    tbScore: Math.round(tbScore * 1000) / 1000,
    abnormalityScore: abnormalityScore === null ? null : Math.round(abnormalityScore * 1000) / 1000,
    findings: findings.sort((a, b) => b.score - a.score).slice(0, 12),
    modelVersion: modelVersion ?? null,
    heatmapUrl: heatmap ?? null,
  }
}

export function cxrConfigured(env: NodeJS.Dict<string> = process.env): boolean {
  return Boolean(env.CXR_AI_URL && env.CXR_AI_KEY)
}

export async function screenChestXray(input: {
  image: Blob
  filename?: string
  context?: AiCallContext
  env?: NodeJS.Dict<string>
  fetchImpl?: typeof fetch
  logger?: AiLogger
  timeoutMs?: number
  switchLoader?: SwitchLoader
}): Promise<CxrScreenOutcome> {
  const env = input.env ?? process.env
  const vendor = (env.CXR_AI_VENDOR ?? "cad").trim().slice(0, 40) || "cad"
  const started = Date.now()
  const log = input.logger ?? logAiCallToDatabase
  const done = async (outcome: CxrScreenOutcome, status?: number) => {
    await log({
      feature: "imaging_assist",
      provider: vendor,
      model: outcome.ok ? outcome.modelVersion : null,
      success: outcome.ok,
      failure: outcome.ok ? null : outcome.failure === "too_large" || outcome.failure === "unsupported_type" ? "invalid_response" : outcome.failure,
      latency_ms: outcome.latencyMs,
      // The CAD vendor is not one of the text-model providers; the log column is free text.
      attempts: [{ provider: vendor as never, model: vendor, ok: outcome.ok, status, ms: outcome.latencyMs }],
      tenant_id: input.context?.tenantId ?? null,
      user_id: input.context?.userId ?? null,
      request_id: input.context?.requestId ?? null,
      prompt_chars: input.image.size,
      output_chars: 0,
      identifiers_removed: 0,
    }).catch(() => undefined)
    return outcome
  }
  const fail = (failure: Extract<CxrScreenOutcome, { ok: false }>["failure"], status?: number) =>
    done({ ok: false, vendor, failure, latencyMs: Date.now() - started }, status)

  if ((await checkAiSwitch("imaging_assist", input.context?.tenantId, input.switchLoader)).disabled) {
    return done({ ok: false, vendor, failure: "disabled", latencyMs: 0 })
  }
  if (!cxrConfigured(env)) return { ok: false, vendor, failure: "not_configured", latencyMs: 0 }
  if (input.image.size > MAX_CXR_BYTES) return { ok: false, vendor, failure: "too_large", latencyMs: 0 }
  if (input.image.type && !(CXR_IMAGE_TYPES as readonly string[]).includes(input.image.type)) {
    return { ok: false, vendor, failure: "unsupported_type", latencyMs: 0 }
  }

  const headerName = (env.CXR_AI_AUTH_HEADER ?? "authorization").trim().toLowerCase()
  const headers: Record<string, string> = {
    accept: "application/json",
    [headerName]: headerName === "authorization" ? `Bearer ${env.CXR_AI_KEY}` : String(env.CXR_AI_KEY),
  }
  const form = new FormData()
  form.append("file", input.image, input.filename ?? "chest-xray")

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 45_000)
  try {
    const res = await (input.fetchImpl ?? fetch)(String(env.CXR_AI_URL), { method: "POST", headers, body: form, signal: controller.signal })
    if (res.status === 401 || res.status === 403) return fail("auth", res.status)
    if (!res.ok) return fail("unavailable", res.status)
    const parsed = normaliseCadResponse(await res.json().catch(() => null))
    if (!parsed) return fail("invalid_response", res.status)
    const threshold = cxrThreshold(env)
    return done({ ok: true, vendor, threshold, aboveThreshold: parsed.tbScore >= threshold, latencyMs: Date.now() - started, ...parsed }, res.status)
  } catch (err) {
    return fail((err as { name?: string })?.name === "AbortError" ? "timeout" : "unavailable")
  } finally {
    clearTimeout(timer)
  }
}

export function cxrFailureMessage(failure: Extract<CxrScreenOutcome, { ok: false }>["failure"]): string {
  switch (failure) {
    case "disabled":
      return "Chest X-ray screening has been switched off by the Synapse administrator."
    case "not_configured":
      return "No CAD service is connected for chest X-ray screening. Ask the administrator to add one."
    case "too_large":
      return "The image is over 4 MB. Export a smaller JPEG or PNG."
    case "unsupported_type":
      return "Send a JPEG, PNG or DICOM image."
    case "auth":
      return "The CAD service refused our key. Ask the administrator to check it."
    case "timeout":
      return "The CAD service took too long. Try again."
    default:
      return "The CAD service did not return a usable result. Try again or read the film without it."
  }
}
