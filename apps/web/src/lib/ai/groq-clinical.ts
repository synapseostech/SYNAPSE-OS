/**
 * Groq for the clinical demo (demo.synapseos.tech). Same free-plan client as
 * the health companion, asked for a single JSON object. The key stays in
 * server env (GROQ_API_KEY); nothing here reaches the browser.
 */
import {
  createGroqProvider,
  resolveGroqModels,
  type CompanionChatMessage,
  type CompanionProviderFailure,
} from "../health-companion/provider"

export function isGroqConfigured(env: NodeJS.Dict<string> = process.env): boolean {
  return Boolean(env.GROQ_API_KEY?.trim())
}

export type GroqClinicalResult =
  | { ok: true; content: string; model: string }
  | { ok: false; failure: CompanionProviderFailure; status?: number }

export async function completeGroqClinicalJson(options: {
  messages: CompanionChatMessage[]
  timeoutMs: number
  maxTokens?: number
  env?: NodeJS.Dict<string>
  fetchImpl?: typeof fetch
}): Promise<GroqClinicalResult> {
  const env = options.env ?? process.env
  const apiKey = env.GROQ_API_KEY?.trim()
  if (!apiKey) return { ok: false, failure: "not_configured" }
  const provider = createGroqProvider({
    apiKey,
    models: resolveGroqModels(env),
    fetchImpl: options.fetchImpl,
    maxTokens: options.maxTokens ?? 2_000,
    temperature: 0.2,
    jsonMode: true,
  })
  const result = await provider.complete({ messages: options.messages, timeoutMs: options.timeoutMs })
  if (result.ok) return { ok: true, content: result.content, model: result.model }
  return { ok: false, failure: result.failure, status: result.status }
}

export function publicGroqError(failure: CompanionProviderFailure): string {
  switch (failure) {
    case "rate_limited":
      return "Free-model rate limit reached. Wait a minute and try again."
    case "auth":
      return "Groq API key was rejected. Check GROQ_API_KEY."
    case "timeout":
      return "Clinical AI timed out. Please try again."
    case "not_configured":
      return "Groq is not configured."
    default:
      return "Groq did not return a usable response."
  }
}
