/**
 * Every AI provider Synapse uses speaks the OpenAI chat-completions shape, so
 * one client covers them all. Keys live only in server env.
 */

export type ProviderId = "groq" | "openrouter" | "gemini" | "deepseek" | "nvidia"

export type ProviderSpec = {
  id: ProviderId
  url: string
  keyEnv: string
  models: (env: NodeJS.Dict<string>) => string[]
  headers?: (env: NodeJS.Dict<string>) => Record<string, string>
  /** Accepts response_format {type:"json_object"}. */
  json: boolean
  /** Extra body fields for a given model (e.g. reasoning effort). */
  extraBody?: (model: string) => Record<string, unknown>
}

function list(env: NodeJS.Dict<string>, pinnedKey: string, fallbackKey: string, defaults: readonly string[], max = 4): string[] {
  const pinned = env[pinnedKey]?.trim()
  const extra = (env[fallbackKey] ?? "").split(",").map((m) => m.trim()).filter(Boolean)
  return [...new Set([...(pinned ? [pinned] : []), ...defaults, ...extra])].slice(0, max)
}

export const PROVIDERS: Record<ProviderId, ProviderSpec> = {
  groq: {
    id: "groq",
    url: "https://api.groq.com/openai/v1/chat/completions",
    keyEnv: "GROQ_API_KEY",
    // Free plan: each model has its own daily pool, so falling through spreads load.
    models: (env) => list(env, "GROQ_MODEL", "GROQ_FALLBACK_MODELS", ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b"]),
    json: true,
    extraBody: (model) => (model.startsWith("openai/gpt-oss") ? { reasoning_effort: "low" } : {}),
  },
  openrouter: {
    id: "openrouter",
    url: "https://openrouter.ai/api/v1/chat/completions",
    keyEnv: "OPENROUTER_API_KEY",
    models: (env) =>
      list(env, "OPENROUTER_MODEL", "OPENROUTER_FALLBACK_MODELS", [
        "google/gemma-4-31b-it:free",
        "google/gemma-4-26b-a4b-it:free",
        "openrouter/free",
      ]),
    headers: (env) => ({
      "HTTP-Referer": env.NEXT_PUBLIC_APP_URL ?? "https://synapseos.tech",
      "X-Title": "Synapse OS",
    }),
    json: true,
  },
  gemini: {
    id: "gemini",
    // Gemini's OpenAI-compatible endpoint.
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    keyEnv: "GEMINI_API_KEY",
    models: (env) => list(env, "GEMINI_MODEL", "GEMINI_FALLBACK_MODELS", ["gemini-2.5-flash", "gemini-2.0-flash"], 3),
    json: true,
  },
  deepseek: {
    id: "deepseek",
    url: "https://api.deepseek.com/chat/completions",
    keyEnv: "DEEPSEEK_API_KEY",
    models: (env) => list(env, "DEEPSEEK_MODEL", "DEEPSEEK_FALLBACK_MODELS", ["deepseek-chat"], 2),
    json: true,
  },
  nvidia: {
    id: "nvidia",
    url: "https://integrate.api.nvidia.com/v1/chat/completions",
    keyEnv: "NVIDIA_API_KEY",
    models: (env) => list(env, "NVIDIA_MODEL", "NVIDIA_FALLBACK_MODELS", ["meta/llama-3.1-8b-instruct"], 2),
    json: false,
  },
}

export function providerKey(id: ProviderId, env: NodeJS.Dict<string>): string | null {
  return env[PROVIDERS[id].keyEnv]?.trim() || null
}

export function configuredProviders(env: NodeJS.Dict<string> = process.env): ProviderId[] {
  return (Object.keys(PROVIDERS) as ProviderId[]).filter((id) => providerKey(id, env))
}

export const GROQ_TRANSCRIBE_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
