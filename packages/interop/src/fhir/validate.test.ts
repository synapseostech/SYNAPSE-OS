import { describe, expect, it } from "vitest"
import { validateR4 } from "./validate"
import { intersectScopes, normaliseGrantedScopes, parseScope, parseScopes, scopeAllows } from "./scopes"

describe("validateR4", () => {
  it("accepts a valid Patient", () => {
    expect(validateR4({ resourceType: "Patient", id: "p1", gender: "female", birthDate: "1990-02-03", name: [{ text: "A B" }] })).toEqual([])
  })
  it("rejects unknown elements, bad bindings, wrong cardinality and missing required", () => {
    const issues = validateR4({ resourceType: "Encounter", id: "e1", status: "open", metaTenant: "t", type: { text: "x" } })
    const paths = issues.map((i) => i.path)
    expect(paths).toEqual(expect.arrayContaining(["metaTenant", "status", "type", "class"]))
  })
  it("enforces one medication[x] on MedicationRequest", () => {
    const base = { resourceType: "MedicationRequest", status: "active", intent: "order", subject: { reference: "Patient/1" } }
    expect(validateR4(base).some((i) => i.path === "medicationCodeableConcept")).toBe(true)
    expect(validateR4({ ...base, medicationCodeableConcept: { text: "Amoxicillin" } })).toEqual([])
  })
  it("rejects two value[x] variants and empty values", () => {
    const issues = validateR4({ resourceType: "Observation", status: "final", code: { text: "Hb" }, valueString: "1", valueQuantity: { value: 1 }, note: [] })
    expect(issues.length).toBeGreaterThanOrEqual(2)
  })
})

describe("SMART scopes", () => {
  it("parses v1 and v2", () => {
    expect([...parseScope("system/Patient.read")!.interactions]).toEqual(["read", "search"])
    expect([...parseScope("system/Observation.rs")!.interactions]).toEqual(["read", "search"])
    expect(parseScope("system/Patient.dr")).toBeNull()
  })
  it("checks access and normalises grants", () => {
    const g = parseScopes("system/*.read")
    expect(scopeAllows(g, "Condition", "search")).toBe(true)
    expect(scopeAllows(g, "Patient", "create")).toBe(false)
    expect(normaliseGrantedScopes(["system/Patient.write", "system/Observation.write", "user/*.read"])).toEqual({
      granted: ["system/Patient.write"], refused: ["system/Observation.write", "user/*.read"],
    })
    expect(intersectScopes("system/Patient.read x", ["system/Patient.read"])).toEqual(["system/Patient.read"])
  })
})
