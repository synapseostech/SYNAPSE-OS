import { configuredProviders, runAi, type AiCallContext } from "../ai/gateway"
import type { ClinicalProviderId } from "./schemas"

export type ProviderFailureKind =
  | "timeout"
  | "rate_limited"
  | "unavailable"
  | "invalid_response"
  | "auth"
  | "not_configured"
  | "mock_disallowed"
  | "disabled"

export type ProviderAttempt = {
  provider: ClinicalProviderId
  ok: boolean
  failure?: ProviderFailureKind
  status?: number
}

export type ProviderChatResult =
  | { ok: true; provider: ClinicalProviderId; model: string; content: string; attempts: ProviderAttempt[] }
  | {
      ok: false
      provider: ClinicalProviderId
      failure: ProviderFailureKind
      message: string
      attempts: ProviderAttempt[]
    }

export const CLINICAL_PROVIDER_TIMEOUT_MS = 20_000

export function classifyProviderStatus(status: number): ProviderFailureKind {
  if (status === 429) return "rate_limited"
  if (status === 401 || status === 403) return "auth"
  if (status === 504 || status === 408) return "timeout"
  return "unavailable"
}

/** Mock output is permitted only outside Vercel production. */
export function mockProviderAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.VERCEL_ENV !== "production"
}

export const MOCK_CLINICAL_CONTENT = JSON.stringify({
  recommendation: "Consider infection workup; clinician must confirm.",
  reasoningSummary: "Mock advisory only — no live model called.",
  supportingEvidence: ["fever", "tachycardia"],
  contradictingEvidence: [],
  missingInformation: ["source of infection", "lactate"],
  confidence: 0.42,
  cannotMiss: true,
  proposedTerms: ["suspected sepsis"],
  suggestedPathwayId: "pathway.adult-sepsis",
  icd11StemHints: ["1G40"],
})

/**
 * Prefer OpenRouter (Google free models + optional NVIDIA via OpenRouter),
 * then direct DeepSeek if configured. forceMock never calls a live provider.
 * Every live call is bounded by a timeout; failures are classified so the
 * caller can degrade gracefully instead of surfacing raw provider errors.
 */
export async function routeClinicalProvider(input: {
  system: string
  user: string
  forceMock?: boolean
  fetchImpl?: typeof fetch
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  /** Who is asking, for the AI call log. */
  context?: AiCallContext
}): Promise<ProviderChatResult> {
  const env = input.env ?? process.env
  const timeoutMs = input.timeoutMs ?? CLINICAL_PROVIDER_TIMEOUT_MS
  const attempts: ProviderAttempt[] = []

  if (input.forceMock || env.CLINICAL_INTELLIGENCE_FORCE_MOCK === "1") {
    // The mock provider must never answer real clinical requests in production,
    // whatever the env/request says: fail explicitly instead.
    if (!mockProviderAllowed(env)) {
      attempts.push({ provider: "mock", ok: false, failure: "mock_disallowed" })
      return { ok: false, provider: "mock", failure: "mock_disallowed", message: "mock provider refused in production", attempts }
    }
    return { ok: true, provider: "mock", model: "mock-clinical-v1", content: MOCK_CLINICAL_CONTENT, attempts }
  }

  // Live calls go through the AI gateway: provider order (Groq, OpenRouter,
  // Gemini, DeepSeek, NVIDIA; CLINICAL_AI_PROVIDER=nvidia puts NVIDIA first),
  // de-identification, one time budget and the ai_call_logs row.
  const preferNvidia = (env.CLINICAL_AI_PROVIDER ?? "").toLowerCase() === "nvidia"
  const gatewayEnv: NodeJS.Dict<string> =
    preferNvidia && !env.AI_PROVIDER_ORDER_CLINICAL_ADVISE
      ? { ...env, AI_PROVIDER_ORDER_CLINICAL_ADVISE: "nvidia,groq,openrouter,gemini,deepseek" }
      : env
  if (configuredProviders(gatewayEnv).length === 0) {
    return {
      ok: false,
      provider: "openrouter",
      failure: "not_configured",
      message: "No clinical AI provider configured (GROQ_API_KEY, OPENROUTER_API_KEY, GEMINI_API_KEY or DEEPSEEK_API_KEY)",
      attempts,
    }
  }

  const result = await runAi({
    feature: "clinical_advise",
    json: true,
    timeoutMs,
    env: gatewayEnv,
    fetchImpl: input.fetchImpl,
    context: input.context,
    messages: [
      { role: "system", content: input.system },
      { role: "user", content: input.user },
    ],
  })

  // One attempt per provider (the gateway records one per model).
  for (const a of result.attempts) {
    const last = attempts.at(-1)
    if (last && last.provider === a.provider) {
      if (a.ok) Object.assign(last, { ok: true, failure: undefined, status: a.status })
      else if (!last.ok) Object.assign(last, { failure: a.failure, status: a.status })
    } else {
      attempts.push({ provider: a.provider as ClinicalProviderId, ok: a.ok, failure: a.failure, status: a.status })
    }
  }

  if (result.ok) {
    return { ok: true, provider: result.provider as ClinicalProviderId, model: result.model, content: result.content, attempts }
  }
  const provider = (attempts.at(-1)?.provider ?? "openrouter") as ClinicalProviderId
  return { ok: false, provider, failure: result.failure, message: `${provider} ${result.failure}`, attempts }
}
