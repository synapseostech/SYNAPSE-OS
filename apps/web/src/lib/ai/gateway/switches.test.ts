import { afterEach, describe, expect, it } from "vitest"
import { runAi, type AiCallLogRow } from "./gateway"
import { checkAiSwitch, clearAiSwitchCache, decideSwitch, switchForFeature, type SwitchRow } from "./switches"
import { transcribeAudio } from "./transcribe"
import { screenChestXray } from "../cxr/screening"

const T1 = "11111111-1111-4111-8111-111111111111"
const T2 = "22222222-2222-4222-8222-222222222222"
const off = (feature_key: string, tenant_id: string | null = null): SwitchRow => ({ feature_key, tenant_id, is_enabled: false })

afterEach(() => clearAiSwitchCache())

describe("AI kill switches", () => {
  it("maps every gateway feature it covers to one switch", () => {
    expect(switchForFeature("diagnose")).toBe("clinical")
    expect(switchForFeature("transcribe")).toBe("scribe")
    expect(switchForFeature("scribe_soap")).toBe("scribe")
    expect(switchForFeature("imaging_assist")).toBe("imaging")
    expect(switchForFeature("lab_interpretation")).toBe("lab")
    expect(switchForFeature("demo")).toBe("demo")
  })

  it("a platform switch turns a feature off everywhere; a facility switch only there", () => {
    expect(decideSwitch("diagnose", T1, [off("ai.clinical")])).toMatchObject({ disabled: true, scope: "platform" })
    expect(decideSwitch("diagnose", T1, [off("ai.clinical", T1)])).toMatchObject({ disabled: true, scope: "facility" })
    expect(decideSwitch("diagnose", T2, [off("ai.clinical", T1)])).toEqual({ disabled: false })
    expect(decideSwitch("diagnose", T1, [off("ai.lab")])).toEqual({ disabled: false })
    expect(decideSwitch("lab_interpretation", null, [off("ai.all")])).toMatchObject({ disabled: true, switch: "all" })
    expect(decideSwitch("diagnose", T1, [{ feature_key: "ai.clinical", tenant_id: null, is_enabled: true }])).toEqual({ disabled: false })
  })

  it("caches per facility and keeps AI on when the switches cannot be read", async () => {
    let reads = 0
    const loader = async () => {
      reads += 1
      return [off("ai.scribe", T1)]
    }
    expect((await checkAiSwitch("transcribe", T1, loader, 1_000)).disabled).toBe(true)
    expect((await checkAiSwitch("transcribe", T1, loader, 2_000)).disabled).toBe(true)
    expect(reads).toBe(1)
    expect((await checkAiSwitch("transcribe", T1, loader, 40_000)).disabled).toBe(true)
    expect(reads).toBe(2)

    clearAiSwitchCache()
    const broken = async () => {
      throw new Error("db down")
    }
    expect((await checkAiSwitch("diagnose", T2, broken)).disabled).toBe(false)
  })

  it("runAi refuses a switched-off feature without calling a provider, and logs it", async () => {
    const logs: AiCallLogRow[] = []
    let fetched = 0
    const result = await runAi({
      feature: "diagnose",
      messages: [{ role: "user", content: "fever" }],
      context: { tenantId: T1 },
      env: { GROQ_API_KEY: "k" },
      fetchImpl: (async () => {
        fetched += 1
        return new Response("{}")
      }) as unknown as typeof fetch,
      logger: async (row) => void logs.push(row),
      switchLoader: async () => [off("ai.clinical", T1)],
    })
    expect(result).toMatchObject({ ok: false, failure: "disabled" })
    expect(fetched).toBe(0)
    expect(logs[0]).toMatchObject({ feature: "diagnose", success: false, failure: "disabled", tenant_id: T1 })
  })

  it("transcription and chest X-ray screening obey their switches", async () => {
    const t = await transcribeAudio({
      audio: new Blob(["x"], { type: "audio/webm" }),
      context: { tenantId: T1 },
      env: { GROQ_API_KEY: "k" },
      logger: async () => undefined,
      switchLoader: async () => [off("ai.scribe")],
    })
    expect(t).toMatchObject({ ok: false, failure: "disabled" })
    clearAiSwitchCache()

    const c = await screenChestXray({
      image: new Blob(["x"], { type: "image/png" }),
      context: { tenantId: T1 },
      env: { CXR_AI_URL: "https://cad.example", CXR_AI_KEY: "k" },
      logger: async () => undefined,
      switchLoader: async () => [off("ai.imaging", T1)],
    })
    expect(c).toMatchObject({ ok: false, failure: "disabled" })
  })
})
