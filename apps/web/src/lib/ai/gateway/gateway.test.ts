import { describe, expect, it } from "vitest"
import { deidentify } from "./deidentify"
import { parseJsonReply, providerOrder, runAi, type AiCallLogRow } from "./gateway"
import { transcribeAudio } from "./transcribe"
import { normaliseScribeDraft, draftWriteupFromTranscript } from "../scribe"

type Call = { url: string; body: Record<string, unknown>; auth: string | null }

function fakeFetch(replies: Array<{ status: number; content?: string }>, calls: Call[] = []) {
  let i = 0
  return (async (url: string, init: RequestInit) => {
    const reply = replies[Math.min(i++, replies.length - 1)]
    calls.push({ url, body: JSON.parse(String(init.body)), auth: (init.headers as Record<string, string>).authorization ?? null })
    return new Response(
      JSON.stringify({ model: "m", choices: [{ message: { content: reply.content ?? "" } }] }),
      { status: reply.status },
    )
  }) as unknown as typeof fetch
}

const logs: AiCallLogRow[] = []
const logger = async (row: AiCallLogRow) => {
  logs.push(row)
}

describe("deidentify", () => {
  it("removes known names (whole and per word), IDs, phones, emails and dates", () => {
    const out = deidentify(
      "Amina Nakato (SYN-UG-AB12CD, NIN CF1234567890AB) was seen on 05/12/2026. Call 0772 123 456 or +256 701 234567, amina@example.com. Nakato has fever for 3 days, temp 38.9, BP 120/80.",
      ["Amina Nakato"],
    )
    expect(out.text).not.toMatch(/Amina|Nakato|SYN-UG|CF1234|0772|701 234|example\.com|2026/)
    expect(out.text).toContain("fever for 3 days, temp 38.9, BP 120/80")
    expect(out.replaced).toBeGreaterThanOrEqual(8)
  })

  it("does not eat words that merely contain a short name", () => {
    expect(deidentify("Ali reports malaria", ["Al"]).text).toBe("Ali reports malaria")
  })
})

describe("runAi", () => {
  it("tries providers in order, falls through on 429, de-identifies, and logs metadata only", async () => {
    logs.length = 0
    const calls: Call[] = []
    const env = { GROQ_API_KEY: "g", OPENROUTER_API_KEY: "o" }
    const res = await runAi({
      feature: "diagnose",
      json: true,
      known: ["Amina Nakato"],
      messages: [{ role: "user", content: "Amina Nakato has fever" }],
      env,
      logger,
      context: { tenantId: "t1", userId: "u1" },
      fetchImpl: fakeFetch([{ status: 429 }, { status: 429 }, { status: 429 }, { status: 200, content: '{"ok":true}' }], calls),
    })
    expect(res.ok).toBe(true)
    expect(res.ok && res.provider).toBe("openrouter")
    expect(calls.slice(0, 3).every((c) => c.url.includes("groq"))).toBe(true)
    expect(calls[3].url).toContain("openrouter")
    expect(JSON.stringify(calls.map((c) => c.body))).not.toContain("Nakato")
    expect(calls[0].body.response_format).toEqual({ type: "json_object" })
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ feature: "diagnose", provider: "openrouter", success: true, tenant_id: "t1", user_id: "u1" })
    expect(logs[0].identifiers_removed).toBeGreaterThan(0)
    expect(JSON.stringify(logs[0])).not.toContain("fever")
  })

  it("stops on a rejected key and moves to the next provider", async () => {
    const calls: Call[] = []
    const res = await runAi({
      feature: "triage",
      messages: [{ role: "user", content: "x" }],
      env: { GROQ_API_KEY: "bad", GEMINI_API_KEY: "g" },
      logger,
      fetchImpl: fakeFetch([{ status: 401 }, { status: 200, content: "fine" }], calls),
    })
    expect(res.ok && res.provider).toBe("gemini")
    expect(calls).toHaveLength(2)
  })

  it("reports not_configured with no keys, and never mocks in production", async () => {
    const res = await runAi({ feature: "score", messages: [{ role: "user", content: "x" }], env: { VERCEL_ENV: "production" }, logger, mockContent: "{}" })
    expect(res).toMatchObject({ ok: false, failure: "not_configured" })
    const dev = await runAi({ feature: "score", messages: [{ role: "user", content: "x" }], env: {}, logger, mockContent: "{}" })
    expect(dev).toMatchObject({ ok: true, provider: "mock" })
  })

  it("keeps the whole chain inside one time budget", async () => {
    const hanging = ((_u: string, init: RequestInit) =>
      new Promise((_r, reject) => init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("a"), { name: "AbortError" }))))) as unknown as typeof fetch
    const t0 = Date.now()
    const res = await runAi({ feature: "score", messages: [{ role: "user", content: "x" }], env: { GROQ_API_KEY: "g", OPENROUTER_API_KEY: "o" }, logger, fetchImpl: hanging, timeoutMs: 500 })
    expect(res).toMatchObject({ ok: false, failure: "timeout" })
    expect(Date.now() - t0).toBeLessThan(1200)
  })

  it("honours AI_PROVIDER_ORDER and per-feature overrides, skipping unconfigured providers", () => {
    const env = { GROQ_API_KEY: "g", GEMINI_API_KEY: "m", AI_PROVIDER_ORDER: "gemini,openrouter,groq", AI_PROVIDER_ORDER_SCRIBE_SOAP: "groq" }
    expect(providerOrder("diagnose", env)).toEqual(["gemini", "groq"])
    expect(providerOrder("scribe_soap", env)).toEqual(["groq"])
  })
})

describe("parseJsonReply", () => {
  it("reads fenced and prefixed JSON", () => {
    expect(parseJsonReply('```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(parseJsonReply('Here you go: {"a":2} thanks')).toEqual({ a: 2 })
    expect(parseJsonReply("no json")).toBeNull()
  })
})

describe("transcribeAudio", () => {
  it("sends audio to Groq Whisper and returns the transcript", async () => {
    let form: FormData | null = null
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      form = init.body as FormData
      return new Response(JSON.stringify({ text: " Fever for three days. ", language: "english", duration: 42 }), { status: 200 })
    }) as unknown as typeof fetch
    const res = await transcribeAudio({ audio: new Blob(["abc"], { type: "audio/webm" }), env: { GROQ_API_KEY: "g" }, fetchImpl, logger })
    expect(res).toMatchObject({ ok: true, text: "Fever for three days.", durationSec: 42, model: "whisper-large-v3-turbo" })
    expect((form as unknown as FormData).get("model")).toBe("whisper-large-v3-turbo")
  })

  it("refuses empty audio and reports a missing key", async () => {
    expect(await transcribeAudio({ audio: new Blob([]), env: { GROQ_API_KEY: "g" }, logger })).toMatchObject({ ok: false, failure: "empty" })
    expect(await transcribeAudio({ audio: new Blob(["a"]), env: {}, logger })).toMatchObject({ ok: false, failure: "not_configured" })
  })
})

describe("scribe draft", () => {
  it("keeps known fields, drops empties, placeholders and identifier tokens", () => {
    expect(
      normaliseScribeDraft({ hpi: " Fever 3 days [PERSON] ", plan: "N/A", examination: "", made_up: "x", medications: ["Coartem", "ORS"] }),
    ).toEqual({ hpi: "Fever 3 days", medications: "Coartem\nORS" })
  })

  it("drafts through the gateway as JSON with the patient's name removed", async () => {
    const calls: Call[] = []
    const { result, draft } = await draftWriteupFromTranscript({
      transcript: "Doctor: What brings you, Amina? Patient: Hotness of body for three days and joint pains.",
      known: ["Amina Nakato"],
      env: { GROQ_API_KEY: "g" },
      logger,
      fetchImpl: fakeFetch([{ status: 200, content: '{"hpi":"Hotness of body for 3 days with joint pains.","plan":""}' }], calls),
    })
    expect(result.ok).toBe(true)
    expect(draft).toEqual({ hpi: "Hotness of body for 3 days with joint pains." })
    expect(JSON.stringify(calls[0].body)).not.toContain("Amina")
  })
})
