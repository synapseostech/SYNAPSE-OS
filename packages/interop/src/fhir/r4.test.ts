import { describe, expect, it } from "vitest"
import { buildCapabilityStatement, PROVEN_FHIR_RESOURCES, isProvenFhirResource, classifyFhirHttpType } from "./r4"

describe("FHIR CapabilityStatement truth", () => {
  it("advertises exactly the served resources, with SMART security and create only on Patient/Encounter", () => {
    const statement = buildCapabilityStatement(new Date("2026-12-02T00:00:00Z"))
    const rows = statement.rest[0]!.resource
    expect(rows.map((row) => row.type)).toEqual([...PROVEN_FHIR_RESOURCES])
    expect(rows.filter((r) => r.interaction.some((i) => i.code === "create")).map((r) => r.type)).toEqual(["Patient", "Encounter"])
    expect(JSON.stringify(statement.rest[0]!.security)).toContain("/auth/token")
    expect(isProvenFhirResource("Patient")).toBe(true)
  })

  it("classifies served, mapped-only and unimplemented resources", () => {
    expect(classifyFhirHttpType("Observation")).toBe("proven")
    expect(classifyFhirHttpType("Patient")).toBe("proven")
    expect(classifyFhirHttpType("ServiceRequest")).toBe("flagship_unproven")
    expect(classifyFhirHttpType("Immunization")).toBe("unimplemented")
    expect(classifyFhirHttpType("ExplanationOfBenefit")).toBe("unknown")
  })
})
