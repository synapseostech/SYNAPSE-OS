import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextResponse } from "next/server"

const { requireHospitalStaffContext, gateHospitalModule, dbFrom, runAi, inserts } = vi.hoisted(() => ({
  requireHospitalStaffContext: vi.fn(),
  gateHospitalModule: vi.fn(),
  dbFrom: vi.fn(),
  runAi: vi.fn(),
  inserts: [] as Array<{ table: string; row: Record<string, unknown> }>,
}))

vi.mock("../../../../lib/ai/gateway", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runAi: (...args: unknown[]) => runAi(...args),
}))

// Role groups the route now shares with the other lab screens (real module).
vi.mock("@/lib/lab/roles", () => import("../../../../lib/lab/roles"))

vi.mock("@/lib/hospital-dept", () => ({
  requireHospitalStaffContext: (...args: unknown[]) => requireHospitalStaffContext(...args),
}))

vi.mock("@/lib/hospital-shared", async () => {
  const { NextResponse } = await import("next/server")
  return {
    isContextError: (value: unknown): value is InstanceType<typeof NextResponse> => value instanceof NextResponse,
    gateHospitalModule: (...args: unknown[]) => gateHospitalModule(...args),
  }
})

vi.mock("@synapse/db/admin", () => ({
  supabaseAdmin: { from: (...args: unknown[]) => dbFrom(...args) },
}))

const TENANT = "11111111-1111-4111-8111-111111111111"
const RESULT = "22222222-2222-4222-8222-222222222222"
const ORDER = "33333333-3333-4333-8333-333333333333"

function staff(role = "lab_scientist") {
  return { userId: "user-1", email: "lab@example.test", role, tenantId: TENANT, hospitalId: TENANT, facilityType: "hospital", fullName: "Lab" }
}

function tableMock(handlers: Record<string, { data?: unknown; error?: unknown }>) {
  return (table: string) => {
    const handler = handlers[table] ?? { data: null, error: null }
    const api: Record<string, unknown> = {}
    const self = () => api
    for (const method of ["select", "eq", "in", "not", "order", "limit", "update"]) api[method] = vi.fn(self)
    api.insert = vi.fn((row: Record<string, unknown>) => {
      inserts.push({ table, row })
      return api
    })
    api.maybeSingle = vi.fn(async () => ({ data: handler.data ?? null, error: handler.error ?? null }))
    return api
  }
}

describe("POST /api/lab/interpretation", () => {
  beforeEach(() => {
    requireHospitalStaffContext.mockResolvedValue(staff())
    gateHospitalModule.mockResolvedValue(null)
    dbFrom.mockImplementation(tableMock({
      lab_results: { data: { id: RESULT, test_name: "WBC", result_value: "17.6", abnormal_flag: "H", is_critical: true, lab_order_id: ORDER } },
      lab_orders: { data: { id: ORDER, patient_id: "patient-1", encounter_id: "enc-1", panel_order_id: null } },
      patients: { data: { full_name: "Amina Nakato", mrn: "MRN-1", sex: "F", dob: "1990-01-01" } },
      lab_ai_interpretations: { data: { id: "interp-1", review_status: "accepted" } },
    }))
    inserts.length = 0
    runAi.mockResolvedValue({
      ok: true,
      provider: "groq",
      model: "openai/gpt-oss-120b",
      content: JSON.stringify({ summary: "Marked leukocytosis.", pattern: "Leukocytosis", possibleRelevance: "May be consistent with infection.", suggestedFollowUp: ["Blood film"], caveats: [] }),
      latencyMs: 5,
      attempts: [],
      identifiersRemoved: 1,
    })
  })
  afterEach(() => vi.resetModules())

  it("returns structured lab analysis and never grants verify/release authority", async () => {
    const { POST } = await import("./route")
    const res = await POST(new Request("https://os.test/api/lab/interpretation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resultId: RESULT }),
    }) as never)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.label).toMatch(/Does not verify or release/)
    expect(json.recommendation.task).toBe("lab_interpretation")
    expect(json.analysis.summary).toBeTruthy()
    expect(json.analysis.provenance).toBeTruthy()
  })

  it("rejects forbidden AI authority actions and caller-supplied foreign tenants", async () => {
    const { POST } = await import("./route")
    const forbidden = await POST(new Request("https://os.test/api/lab/interpretation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resultId: RESULT, forbiddenAction: "release_lab_result" }),
    }) as never)
    expect(forbidden.status).toBe(403)

    const tenant = await POST(new Request("https://os.test/api/lab/interpretation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resultId: RESULT, tenantId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }),
    }) as never)
    expect(tenant.status).toBe(403)
  })

  it("runs the rules, sends no name, stores the interpretation for review", async () => {
    const { POST } = await import("./route")
    const res = await POST(new Request("https://os.test/api/lab/interpretation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resultId: RESULT }),
    }) as never)
    const json = await res.json()
    expect(json.interpretationId).toBe("interp-1")
    expect(json.provider).toBe("groq")
    expect(json.analysis.summary).toBe("Marked leukocytosis.")
    expect(json.analysis.critical_findings.length).toBeGreaterThan(0)
    const call = runAi.mock.calls[0][0] as { feature: string; known: string[]; messages: Array<{ content: string }> }
    expect(call.feature).toBe("lab_interpretation")
    expect(call.known).toEqual(["Amina Nakato", "MRN-1"])
    const saved = inserts.find((i) => i.table === "lab_ai_interpretations")
    expect(saved?.row).toMatchObject({ tenant_id: TENANT, lab_order_id: ORDER, lab_result_id: RESULT, prompt_version: "lab.interpret.v1" })
    expect(saved?.row).not.toHaveProperty("review_status")
  })

  it("still answers from the rules when the AI is down", async () => {
    runAi.mockResolvedValueOnce({ ok: false, failure: "not_configured", latencyMs: 0, attempts: [], identifiersRemoved: 0 })
    const { POST } = await import("./route")
    const res = await POST(new Request("https://os.test/api/lab/interpretation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resultId: RESULT }),
    }) as never)
    const json = await res.json()
    expect(res.status).toBe(200)
    expect(json.fallback).toBe(true)
    expect(json.aiFailure).toBe("not_configured")
    expect(json.analysis.summary).toMatch(/finding/)
  })
})

describe("PATCH /api/lab/interpretation", () => {
  beforeEach(() => {
    gateHospitalModule.mockResolvedValue(null)
    dbFrom.mockImplementation(tableMock({ lab_ai_interpretations: { data: { id: "interp-1", review_status: "accepted" } } }))
  })
  afterEach(() => vi.resetModules())

  it("lets a scientist accept, and refuses a clinician", async () => {
    const { PATCH } = await import("./route")
    const req = () => new Request("https://os.test/api/lab/interpretation", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ interpretationId: "interp-1", decision: "accepted" }),
    }) as never
    requireHospitalStaffContext.mockResolvedValue(staff("lab_scientist"))
    const ok = await PATCH(req())
    expect(ok.status).toBe(200)
    expect((await ok.json()).reviewStatus).toBe("accepted")
    requireHospitalStaffContext.mockResolvedValue(staff("doctor"))
    expect((await PATCH(req())).status).toBe(403)
  })
})
