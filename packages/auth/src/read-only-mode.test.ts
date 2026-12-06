import { afterEach, describe, expect, it } from "vitest"
import { clearReadOnlyCache, fetchReadOnlyMode, normaliseReadOnly, readOnlyApplies, readOnlyBody } from "./read-only-mode"

afterEach(() => clearReadOnlyCache())

describe("read-only mode", () => {
  it("blocks API writes only, and never sign-in, the console, webhooks, cron or probes", () => {
    expect(readOnlyApplies("POST", "/api/lab/results")).toBe(true)
    expect(readOnlyApplies("delete", "/api/hospital/patients/1")).toBe(true)
    expect(readOnlyApplies("GET", "/api/lab/results")).toBe(false)
    expect(readOnlyApplies("POST", "/hospital/patients")).toBe(false)
    for (const path of [
      "/api/auth/login",
      "/api/platform/facilities",
      "/api/billing/webhook/flutterwave",
      "/api/cron/billing-sweep",
      "/api/health/live",
      "/api/ready",
      "/api/csp-report",
    ]) {
      expect(readOnlyApplies("POST", path), path).toBe(false)
    }
    expect(readOnlyApplies("POST", "/api/authority")).toBe(true)
  })

  it("reads the flag, caches it, and fails open", async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      return new Response(JSON.stringify([{ value: { enabled: true, message: "Upgrading" } }]))
    }) as unknown as typeof fetch
    const opts = { supabaseUrl: "https://x.supabase.co", serviceKey: "k", fetchImpl }
    expect(await fetchReadOnlyMode({ ...opts, now: 1 })).toEqual({ enabled: true, message: "Upgrading" })
    expect(await fetchReadOnlyMode({ ...opts, now: 5_000 })).toEqual({ enabled: true, message: "Upgrading" })
    expect(calls).toBe(1)

    clearReadOnlyCache()
    const broken = (async () => {
      throw new Error("down")
    }) as unknown as typeof fetch
    expect(await fetchReadOnlyMode({ ...opts, fetchImpl: broken, now: 1 })).toEqual({ enabled: false, message: "" })
    clearReadOnlyCache()
    expect(await fetchReadOnlyMode({ supabaseUrl: undefined, serviceKey: undefined, fetchImpl, now: 1 }).then((s) => s.enabled)).toBe(false)
  })

  it("normalises stored values and words the refusal", () => {
    expect(normaliseReadOnly(null)).toEqual({ enabled: false, message: "" })
    expect(normaliseReadOnly({ enabled: "yes" })).toEqual({ enabled: false, message: "" })
    expect(readOnlyBody({ enabled: true, message: "" }).error).toMatch(/read-only/)
    expect(readOnlyBody({ enabled: true, message: "Back at 10:00" })).toEqual({ code: "READ_ONLY_MODE", error: "Back at 10:00" })
  })
})
