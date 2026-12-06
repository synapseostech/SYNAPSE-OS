/**
 * Speech-to-text for the ambient scribe: Groq's hosted Whisper (free plan).
 * The audio goes to Groq and is not stored by Synapse; only the transcript
 * comes back. One metadata row per call is written to ai_call_logs.
 */
import { logAiCallToDatabase, type AiCallContext, type AiFailure, type AiLogger } from "./gateway"
import { GROQ_TRANSCRIBE_URL } from "./providers"
import { checkAiSwitch, type SwitchLoader } from "./switches"

export const TRANSCRIBE_MODELS = ["whisper-large-v3-turbo", "whisper-large-v3"] as const
/** Groq's free plan accepts uploads up to 25 MB. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024

export type TranscribeResult =
  | { ok: true; text: string; model: string; language: string | null; durationSec: number | null; latencyMs: number }
  | { ok: false; failure: AiFailure | "too_large" | "empty"; latencyMs: number }

export async function transcribeAudio(input: {
  audio: Blob
  filename?: string
  /** ISO-639-1 hint, e.g. "en" or "sw". Omit to let Whisper detect it. */
  language?: string
  /** Clinical vocabulary that helps spelling (drug names, local terms). */
  prompt?: string
  context?: AiCallContext
  env?: NodeJS.Dict<string>
  fetchImpl?: typeof fetch
  logger?: AiLogger
  timeoutMs?: number
  switchLoader?: SwitchLoader
}): Promise<TranscribeResult> {
  const env = input.env ?? process.env
  const fetchImpl = input.fetchImpl ?? fetch
  const logger = input.logger ?? logAiCallToDatabase
  const started = Date.now()
  const key = env.GROQ_API_KEY?.trim()

  const log = async (result: TranscribeResult, model: string | null) => {
    await logger({
      feature: "transcribe",
      provider: "groq",
      model,
      success: result.ok,
      failure: result.ok ? null : result.failure === "too_large" || result.failure === "empty" ? "invalid_response" : result.failure,
      latency_ms: result.latencyMs,
      attempts: [],
      tenant_id: input.context?.tenantId ?? null,
      user_id: input.context?.userId ?? null,
      request_id: input.context?.requestId ?? null,
      prompt_chars: 0,
      output_chars: result.ok ? result.text.length : 0,
      identifiers_removed: 0,
    })
    return result
  }

  if (input.audio.size === 0) return { ok: false, failure: "empty", latencyMs: 0 }
  if (input.audio.size > MAX_AUDIO_BYTES) return { ok: false, failure: "too_large", latencyMs: 0 }
  if ((await checkAiSwitch("transcribe", input.context?.tenantId, input.switchLoader)).disabled) {
    return log({ ok: false, failure: "disabled", latencyMs: 0 }, null)
  }
  if (!key) return log({ ok: false, failure: "not_configured", latencyMs: 0 }, null)

  const deadline = started + (input.timeoutMs ?? 45_000)
  let failure: AiFailure = "unavailable"
  for (const model of [env.GROQ_TRANSCRIBE_MODEL?.trim(), ...TRANSCRIBE_MODELS].filter(Boolean) as string[]) {
    const remaining = deadline - Date.now()
    if (remaining <= 500) {
      failure = "timeout"
      break
    }
    const form = new FormData()
    form.append("file", input.audio, input.filename ?? "consultation.webm")
    form.append("model", model)
    form.append("response_format", "verbose_json")
    form.append("temperature", "0")
    if (input.language) form.append("language", input.language)
    if (input.prompt) form.append("prompt", input.prompt.slice(0, 800))
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), remaining)
    try {
      const res = await fetchImpl(GROQ_TRANSCRIBE_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
        body: form,
        signal: controller.signal,
      })
      if (!res.ok) {
        failure = res.status === 429 ? "rate_limited" : res.status === 401 || res.status === 403 ? "auth" : "unavailable"
        if (failure === "auth") break
        continue
      }
      const json = (await res.json().catch(() => null)) as { text?: string; language?: string; duration?: number } | null
      const text = json?.text?.trim()
      if (!text) {
        failure = "invalid_response"
        continue
      }
      return log(
        { ok: true, text, model, language: json?.language ?? null, durationSec: json?.duration ?? null, latencyMs: Date.now() - started },
        model,
      )
    } catch (error) {
      failure = error instanceof Error && error.name === "AbortError" ? "timeout" : "unavailable"
    } finally {
      clearTimeout(timer)
    }
  }
  return log({ ok: false, failure, latencyMs: Date.now() - started }, null)
}
