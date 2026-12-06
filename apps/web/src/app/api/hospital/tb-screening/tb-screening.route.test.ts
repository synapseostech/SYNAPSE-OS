import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextResponse } from "next/server"

const { ctxMock, dbFrom, screen, inserts, updates } = vi.hoisted(() => ({
  ctxMock: vi.fn(),
  dbFrom: vi.fn(),
  screen: vi.fn(),
  inserts: [] as Array<{ table: string; row: Record<string, unknown> }>,
  updates: [] as Array<Record<string, unknown>>,
}))

vi.mock("@/lib/hospital-dept", () => ({ requireHospitalStaffContext: () => ctxMock() }))
vi.mock("@/lib/hospital-shared", () => ({
  isContextError: (v: unknown) => v instanceof NextResponse,
  logHospitalAudit: vi.fn(async () => undefined),
}))
vi.mock("@/lib/rate-limit", () => ({ rateLimiters: { ai: {} }, checkRateLimit: async () => ({ success: true }) }))
vi.mock("@synapse/db/admin", () => ({ supabaseAdmin: { from: (t: string) => dbFrom(t) } }))
vi.mock("../../../../lib/ai/cxr/screening", async (orig) => ({
  ...(await orig<object>()),
  screenChestXray: (...a: unknown[]) => screen(...a),
}))

const TENANT = "11111111-1111-4111-8111-111111111111"
const PATIENT = "22222222-2222-4222-8222-222222222222"

function table(name: string, found: Record<string, unknown> | null) {
  const api: Record<string, unknown> = {}
  for (const m of ["select", "eq", "order", "limit"]) api[m] = vi.fn(() => api)
  api.insert = vi.fn((row: Record<string, unknown>) => { inserts.push({ table: name, row }); return api })
  api.update = vi.fn((row: Record<string, unknown>) => { updates.push(row); return api })
  api.maybeSingle = vi.fn(async () => ({ data: found, error: null }))
  return api
}

function form(fields: Record<string, string | Blob | string[]>) {
  const f = new FormData()
  for (const [k, v] of Object.entries(fields)) {
    if (Array.isArray(v)) v.forEach((x) => f.append(k, x))
    else f.append(k, v)
  }
  return new Request("https://os.test/api/hospital/tb-screening", { method: "POST", body: f }) as never
}

beforeEach(() => {
  inserts.length = 0
  updates.length = 0
  ctxMock.mockResolvedValue({ userId: "u1", role: "radiographer", tenantId: TENANT, hospitalId: TENANT, facilityType: "hospital" })
  dbFrom.mockImplementation((t: string) => table(t, t === "patients" ? { id: PATIENT, dob: "1980-01-01" } : { id: "scr-1", review_status: "presumptive_tb", next_step: "GeneXpert MTB/RIF Ultra on sputum" }))
})
afterEach(() => vi.resetModules())

describe("POST /api/hospital/tb-screening", () => {
  it("screens, stores the score and flags presumptive TB above threshold", async () => {
    screen.mockResolvedValue({ ok: true, vendor: "qxr", threshold: 0.5, aboveThreshold: true, latencyMs: 9, tbScore: 0.81, abnormalityScore: 0.9, findings: [], modelVersion: "4", heatmapUrl: null })
    const { POST } = await import("./route")
    const res = await POST(form({ image: new Blob(["x"], { type: "image/png" }), patientId: PATIENT, symptoms: ["cough_2_weeks", "bogus"] }))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json).toMatchObject({ screeningId: "scr-1", aboveThreshold: true, tbScore: 0.81 })
    expect(json.nextStep).toMatch(/GeneXpert/)
    expect(inserts[0].row).toMatchObject({ tenant_id: TENANT, patient_id: PATIENT, status: "scored", above_threshold: true, symptoms: ["cough_2_weeks"] })
  })

  it("says so plainly when no CAD service is connected, and stores nothing", async () => {
    screen.mockResolvedValue({ ok: false, vendor: "cad", failure: "not_configured", latencyMs: 0 })
    const { POST } = await import("./route")
    const res = await POST(form({ image: new Blob(["x"], { type: "image/png" }), patientId: PATIENT }))
    expect(res.status).toBe(503)
    expect(inserts).toHaveLength(0)
  })

  it("refuses roles outside imaging and clinical care, and bad ids", async () => {
    const { POST } = await import("./route")
    ctxMock.mockResolvedValueOnce({ userId: "u1", role: "cashier", tenantId: TENANT })
    expect((await POST(form({ image: new Blob(["x"]), patientId: PATIENT }))).status).toBe(403)
    expect((await POST(form({ image: new Blob(["x"]), patientId: "nope" }))).status).toBe(400)
  })
})

describe("PATCH /api/hospital/tb-screening/[id]", () => {
  const req = (body: unknown) => new Request("https://os.test/x", { method: "PATCH", body: JSON.stringify(body) }) as never
  const params = { params: Promise.resolve({ id: "scr-1" }) }

  it("lets a clinician mark presumptive TB, with GeneXpert as the default next step", async () => {
    ctxMock.mockResolvedValue({ userId: "u2", role: "clinical_officer", tenantId: TENANT })
    const { PATCH } = await import("./[id]/route")
    const res = await PATCH(req({ decision: "presumptive_tb" }), params)
    expect(res.status).toBe(200)
    expect(updates[0]).toMatchObject({ review_status: "presumptive_tb", next_step: "GeneXpert MTB/RIF Ultra on sputum", reviewed_by: "u2" })
  })

  it("does not let a radiographer decide", async () => {
    const { PATCH } = await import("./[id]/route")
    expect((await PATCH(req({ decision: "presumptive_tb" }), params)).status).toBe(403)
  })
})
