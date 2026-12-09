/**
 * AI kill switches, set from admin.synapseos.tech (/platform/ai).
 *
 * Each switch is a feature_flags row with key `ai.<switch>`. AI is on unless
 * a row says `is_enabled = false`: a platform row (tenant_id null) turns the
 * feature off everywhere, a facility row turns it off for that facility only.
 * `ai.all` covers every feature.
 *
 * Answers are cached per facility for SWITCH_TTL_MS, so a switch takes effect
 * on every server instance within that time. If the flags cannot be read the
 * gateway carries on as if no switch were set: a database blip must not take
 * clinical AI down, and the call is still logged.
 */
import type { AiFeature } from "./gateway"

export const SWITCH_TTL_MS = 30_000

export const AI_SWITCHES = [
  { key: "all", label: "All AI", features: [] as AiFeature[] },
  {
    key: "clinical",
    label: "Clinical assist: diagnosis, history, scores, triage, advice",
    features: ["diagnose", "history", "score", "triage", "clinical_advise"] as AiFeature[],
  },
  { key: "scribe", label: "Ambient scribe: transcription and note drafts", features: ["scribe_soap", "transcribe"] as AiFeature[] },
  { key: "lab", label: "Lab result interpretation", features: ["lab_interpretation"] as AiFeature[] },
  { key: "imaging", label: "Chest X-ray TB screening", features: ["imaging_assist"] as AiFeature[] },
  { key: "patient", label: "Patient-facing: medicine explanations, health coach", features: ["drug_explain", "health_coach"] as AiFeature[] },
  { key: "demo", label: "Public demo", features: ["demo"] as AiFeature[] },
] as const

export type AiSwitchKey = (typeof AI_SWITCHES)[number]["key"]

export const AI_SWITCH_PREFIX = "ai."

export function aiSwitchFlag(key: AiSwitchKey): string {
  return `${AI_SWITCH_PREFIX}${key}`
}

export function switchForFeature(feature: AiFeature): AiSwitchKey | null {
  return AI_SWITCHES.find((s) => (s.features as readonly AiFeature[]).includes(feature))?.key ?? null
}

export function isAiSwitchKey(value: string): value is AiSwitchKey {
  return AI_SWITCHES.some((s) => s.key === value)
}

export type SwitchRow = { tenant_id: string | null; feature_key: string; is_enabled: boolean }
export type SwitchLoader = (tenantId: string | null) => Promise<SwitchRow[]>
export type SwitchVerdict = { disabled: false } | { disabled: true; scope: "platform" | "facility"; switch: AiSwitchKey }

/** Pure decision: which off-switch, if any, applies to this feature. */
export function decideSwitch(feature: AiFeature, tenantId: string | null, rows: SwitchRow[]): SwitchVerdict {
  const own = switchForFeature(feature)
  const keys = new Set([aiSwitchFlag("all"), ...(own ? [aiSwitchFlag(own)] : [])])
  const off = rows.filter((r) => keys.has(r.feature_key) && r.is_enabled === false)
  const platform = off.find((r) => r.tenant_id === null)
  if (platform) return { disabled: true, scope: "platform", switch: platform.feature_key.slice(AI_SWITCH_PREFIX.length) as AiSwitchKey }
  const facility = tenantId ? off.find((r) => r.tenant_id === tenantId) : undefined
  if (facility) return { disabled: true, scope: "facility", switch: facility.feature_key.slice(AI_SWITCH_PREFIX.length) as AiSwitchKey }
  return { disabled: false }
}

const cache = new Map<string, { at: number; rows: SwitchRow[] }>()

export function clearAiSwitchCache() {
  cache.clear()
}

export const loadSwitchRowsFromDatabase: SwitchLoader = async (tenantId) => {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return []
  const { supabaseAdmin } = await import("@synapse/db/admin")
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let query = (supabaseAdmin as any)
    .from("feature_flags")
    .select("tenant_id, feature_key, is_enabled")
    .like("feature_key", `${AI_SWITCH_PREFIX}%`)
    .eq("is_enabled", false)
  query = tenantId ? query.or(`tenant_id.is.null,tenant_id.eq.${tenantId}`) : query.is("tenant_id", null)
  const { data, error } = await query
  if (error) throw new Error(error.message)
  return (data ?? []) as SwitchRow[]
}

let defaultLoader: SwitchLoader = loadSwitchRowsFromDatabase

/** Tests and scripts can replace the loader; pass null to restore the database one. */
export function setAiSwitchLoader(loader: SwitchLoader | null) {
  defaultLoader = loader ?? loadSwitchRowsFromDatabase
  cache.clear()
}

export async function checkAiSwitch(
  feature: AiFeature,
  tenantId: string | null | undefined,
  loader: SwitchLoader = defaultLoader,
  now: number = Date.now(),
): Promise<SwitchVerdict> {
  const tenant = tenantId && /^[0-9a-f-]{36}$/i.test(tenantId) ? tenantId : null
  const cacheKey = tenant ?? "platform"
  const hit = cache.get(cacheKey)
  let rows: SwitchRow[]
  if (hit && now - hit.at < SWITCH_TTL_MS) {
    rows = hit.rows
  } else {
    try {
      rows = await loader(tenant)
    } catch (error) {
      console.warn("[ai-gateway] switch read failed; AI stays on", error instanceof Error ? error.message : error)
      rows = []
    }
    cache.set(cacheKey, { at: now, rows })
  }
  return decideSwitch(feature, tenant, rows)
}
