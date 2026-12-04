import { strict as assert } from "node:assert"
import { test } from "vitest"
import { completeGroqClinicalJson, isGroqConfigured, publicGroqError } from "../ai/groq-clinical"

const messages = [{ role: "user" as const, content: "Return JSON" }]

test("not configured without GROQ_API_KEY", async () => {
  assert.equal(isGroqConfigured({}), false)
  const res = await completeGroqClinicalJson({ messages, timeoutMs: 1000, env: {} })
  assert.deepEqual(res, { ok: false, failure: "not_configured" })
})

test("asks Groq for a JSON object and returns the content", async () => {
  let body: Record<string, unknown> = {}
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    body = JSON.parse(String(init.body))
    return new Response(JSON.stringify({ model: "openai/gpt-oss-120b", choices: [{ message: { content: '{"a":1}' } }] }), { status: 200 })
  }) as unknown as typeof fetch
  const res = await completeGroqClinicalJson({ messages, timeoutMs: 1000, env: { GROQ_API_KEY: "k" }, fetchImpl })
  assert.deepEqual(res, { ok: true, content: '{"a":1}', model: "openai/gpt-oss-120b" })
  assert.deepEqual(body.response_format, { type: "json_object" })
  assert.equal(body.temperature, 0.2)
})

test("falls through models on 429 and reports rate limiting", async () => {
  const seen: string[] = []
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    seen.push(JSON.parse(String(init.body)).model)
    return new Response("{}", { status: 429 })
  }) as unknown as typeof fetch
  const res = await completeGroqClinicalJson({ messages, timeoutMs: 1000, env: { GROQ_API_KEY: "k" }, fetchImpl })
  assert.equal(res.ok, false)
  assert.equal(!res.ok && res.failure, "rate_limited")
  assert.ok(seen.length >= 2)
  assert.match(publicGroqError("rate_limited"), /rate limit/i)
})

test("the timeout covers the whole model chain, not each model", async () => {
  const fetchImpl = ((_url: string, init: RequestInit) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))
    })) as unknown as typeof fetch
  const started = Date.now()
  const res = await completeGroqClinicalJson({ messages, timeoutMs: 400, env: { GROQ_API_KEY: "k" }, fetchImpl })
  assert.equal(!res.ok && res.failure, "timeout")
  assert.ok(Date.now() - started < 900, "should stop near the 400ms budget")
})
