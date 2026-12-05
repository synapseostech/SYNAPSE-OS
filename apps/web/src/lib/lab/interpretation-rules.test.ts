import { describe, expect, it } from "vitest"
import { interpretLabRules, parseRange, type LabRow } from "./interpretation-rules"
import { normaliseInterpretation } from "./interpret-ai"

const row = (test: string, value: string, extra: Partial<LabRow> = {}): LabRow => ({ test, value, ...extra })
const ids = (rows: LabRow[], patient = {}) => interpretLabRules(rows, patient).map((f) => f.id)

describe("parseRange", () => {
  it("reads ranges and one-sided limits", () => {
    expect(parseRange("4.0-11.0")).toEqual({ low: 4, high: 11 })
    expect(parseRange("150 – 400")).toEqual({ low: 150, high: 400 })
    expect(parseRange("<40")).toEqual({ low: null, high: 40 })
    expect(parseRange("> 3.5")).toEqual({ low: 3.5, high: null })
    expect(parseRange("")).toEqual({ low: null, high: null })
  })
})

describe("interpretLabRules", () => {
  it("finds severe microcytic anaemia, thrombocytopenia and pancytopenia in an FBC", () => {
    const found = ids([row("Hb", "6.2"), row("MCV", "68"), row("WBC", "2.8"), row("Platelets", "90")])
    expect(found).toEqual(expect.arrayContaining(["anaemia-severe", "thrombocytopenia", "leukopenia", "pancytopenia"]))
  })

  it("orders critical findings first", () => {
    const findings = interpretLabRules([row("Platelets", "120"), row("Potassium", "6.9")])
    expect(findings[0]).toMatchObject({ id: "hyperkalaemia-severe", severity: "critical" })
  })

  it("converts units: Hb in g/L, creatinine and glucose in mg/dL", () => {
    expect(ids([row("Haemoglobin", "62", { unit: "g/L" })])).toContain("anaemia-severe")
    expect(ids([row("Creatinine", "4.5", { unit: "mg/dL" })])).toContain("kidney-severe")
    expect(ids([row("Random blood sugar (RBS)", "40", { unit: "mg/dL" })])).toContain("hypoglycaemia")
  })

  it("uses the lab's own upper limit for transaminases", () => {
    expect(ids([row("ALT", "450", { referenceRange: "7-40" })])).toContain("hepatitis-severe")
    expect(ids([row("ALT", "150", { referenceRange: "7-40" })])).toContain("hepatocellular")
    expect(ids([row("ALT", "35", { referenceRange: "7-40" })])).toEqual([])
  })

  it("reads malaria positives in the ways labs write them, and not negatives", () => {
    expect(ids([row("Malaria RDT", "Positive")])).toContain("malaria")
    expect(ids([row("B/S for MPs", "P. falciparum ++")])).toContain("malaria")
    expect(ids([row("B/S for MPs", "2+")])).toContain("malaria")
    expect(ids([row("Malaria RDT", "Negative")])).toEqual([])
    expect(ids([row("B/S for MPs", "No parasites seen")])).toEqual([])
  })

  it("keeps a value the lab flagged critical as critical even with no matching rule", () => {
    const findings = interpretLabRules([row("Troponin I", "2.1", { critical: true })])
    expect(findings.some((f) => f.severity === "critical")).toBe(true)
  })

  it("returns nothing for a normal panel", () => {
    expect(ids([row("Hb", "13.5"), row("WBC", "6.1"), row("Platelets", "250"), row("Sodium", "139"), row("Potassium", "4.2")])).toEqual([])
  })
})

describe("normaliseInterpretation", () => {
  it("accepts camel or snake keys, trims lists and rejects an empty summary", () => {
    expect(normaliseInterpretation({ summary: " ok ", possible_relevance: "x", suggested_follow_up: ["a", "", "b", "c", "d", "e"] })).toEqual({
      summary: "ok",
      pattern: "",
      possibleRelevance: "x",
      suggestedFollowUp: ["a", "b", "c", "d"],
      caveats: [],
    })
    expect(normaliseInterpretation({ summary: "" })).toBeNull()
    expect(normaliseInterpretation(null)).toBeNull()
  })
})
