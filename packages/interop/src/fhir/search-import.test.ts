import { describe, expect, it } from "vitest"
import { dateBoundFilters, nextPageQuery, parseFhirSearch } from "./search"
import { decidePatientMatch, parseInboundEncounter, parseInboundPatient } from "./import"

const P = "22222222-2222-4222-8222-222222222222"

describe("parseFhirSearch", () => {
  it("parses supported parameters and paging", () => {
    const r = parseFhirSearch("Observation", new URLSearchParams(`patient=Patient/${P}&code=http://loinc.org|718-7&date=ge2026-11&_count=500`))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.plan.patient).toBe(P)
    expect(r.plan.code).toEqual({ system: "http://loinc.org", code: "718-7" })
    expect(r.plan.count).toBe(100)
    expect(dateBoundFilters(r.plan.date)).toEqual([{ op: "gte", value: "2026-11-01T00:00:00.000Z" }])
  })
  it("refuses unknown or modified parameters instead of ignoring them", () => {
    expect(parseFhirSearch("Patient", new URLSearchParams("address=Kampala")).ok).toBe(false)
    expect(parseFhirSearch("Patient", new URLSearchParams("name:exact=Ann")).ok).toBe(false)
    expect(parseFhirSearch("Encounter", new URLSearchParams("patient=not-a-uuid")).ok).toBe(false)
  })
  it("builds a next link only for a full page", () => {
    const params = new URLSearchParams("_count=2")
    const r = parseFhirSearch("Patient", params)
    if (!r.ok) throw new Error()
    expect(nextPageQuery(params, r.plan, 2)).toBe("_count=2&_offset=2")
    expect(nextPageQuery(params, r.plan, 1)).toBeNull()
  })
  it("eq on a day is a half-open day range", () => {
    expect(dateBoundFilters([{ op: "eq", value: "2026-11-30" }])).toEqual([
      { op: "gte", value: "2026-11-30T00:00:00.000Z" },
      { op: "lt", value: "2026-12-01T00:00:00.000Z" },
    ])
  })
})

describe("FHIR import", () => {
  const ugandaEmrPatient = {
    resourceType: "Patient",
    id: "emr-77",
    identifier: [
      { system: "http://ugandaemr.org/openmrs-id", value: "1000X" },
      { type: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0203", code: "NI" }] }, value: "cm12345678901a" },
    ],
    name: [{ use: "official", family: "Okello", given: ["John"] }],
    gender: "male",
    birthDate: "1985-03-04",
    telecom: [{ system: "phone", value: "+256772000000" }],
    address: [{ district: "Gulu" }],
  }
  it("extracts what Synapse stores and normalises the NIN", () => {
    const r = parseInboundPatient(ugandaEmrPatient)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value).toMatchObject({ sourceId: "emr-77", fullName: "John Okello", sex: "M", dob: "1985-03-04", nin: "CM12345678901A", district: "Gulu" })
  })
  it("rejects invalid R4 before anything is written", () => {
    const r = parseInboundPatient({ ...ugandaEmrPatient, gender: "M" })
    expect(r.ok).toBe(false)
  })
  it("decides link / create / review without auto-merging on name", () => {
    const parsed = parseInboundPatient(ugandaEmrPatient)
    if (!parsed.ok) throw new Error()
    const incoming = parsed.value
    expect(decidePatientMatch({ previouslyImportedId: P, incoming, candidates: [] }).action).toBe("link")
    expect(decidePatientMatch({ incoming, candidates: [] }).action).toBe("create")
    expect(decidePatientMatch({ incoming, candidates: [{ id: P, nin: "CM12345678901A", dob: "1985-03-04" }] })).toMatchObject({ action: "link", patientId: P })
    expect(decidePatientMatch({ incoming, candidates: [{ id: P, nin: "CM12345678901A", dob: "1990-01-01" }] }).action).toBe("review")
    expect(decidePatientMatch({ incoming, candidates: [{ id: P, nin: null, dob: "1985-03-04" }] }).action).toBe("review")
  })
  it("parses an Encounter against a partner or a local patient", () => {
    const enc = { resourceType: "Encounter", id: "v1", status: "finished", class: { system: "http://terminology.hl7.org/CodeSystem/v3-ActCode", code: "AMB" }, subject: { reference: "Patient/emr-77" }, period: { start: "2026-11-01T08:00:00+03:00" }, reasonCode: [{ text: "cough" }] }
    const r = parseInboundEncounter(enc)
    expect(r.ok && r.value).toMatchObject({ status: "completed", subject: { kind: "source", sourceId: "emr-77" }, visitDate: "2026-11-01T05:00:00.000Z" })
    const local = parseInboundEncounter({ ...enc, subject: { reference: `Patient/${P}` } })
    expect(local.ok && local.value.subject).toEqual({ kind: "local", id: P })
    expect(parseInboundEncounter({ ...enc, status: "entered-in-error" }).ok).toBe(false)
  })
})
