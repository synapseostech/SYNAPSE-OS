/**
 * The one way Synapse calls a language model.
 *
 * - Tries providers in order (per feature, overridable with AI_PROVIDER_ORDER),
 *   falling through each provider's models on rate limits and outages, inside
 *   one time budget so a call can never outlive its serverless function.
 * - Strips identifiers from every message before it leaves (deidentify.ts).
 * - Writes one metadata row per call to ai_call_logs: feature, provider,
 *   model, latency, outcome, sizes. Never the prompt or the answer.
 * - Mock replies only outside production, never silently.
 */
import { deidentify } from "./deidentify"
import { PROVIDERS, providerKey, type ProviderId } from "./providers"
import { checkAiSwitch, type SwitchLoader } from "./switches"

export type AiFeature =
  | "diagnose"
  | "scribe_soap"
  | "history"
  | "score"
  | "triage"
  | "lab_interpretation"
  | "imaging_assist"
  | "drug_explain"
  | "health_coach"
  | "clinical_advise"
  | "demo"
  | "transcribe"

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string }

export type AiFailure = "disabled" | "not_configured" | "rate_limited" | "auth" | "timeout" | "unavailable" | "invalid_response"

export type AiAttempt = { provider: ProviderId; model: string; ok: boolean; failure?: AiFailure; status?: number; ms: number }

export type AiResult =
  | { ok: true; content: string; provider: ProviderId | "mock"; model: string; latencyMs: number; attempts: AiAttempt[]; identifiersRemoved: number }
  | { ok: false; failure: AiFailure; latencyMs: number; attempts: AiAttempt[]; identifiersRemoved: number }

export type AiCallContext = { tenantId?: string | null; userId?: string | null; requestId?: string | null }

export type AiCallLogRow = {
  feature: AiFeature
  provider: string | null
  model: string | null
  success: boolean
  failure: AiFailure | null
  latency_ms: number
  attempts: AiAttempt[]
  tenant_id: string | null
  user_id: string | null
  request_id: string | null
  prompt_chars: number
  output_chars: number
  identifiers_removed: number
}

export type AiLogger = (row: AiCallLogRow) => Promise<void>

/** Default provider order per feature. Groq is first: fastest on the free plan. */
const DEFAULT_ORDER: ProviderId[] = ["groq", "openrouter", "gemini", "deepseek", "nvidia"]

export const FEATURE_DEFAULTS: Record<AiFeature, { timeoutMs: number; maxTokens: number; temperature: number }> = {
  diagnose: { timeoutMs: 20_000, maxTokens: 2_000, temperature: 0.2 },
  scribe_soap: { timeoutMs: 25_000, maxTokens: 2_500, temperature: 0.2 },
  history: { timeoutMs: 15_000, maxTokens: 1_500, temperature: 0.2 },
  score: { timeoutMs: 10_000, maxTokens: 800, temperature: 0.1 },
  triage: { timeoutMs: 15_000, maxTokens: 1_200, temperature: 0.2 },
  lab_interpretation: { timeoutMs: 15_000, maxTokens: 1_500, temperature: 0.1 },
  imaging_assist: { timeoutMs: 15_000, maxTokens: 1_200, temperature: 0.1 },
  drug_explain: { timeoutMs: 12_000, maxTokens: 1_000, temperature: 0.1 },
  health_coach: { timeoutMs: 20_000, maxTokens: 700, temperature: 0.3 },
  clinical_advise: { timeoutMs: 20_000, maxTokens: 2_000, temperature: 0.2 },
  demo: { timeoutMs: 12_000, maxTokens: 2_000, temperature: 0.2 },
  transcribe: { timeoutMs: 45_000, maxTokens: 0, temperature: 0 },
}

export function providerOrder(feature: AiFeature, env: NodeJS.Dict<string> = process.env): ProviderId[] {
  const raw = env[`AI_PROVIDER_ORDER_${feature.toUpperCase()}`] ?? env.AI_PROVIDER_ORDER ?? ""
  const custom = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is ProviderId => s in PROVIDERS)
  const order = custom.length ? custom : DEFAULT_ORDER
  return [...new Set(order)].filter((id) => providerKey(id, env))
}

function classify(status: number): AiFailure {
  if (status === 429) return "rate_limited"
  if (status === 401 || status === 403) return "auth"
  if (status === 408 || status === 504) return "timeout"
  return "unavailable"
}

type Completion = {
  model?: string
  choices?: Array<{ message?: { content?: string | Array<{ text?: string }> | null; reasoning?: string } }>
}

function contentOf(json: Completion | null): string {
  const message = json?.choices?.[0]?.message
  if (!message) return ""
  const raw = message.content
  const text = typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map((p) => p?.text ?? "").join("") : ""
  // Some free reasoning models leave content empty and answer in `reasoning`.
  return (text.trim() || (typeof message.reasoning === "string" ? message.reasoning.trim() : "")).trim()
}

let defaultLogger: AiLogger | null = null

/** Writes to ai_call_logs with the service role; never throws. */
export async function logAiCallToDatabase(row: AiCallLogRow): Promise<void> {
  try {
    const { supabaseAdmin } = await import("@synapse/db/admin")
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabaseAdmin as any).from("ai_call_logs").insert(row)
    if (error) console.warn("[ai-gateway] call log write failed", error.code ?? error.message)
  } catch (error) {
    console.warn("[ai-gateway] call log unavailable", error instanceof Error ? error.message : error)
  }
}

export function setDefaultAiLogger(logger: AiLogger | null) {
  defaultLogger = logger
}

export async function runAi(input: {
  feature: AiFeature
  messages: ChatMessage[]
  /** Names and IDs of people in this record, removed before sending. */
  known?: Array<string | null | undefined>
  json?: boolean
  maxTokens?: number
  temperature?: number
  timeoutMs?: number
  context?: AiCallContext
  env?: NodeJS.Dict<string>
  fetchImpl?: typeof fetch
  logger?: AiLogger
  /** Canned reply used only outside production when no provider is configured. */
  mockContent?: string
  /** Where the admin kill switches are read from (switches.ts); tests inject one. */
  switchLoader?: SwitchLoader
}): Promise<AiResult> {
  const env = input.env ?? process.env
  const fetchImpl = input.fetchImpl ?? fetch
  const defaults = FEATURE_DEFAULTS[input.feature]
  const started = Date.now()
  const budget = input.timeoutMs ?? defaults.timeoutMs
  const deadline = started + budget
  // Don't start an attempt that has no realistic chance of finishing.
  const floorMs = Math.min(50, budget / 4)
  const attempts: AiAttempt[] = []

  let identifiersRemoved = 0
  const messages = input.messages.map((m) => {
    const clean = deidentify(m.content, input.known ?? [])
    identifiersRemoved += clean.replaced
    return { role: m.role, content: clean.text }
  })
  const promptChars = messages.reduce((n, m) => n + m.content.length, 0)

  const finish = async (result: AiResult): Promise<AiResult> => {
    const logger = input.logger ?? defaultLogger ?? logAiCallToDatabase
    await logger({
      feature: input.feature,
      provider: result.ok ? result.provider : attempts.at(-1)?.provider ?? null,
      model: result.ok ? result.model : attempts.at(-1)?.model ?? null,
      success: result.ok,
      failure: result.ok ? null : result.failure,
      latency_ms: result.latencyMs,
      attempts,
      tenant_id: input.context?.tenantId ?? null,
      user_id: input.context?.userId ?? null,
      request_id: input.context?.requestId ?? null,
      prompt_chars: promptChars,
      output_chars: result.ok ? result.content.length : 0,
      identifiers_removed: identifiersRemoved,
    })
    return result
  }

  // Admin kill switch (admin.synapseos.tech /platform/ai): checked before any
  // provider is contacted; the refused call is still logged.
  const verdict = await checkAiSwitch(input.feature, input.context?.tenantId, input.switchLoader)
  if (verdict.disabled) {
    return finish({ ok: false, failure: "disabled", latencyMs: 0, attempts, identifiersRemoved })
  }

  const order = providerOrder(input.feature, env)
  if (order.length === 0) {
    if (input.mockContent && env.VERCEL_ENV !== "production") {
      return finish({ ok: true, content: input.mockContent, provider: "mock", model: "mock", latencyMs: 0, attempts, identifiersRemoved })
    }
    return finish({ ok: false, failure: "not_configured", latencyMs: 0, attempts, identifiersRemoved })
  }

  let lastFailure: AiFailure = "unavailable"
  for (const id of order) {
    const spec = PROVIDERS[id]
    const key = providerKey(id, env)!
    for (const model of spec.models(env)) {
      const remaining = deadline - Date.now()
      if (remaining <= floorMs) {
        return finish({ ok: false, failure: "timeout", latencyMs: Date.now() - started, attempts, identifiersRemoved })
      }
      const t0 = Date.now()
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), remaining)
      try {
        const res = await fetchImpl(spec.url, {
          method: "POST",
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...(spec.headers?.(env) ?? {}) },
          body: JSON.stringify({
            model,
            messages,
            temperature: input.temperature ?? defaults.temperature,
            max_tokens: input.maxTokens ?? defaults.maxTokens,
            ...(input.json && spec.json ? { response_format: { type: "json_object" } } : {}),
            ...(spec.extraBody?.(model) ?? {}),
          }),
          signal: controller.signal,
        })
        if (!res.ok) {
          const failure = classify(res.status)
          attempts.push({ provider: id, model, ok: false, failure, status: res.status, ms: Date.now() - t0 })
          lastFailure = failure
          // A rejected key fails every model of that provider: move on.
          if (failure === "auth") break
          continue
        }
        const content = contentOf((await res.json().catch(() => null)) as Completion | null)
        if (!content) {
          attempts.push({ provider: id, model, ok: false, failure: "invalid_response", status: res.status, ms: Date.now() - t0 })
          lastFailure = "invalid_response"
          continue
        }
        attempts.push({ provider: id, model, ok: true, status: res.status, ms: Date.now() - t0 })
        return finish({ ok: true, content, provider: id, model, latencyMs: Date.now() - started, attempts, identifiersRemoved })
      } catch (error) {
        const aborted = error instanceof Error && error.name === "AbortError"
        lastFailure = aborted ? "timeout" : "unavailable"
        attempts.push({ provider: id, model, ok: false, failure: lastFailure, ms: Date.now() - t0 })
      } finally {
        clearTimeout(timer)
      }
    }
  }
  return finish({ ok: false, failure: lastFailure, latencyMs: Date.now() - started, attempts, identifiersRemoved })
}

/** Strip ```json fences and pull the first JSON object out of a reply. */
export function parseJsonReply<T = unknown>(content: string): T | null {
  const unfenced = content.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim()
  for (const candidate of [unfenced, unfenced.slice(unfenced.indexOf("{"), unfenced.lastIndexOf("}") + 1)]) {
    if (!candidate) continue
    try {
      return JSON.parse(candidate) as T
    } catch {
      // try the next candidate
    }
  }
  return null
}

export function publicAiError(failure: AiFailure): string {
  switch (failure) {
    case "disabled":
      return "This AI feature has been switched off by the Synapse administrator."
    case "not_configured":
      return "AI is not configured on this server."
    case "rate_limited":
      return "The free AI quota is busy. Wait a minute and try again."
    case "timeout":
      return "The AI took too long to answer. Please try again."
    case "auth":
      return "The AI provider rejected our key. An administrator needs to check it."
    default:
      return "The AI did not return a usable answer. Please try again."
  }
}
