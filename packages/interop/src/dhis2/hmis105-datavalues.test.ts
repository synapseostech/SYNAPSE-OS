import { describe, expect, it } from "vitest"
import { buildHmis105Report } from "./hmis105"
import { hmis105ToDataValues, isDhis2Uid } from "./hmis105-datavalues"
import { parseDhis2ImportSummary } from "./import-summary"
import { createDhis2Adapter } from "../adapters/dhis2"

const report = buildHmis105Report("202611", [
  { encounter_id: "e1", stem_code: "1F40.Z", certainty: "confirmed", visit_date: "2026-11-03", dob: "2023-01-01", sex: "F" },
  { encounter_id: "e2", stem_code: "1F40.0", certainty: "confirmed", visit_date: "2026-11-04", dob: "1990-01-01", sex: "M" },
  { encounter_id: "e3", stem_code: "CA40.Z", certainty: "confirmed", visit_date: "2026-11-04", dob: "1990-01-01", sex: "M" },
])

describe("HMIS 105 → DHIS2 data values", () => {
  it("uses mapped data elements and category option combos, and reports unmapped cells", () => {
    const r = hmis105ToDataValues(report, "OrgUnit0001", [
      { categoryKey: "malaria_confirmed", ageBand: "29d_4y", sex: "F", dataElement: "DeMalaria01", categoryOptionCombo: "CocU5Female" },
      { categoryKey: "malaria_confirmed", ageBand: "5_59y", sex: "M", dataElement: "DeMalaria01", categoryOptionCombo: "Coc5to59Mal" },
    ])
    expect(r.values).toEqual([
      { dataElement: "DeMalaria01", orgUnit: "OrgUnit0001", period: "202611", value: "1", categoryOptionCombo: "CocU5Female" },
      { dataElement: "DeMalaria01", orgUnit: "OrgUnit0001", period: "202611", value: "1", categoryOptionCombo: "Coc5to59Mal" },
    ])
    expect(r.unmapped).toEqual([{ categoryKey: "pneumonia", ageBand: "5_59y", sex: "M", count: 1 }])
    expect(r.mappedCases).toBe(2)
  })
  it("a total-only mapping sends one value per line", () => {
    const r = hmis105ToDataValues(report, "OrgUnit0001", [{ categoryKey: "malaria_confirmed", ageBand: "*", sex: "*", dataElement: "DeMalaria01" }])
    expect(r.values).toEqual([{ dataElement: "DeMalaria01", orgUnit: "OrgUnit0001", period: "202611", value: "2" }])
  })
  it("recognises DHIS2 uids", () => {
    expect(isDhis2Uid("DeMalaria01")).toBe(true)
    expect(isDhis2Uid("DE_MALARIA")).toBe(false)
  })
})

describe("DHIS2 import summary", () => {
  it("reads both the WebMessage and bare ImportSummary shapes", () => {
    expect(parseDhis2ImportSummary({ httpStatus: "OK", status: "OK", response: { status: "SUCCESS", importCount: { imported: 2, updated: 1, ignored: 0 } } }))
      .toMatchObject({ status: "SUCCESS", accepted: true, counts: { imported: 2, updated: 1 } })
    expect(parseDhis2ImportSummary({ status: "WARNING", importCount: { imported: 1, ignored: 1 }, conflicts: [{ object: "DeX", value: "Data element not found" }] }).accepted).toBe(false)
  })
  it("live push treats HTTP 200 with conflicts as a failure and sends dryRun", async () => {
    const urls: string[] = []
    globalThis.fetch = (async (url: string) => {
      urls.push(url)
      return new Response(JSON.stringify({ status: "WARNING", response: { status: "WARNING", importCount: { imported: 0, ignored: 1 }, conflicts: [{ object: "X", value: "Period locked" }] } }), { status: 200 })
    }) as typeof fetch
    const a = createDhis2Adapter({ mode: "live", baseUrl: "https://dhis2.example", auth: { type: "token", token: "t" } })
    const r = await a.pushDataValueSet([{ dataElement: "DeMalaria01", orgUnit: "OrgUnit0001", period: "202611", value: "1" }], "202611", "OrgUnit0001", { dryRun: true })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe("DHIS2_IMPORT_CONFLICT")
    expect(urls[0]).toContain("dryRun=true")
  })
})
