/* eslint-disable @typescript-eslint/no-explicit-any -- test reads into untyped FHIR JSON */
import { describe, expect, it } from "vitest"
import { validateR4 } from "./validate"
import {
  conditionToFhir, diagnosticReportToFhir, encounterToFhir, medicationRequestToFhir, observationToFhir,
  organizationToFhir, patientToFhir, practitionerToFhir, searchsetBundle, specimenToFhir,
} from "./resources"
import { SYSTEMS } from "./systems"

const T = "11111111-1111-4111-8111-111111111111"
const P = "22222222-2222-4222-8222-222222222222"
const E = "33333333-3333-4333-8333-333333333333"

describe("Synapse rows → valid FHIR R4", () => {
  const all = {
    patient: patientToFhir({ id: P, mrn: "H1-ABC", full_name: "Nakato Sarah", dob: "1990-04-02T00:00:00Z", sex: "F", phone: "+256700000000", district: "Wakiso", nin: "CF12345678901A", updated_at: "2026-12-01T10:00:00Z", synapse_id: "SYN-UG-1" }, { tenantId: T, facilityName: "Demo" }),
    practitioner: practitionerToFhir({ id: "p1", full_name: "Dr Okello", license_number: "UMDPC-123", gender: "male" }),
    organization: organizationToFhir({ id: T, name: "Demo Hospital", slug: "demo", district: "Kampala", dhis2_org_unit_id: "abcdefghijk" }),
    encounter: encounterToFhir({ id: E, patient_id: P, clinician_id: "p1", status: "signed", visit_date: "2026-11-30T08:00:00Z", signed_at: "2026-11-30T09:00:00Z", chief_complaint: "fever" }, { tenantId: T }),
    condition: conditionToFhir({ id: "d1", encounter_id: E, patient_id: P, stem_code: "1F40.Z", title: "Malaria due to Plasmodium falciparum", certainty: "suspected", icd_release: "2026-01", created_at: "2026-11-30T08:30:00Z" }),
    observation: observationToFhir({ id: "o1", patient_id: P, encounter_id: E, loinc_code: "718-7", test_name: "Hemoglobin", result_value: "11.2", numeric_value: "11.2", unit: "g/dL", reference_range: "12-16", abnormal_flag: "L", status: "final", verified_at: "2026-11-30T10:00:00Z", verified_by: "p2" }),
    observationText: observationToFhir({ id: "o2", patient_id: P, loinc_code: null, test_name: "Malaria RDT", result_value: "Positive", unit: null, reference_range: null, abnormal_flag: "CRIT", status: "preliminary", verified_at: null }),
    observationEmpty: observationToFhir({ id: "o3", patient_id: P, loinc_code: "718-7", test_name: "Hb", result_value: null, unit: null, reference_range: null, abnormal_flag: null, status: "final", verified_at: null }),
    report: diagnosticReportToFhir({ id: "r1", patient_id: P, clinical_result_id: "o1", status: "AMENDED", released_at: "2026-11-30T10:00:00Z", loinc_code: "718-7", test_name: "Hemoglobin" }, { tenantId: T }),
    rx: medicationRequestToFhir({ id: "m1", patient_id: P, encounter_id: E, medication_display: "Artemether/Lumefantrine 20/120mg", dose: "4 tabs twice daily for 3 days", quantity: 24, unit: "tab", status: "dispensed", created_at: "2026-11-30T09:00:00Z", atc_code: "P01BF01", product_id: "prod-9" }, { tenantId: T }),
    specimen: specimenToFhir({ id: "s1", accession_number: "L-001", patient_id: P, specimen_type: "Whole blood", lab_order_id: "lo1", collected_at: "2026-11-30T09:10:00Z" }),
  }
  for (const [name, resource] of Object.entries(all)) {
    it(`${name} passes the R4 schema check`, () => expect(validateR4(resource)).toEqual([]))
  }

  it("maps terminology: ICD-11, LOINC+UCUM, ATC + local drug code, v3 interpretation", () => {
    expect((all.condition.code as any).coding[0]).toMatchObject({ system: SYSTEMS.icd11Mms, code: "1F40.Z", version: "2026-01" })
    expect((all.condition.verificationStatus as any).coding[0].code).toBe("provisional")
    expect((all.observation.code as any).coding[0]).toMatchObject({ system: SYSTEMS.loinc, code: "718-7" })
    expect(all.observation.valueQuantity).toMatchObject({ value: 11.2, system: SYSTEMS.ucum, code: "g/dL" })
    expect((all.observationText.interpretation as any)[0].coding[0].code).toBe("AA")
    expect(all.observationEmpty.dataAbsentReason).toBeDefined()
    const codings = (all.rx.medicationCodeableConcept as any).coding
    expect(codings.map((c: any) => c.system)).toEqual([SYSTEMS.atc, `${SYSTEMS.localDrug}/${T}`])
    expect(all.rx.status).toBe("completed")
    expect(all.encounter.status).toBe("finished")
  })

  it("never leaks a tenant field and keeps the NIN out unless granted", () => {
    expect(JSON.stringify(all)).not.toContain("metaTenant")
    expect(JSON.stringify(all.patient)).not.toContain("CF12345678901A")
    const withNin = patientToFhir({ id: P, mrn: "H1", full_name: "N S", dob: null, sex: "F", nin: "CF12345678901A" }, { tenantId: T, includeNationalId: true })
    expect(JSON.stringify(withNin)).toContain(SYSTEMS.ugNin)
    expect(validateR4(withNin)).toEqual([])
  })

  it("searchset bundles validate", () => {
    const b = searchsetBundle({ baseUrl: "https://x/fhir", resourceType: "Patient", resources: [all.patient], selfQuery: "_count=1", nextQuery: "_count=1&_offset=1" })
    expect(validateR4(b)).toEqual([])
    expect((b as any).link[1].relation).toBe("next")
  })
})
