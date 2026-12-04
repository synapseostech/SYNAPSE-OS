import { describe, expect, it } from "vitest"
import {
  NATIONAL_DESCRIPTORS, connectionState, createCphlAdapter, createEfrisAdapter, createInsurerAdapter, createNiraAdapter,
  buildT109Invoice, isSuppressed, validateNin, type NationalConnectionConfig,
} from "./index"

const base = (mode: NationalConnectionConfig["mode"], extra: Partial<NationalConnectionConfig> = {}): NationalConnectionConfig => ({
  tenantId: "t1", mode, config: {}, secrets: {}, now: () => new Date("2026-12-02T08:00:00Z"), ...extra,
})

describe("connection states", () => {
  it("disabled, sandbox, needs credentials, spec pending, ready", () => {
    expect(connectionState(NATIONAL_DESCRIPTORS.nira, base("disabled"))).toBe("disabled")
    expect(connectionState(NATIONAL_DESCRIPTORS.nira, base("sandbox"))).toBe("sandbox")
    expect(connectionState(NATIONAL_DESCRIPTORS.nira, base("live"))).toBe("needs_credentials")
    expect(connectionState(NATIONAL_DESCRIPTORS.nira, base("live", { config: { endpoint_url: "https://x", institution_code: "I" }, secrets: { client_id: "a", client_secret: "b" } }))).toBe("live_spec_pending")
    expect(connectionState(NATIONAL_DESCRIPTORS.efris, base("live", { config: { tin: "1000000000", device_no: "D", legal_name: "L", endpoint_url: "http://ome" } }))).toBe("ready")
  })
})

describe("NIRA", () => {
  it("validates NIN format and answers deterministically in sandbox", async () => {
    expect(validateNin("CM12345678901A")).toBeNull()
    expect(validateNin("12345")).not.toBeNull()
    const a = createNiraAdapter(base("sandbox"))
    const ok = await a.verifyIdentity({ nin: "CM12345678901A", surname: "Okello", givenNames: "John", requestedBy: "u1" })
    expect(ok.ok && ok.data).toMatchObject({ status: "match", sandbox: true })
    const nf = await a.verifyIdentity({ nin: "CM1234567890000", surname: "O", givenNames: "J", requestedBy: "u1" })
    expect(nf.ok).toBe(false) // 15 chars → invalid
    const missing = await a.verifyIdentity({ nin: "CM1234567X0000", surname: "O", givenNames: "J", requestedBy: "u1" })
    expect(missing.ok && missing.data.status).toBe("nin_not_found")
  })
  it("live refuses without credentials and never calls out", async () => {
    let called = false
    const a = createNiraAdapter(base("live", { fetchImpl: (async () => { called = true; return new Response("{}") }) as typeof fetch }))
    const r = await a.verifyIdentity({ nin: "CM12345678901A", surname: "O", givenNames: "J", requestedBy: "u1" })
    expect(r.ok === false && r.code).toBe("NEEDS_CREDENTIALS")
    expect(called).toBe(false)
  })
})

describe("CPHL", () => {
  it("submits a referral and returns LOINC-coded sandbox results", async () => {
    const a = createCphlAdapter(base("sandbox"))
    const bad = await a.submitReferral({ labOrderId: "lo1", formNumber: "VL1234", test: "EID_PCR", sampleType: "plasma", collectedAt: "2026-12-01T08:00:00Z", programmeNumber: "EID-1", sex: "F" })
    expect(bad.ok).toBe(false)
    const sent = await a.submitReferral({ labOrderId: "lo1", formNumber: "VL1234", test: "HIV_VL", sampleType: "plasma", collectedAt: "2026-12-01T08:00:00Z", programmeNumber: "ART-1", sex: "F" })
    if (!sent.ok) throw new Error(sent.message)
    const res = await a.fetchResults([sent.data.referralId])
    expect(res.ok && res.data[0]).toMatchObject({ loinc: "25836-8", labOrderId: "lo1", sandbox: true })
    expect(isSuppressed(999)).toBe(true)
    expect(isSuppressed(1000)).toBe(false)
  })
})

describe("Insurer", () => {
  it("scrubs before sending and never sends a failing claim", async () => {
    let calls = 0
    const live = createInsurerAdapter(base("live", {
      config: { insurer_code: "JUB", endpoint_url: "https://payer/fhir", provider_id: "P1" }, secrets: { api_token: "tok" },
      fetchImpl: (async () => { calls++; return new Response(JSON.stringify({ resourceType: "ClaimResponse", id: "cr1", outcome: "complete" }), { status: 201 }) }) as typeof fetch,
    }))
    const claim = { use: "claim" as const, claimId: "c1", memberNumber: "M1", patientRef: "Patient/p", diagnoses: [{ display: "Malaria", stemCode: "1F40", verified: true }], lines: [{ code: "consult", display: "Consultation", quantity: 1, unitPriceUgx: 20000, kind: "service" as const }], eligibilityConfirmed: false, createdAt: "2026-12-02T08:00:00Z" }
    const blocked = await live.submitClaim(claim)
    expect(blocked.ok === false && blocked.code).toBe("CLAIM_SCRUB_FAILED")
    expect(calls).toBe(0)
    const sent = await live.submitClaim({ ...claim, eligibilityConfirmed: true })
    expect(sent.ok && sent.data).toMatchObject({ status: "approved", reference: "cr1", sandbox: false })
    expect(calls).toBe(1)
  })
  it("sandbox eligibility is deterministic", async () => {
    const a = createInsurerAdapter(base("sandbox"))
    const yes = await a.checkEligibility({ memberNumber: "M1", serviceDate: "2026-12-02", patientRef: "Patient/p" })
    const no = await a.checkEligibility({ memberNumber: "X1", serviceDate: "2026-12-02", patientRef: "Patient/p" })
    expect(yes.ok && yes.data.eligible).toBe(true)
    expect(no.ok && no.data.eligible).toBe(false)
  })
})

describe("EFRIS", () => {
  const sale = { saleId: "s-1", issuedAt: "2026-12-02T08:00:00Z", operator: "cashier", payment: "mobile_money" as const, lines: [
    { itemCode: "AMOX500", name: "Amoxicillin 500mg", quantity: 2, unitOfMeasure: "PP", unitPriceUgx: 5900, tax: "standard" as const, goodsCategoryId: "51101500" },
    { itemCode: "ORS", name: "ORS sachet", quantity: 1, unitOfMeasure: "PP", unitPriceUgx: 1000, tax: "exempt" as const, goodsCategoryId: "51191900" },
  ] }
  it("builds T109 with VAT extracted from tax-inclusive prices", () => {
    const inv = buildT109Invoice(sale, { tin: "1000000000", legalName: "Demo Pharmacy", deviceNo: "D1" })
    expect(inv.summary).toMatchObject({ grossAmount: "12800.00", taxAmount: "1800.00", netAmount: "11000.00", itemCount: "2" })
    expect(inv.basicInformation.issuedDate).toBe("2026-12-02 11:00:00")
    expect(inv.payWay[0]!.paymentMode).toBe("105")
  })
  it("sandbox returns an FDN; live parses URA's response", async () => {
    const sbx = await createEfrisAdapter(base("sandbox")).fiscaliseSale(sale)
    expect(sbx.ok && sbx.data.fdn.startsWith("SBX")).toBe(true)
    const content = Buffer.from(JSON.stringify({ basicInformation: { invoiceNo: "3210000001", antifakeCode: "12345678901234567890" }, summary: { qrCode: "QR" } })).toString("base64")
    const live = createEfrisAdapter(base("live", {
      config: { tin: "1000000000", device_no: "D1", legal_name: "Demo", endpoint_url: "http://ome/efristcs/ws/tcsapp/getInformation" },
      fetchImpl: (async (_u: string, init: RequestInit) => {
        const env = JSON.parse(String(init.body))
        expect(env.globalInfo.interfaceCode).toBe("T109")
        return new Response(JSON.stringify({ returnStateInfo: { returnCode: "00", returnMessage: "SUCCESS" }, data: { content } }))
      }) as unknown as typeof fetch,
    }))
    const r = await live.fiscaliseSale(sale)
    expect(r.ok && r.data).toMatchObject({ fdn: "3210000001", verificationCode: "12345678901234567890", sandbox: false })
  })
})
