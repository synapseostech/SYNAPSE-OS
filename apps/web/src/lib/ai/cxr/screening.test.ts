import { describe, expect, it } from "vitest"
import { cxrThreshold, normaliseCadResponse, screenChestXray, toUnit } from "./screening"
import type { AiCallLogRow } from "../gateway/gateway"

const env = { CXR_AI_URL: "https://cad.example.test/v1/analyse", CXR_AI_KEY: "k", CXR_AI_VENDOR: "qxr" }
const png = () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" })

function reply(status: number, body: unknown, seen: Array<{ url: string; init: RequestInit }> = []) {
  return (async (url: string, init: RequestInit) => {
    seen.push({ url, init })
    return new Response(JSON.stringify(body), { status })
  }) as unknown as typeof fetch
}

describe("toUnit / threshold", () => {
  it("reads 0–1 and 0–100 scores and rejects nonsense", () => {
    expect(toUnit(0.72)).toBe(0.72)
    expect(toUnit(72)).toBe(0.72)
    expect(toUnit("60")).toBe(0.6)
    expect(toUnit(-1)).toBeNull()
    expect(toUnit(250)).toBeNull()
    expect(cxrThreshold({ CXR_TB_THRESHOLD: "60" })).toBe(0.6)
    expect(cxrThreshold({})).toBe(0.5)
  })
})

describe("normaliseCadResponse", () => {
  it("reads flat, nested and list shapes", () => {
    expect(normaliseCadResponse({ tb_score: 81, abnormality_score: 0.9, version: "4.1" })).toMatchObject({ tbScore: 0.81, abnormalityScore: 0.9, modelVersion: "4.1" })
    expect(normaliseCadResponse({ scores: { tuberculosis: { score: 0.33 } } })?.tbScore).toBe(0.33)
    const listed = normaliseCadResponse({ findings: [{ label: "consolidation", score: 0.4 }, { name: "TB", probability: 0.77 }, { label: "nodule", score: 0.9 }] })
    expect(listed?.tbScore).toBe(0.77)
    expect(listed?.findings[0]).toEqual({ label: "nodule", score: 0.9 })
  })

  it("returns null when there is no TB score, and drops a non-https heatmap", () => {
    expect(normaliseCadResponse({ findings: [{ label: "cardiomegaly", score: 0.8 }] })).toBeNull()
    expect(normaliseCadResponse(null)).toBeNull()
    expect(normaliseCadResponse({ tb: 0.2, heatmap_url: "javascript:alert(1)" })?.heatmapUrl).toBeNull()
  })
})

describe("screenChestXray", () => {
  it("sends the image with the key, compares with the threshold, and logs metadata", async () => {
    const seen: Array<{ url: string; init: RequestInit }> = []
    const logs: AiCallLogRow[] = []
    const out = await screenChestXray({
      image: png(),
      env: { ...env, CXR_TB_THRESHOLD: "0.6" },
      fetchImpl: reply(200, { tb_score: 72, model_version: "qXR-4" }, seen),
      logger: async (row) => { logs.push(row) },
      context: { tenantId: "t1", userId: "u1" },
    })
    expect(out).toMatchObject({ ok: true, vendor: "qxr", tbScore: 0.72, threshold: 0.6, aboveThreshold: true, modelVersion: "qXR-4" })
    expect(seen[0].url).toBe(env.CXR_AI_URL)
    expect((seen[0].init.headers as Record<string, string>).authorization).toBe("Bearer k")
    expect((seen[0].init.body as FormData).get("file")).toBeInstanceOf(Blob)
    expect(logs[0]).toMatchObject({ feature: "imaging_assist", provider: "qxr", success: true, tenant_id: "t1" })
  })

  it("supports a vendor key header, and reports refusals and bad answers", async () => {
    const seen: Array<{ url: string; init: RequestInit }> = []
    await screenChestXray({ image: png(), env: { ...env, CXR_AI_AUTH_HEADER: "X-Api-Key" }, fetchImpl: reply(200, { tb: 0.1 }, seen), logger: async () => {} })
    expect((seen[0].init.headers as Record<string, string>)["x-api-key"]).toBe("k")
    expect(await screenChestXray({ image: png(), env, fetchImpl: reply(401, {}), logger: async () => {} })).toMatchObject({ ok: false, failure: "auth" })
    expect(await screenChestXray({ image: png(), env, fetchImpl: reply(200, { hello: 1 }), logger: async () => {} })).toMatchObject({ ok: false, failure: "invalid_response" })
  })

  it("refuses without configuration, oversize images and wrong types, without calling out", async () => {
    let called = false
    const fetchImpl = (async () => { called = true; return new Response("{}") }) as unknown as typeof fetch
    expect(await screenChestXray({ image: png(), env: {}, fetchImpl })).toMatchObject({ ok: false, failure: "not_configured" })
    expect(await screenChestXray({ image: new Blob([new Uint8Array(4 * 1024 * 1024 + 1)], { type: "image/png" }), env, fetchImpl })).toMatchObject({ ok: false, failure: "too_large" })
    expect(await screenChestXray({ image: new Blob(["x"], { type: "application/pdf" }), env, fetchImpl })).toMatchObject({ ok: false, failure: "unsupported_type" })
    expect(called).toBe(false)
  })
})
