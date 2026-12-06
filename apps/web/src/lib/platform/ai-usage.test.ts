import { describe, expect, it } from "vitest"
import { percentile, summariseAiUsage, type AiLogRow } from "./ai-usage"

const row = (over: Partial<AiLogRow>): AiLogRow => ({
  created_at: "2026-12-06T08:00:00Z",
  feature: "diagnose",
  provider: "groq",
  model: "m",
  success: true,
  failure: null,
  latency_ms: 100,
  tenant_id: null,
  identifiers_removed: 0,
  ...over,
})

describe("summariseAiUsage", () => {
  it("counts calls, success, latency and failures by feature, provider and facility", () => {
    const rows = [
      row({ latency_ms: 100, identifiers_removed: 2, tenant_id: "t1" }),
      row({ latency_ms: 300, tenant_id: "t1" }),
      row({ success: false, failure: "timeout", latency_ms: 9000, provider: "gemini" }),
      row({ feature: "lab_interpretation", success: false, failure: "disabled", provider: null, latency_ms: 0, created_at: "2026-12-05T10:00:00Z" }),
    ]
    const s = summariseAiUsage(rows, 7, new Date("2026-12-06T12:00:00Z"))
    expect(s.calls).toBe(4)
    expect(s.ok).toBe(2)
    expect(s.successRate).toBe(0.5)
    expect(s.p50Ms).toBe(100)
    expect(s.p95Ms).toBe(300)
    expect(s.identifiersRemoved).toBe(2)
    expect(s.switchedOff).toBe(1)
    expect(s.lastCallAt).toBe("2026-12-06T08:00:00Z")
    expect(s.byFeature[0]).toMatchObject({ key: "diagnose", calls: 3, ok: 2, failures: { timeout: 1 } })
    expect(s.byProvider.map((g) => g.key)).toEqual(["groq", "gemini"])
    expect(s.byTenant).toHaveLength(1)
    expect(s.daily).toHaveLength(7)
    expect(s.daily.at(-1)).toEqual({ day: "2026-12-06", calls: 3, failed: 1 })
    expect(s.daily.at(-2)).toEqual({ day: "2026-12-05", calls: 1, failed: 1 })
  })

  it("handles no data", () => {
    const s = summariseAiUsage([], 3, new Date("2026-12-06T00:00:00Z"))
    expect(s).toMatchObject({ calls: 0, successRate: null, p50Ms: null, lastCallAt: null })
    expect(percentile([], 50)).toBeNull()
  })
})
