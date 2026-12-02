/**
 * Synapse rows → FHIR R4 resources for the partner API.
 *
 * Pure functions: the route loads tenant-scoped rows and passes them in. Every
 * output is checked by validate.ts in tests. Terminology:
 *   - diagnoses: WHO ICD-11 MMS (stem code from the consultation workspace)
 *   - lab: LOINC for the test, UCUM for units when the unit is a UCUM unit
 *   - drugs: ATC when the order carries one, plus the local product id
 *
 * Data minimisation: no email, no staff phone numbers, no free-text notes.
 * The NIN is only included when the partner client was granted it.
 */

import { SYSTEMS, type EncounterClassCode } from "./systems"
import type { FhirResource } from "./r4"

type Opt<T> = T | null | undefined

function isEmpty(v: unknown): boolean {
  if (v === undefined || v === null || v === "") return true
  if (Array.isArray(v)) return v.length === 0
  if (typeof v === "object") return Object.keys(v as object).length === 0
  return false
}

/** FHIR JSON has no null, undefined, empty string, array or object: drop them, recursively. */
function clean<T>(obj: T): T {
  if (Array.isArray(obj)) {
    return obj.map((v) => clean(v)).filter((v) => !isEmpty(v)) as unknown as T
  }
  if (obj && typeof obj === "object") {
    const rec = obj as Record<string, unknown>
    for (const key of Object.keys(rec)) {
      rec[key] = clean(rec[key])
      if (isEmpty(rec[key])) delete rec[key]
    }
  }
  return obj
}

function instant(v: Opt<string>): string | undefined {
  if (!v) return undefined
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
}

function dateOnly(v: Opt<string>): string | undefined {
  if (!v) return undefined
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v))
  return m ? m[1] : undefined
}

function meta(updatedAt: Opt<string>) {
  const lastUpdated = instant(updatedAt)
  return lastUpdated ? { lastUpdated } : undefined
}

function ref(type: string, id: Opt<string>) {
  return id ? { reference: `${type}/${id}` } : undefined
}

// --- Patient ---------------------------------------------------------------

export type PatientRow = {
  id: string
  mrn: string | null
  full_name: string | null
  dob: string | null
  sex: string | null
  phone?: string | null
  district?: string | null
  village?: string | null
  nin?: string | null
  is_deleted?: boolean | null
  updated_at?: string | null
  synapse_id?: string | null
}

export function fhirGender(sex: Opt<string>): "male" | "female" | "other" | "unknown" {
  const v = String(sex ?? "").trim().toLowerCase()
  if (v === "m" || v === "male") return "male"
  if (v === "f" || v === "female") return "female"
  if (v === "o" || v === "other") return "other"
  return "unknown"
}

/**
 * Ugandan names are often written surname-first; Synapse stores one string, so
 * we send HumanName.text and do not guess a family/given split.
 */
export function patientToFhir(
  row: PatientRow,
  opts: { tenantId: string; facilityName?: string; includeNationalId?: boolean },
): FhirResource {
  const identifier = [
    row.mrn
      ? {
          use: "usual",
          type: { coding: [{ system: SYSTEMS.v2IdentifierType, code: "MR" }] },
          system: SYSTEMS.mrn,
          value: row.mrn,
          assigner: { reference: `Organization/${opts.tenantId}`, display: opts.facilityName },
        }
      : null,
    row.synapse_id ? { use: "official", system: SYSTEMS.synapseId, value: row.synapse_id } : null,
    opts.includeNationalId && row.nin
      ? { use: "official", type: { coding: [{ system: SYSTEMS.v2IdentifierType, code: "NI" }] }, system: SYSTEMS.ugNin, value: row.nin }
      : null,
  ]
    .filter(Boolean)
    .map((i) => clean(i as Record<string, unknown>))
  const address = row.district || row.village
    ? [clean({ use: "home", line: row.village ? [row.village] : undefined, district: row.district ?? undefined, country: "UG" })]
    : undefined
  return clean({
    resourceType: "Patient",
    id: row.id,
    meta: meta(row.updated_at),
    identifier,
    active: row.is_deleted ? false : true,
    name: row.full_name ? [{ use: "official", text: row.full_name }] : undefined,
    telecom: row.phone ? [{ system: "phone", value: row.phone, use: "mobile" }] : undefined,
    gender: fhirGender(row.sex),
    birthDate: dateOnly(row.dob),
    address,
    managingOrganization: { reference: `Organization/${opts.tenantId}` },
  }) as FhirResource
}

// --- Practitioner / Organization -------------------------------------------

export type PractitionerRow = {
  id: string
  full_name: string | null
  first_name?: string | null
  last_name?: string | null
  gender?: string | null
  license_number?: string | null
  specialty_confirmed?: string | null
  is_deleted?: boolean | null
  updated_at?: string | null
}

export function practitionerToFhir(row: PractitionerRow): FhirResource {
  const name = clean({
    text: row.full_name ?? ([row.first_name, row.last_name].filter(Boolean).join(" ") || undefined),
    family: row.last_name ?? undefined,
    given: row.first_name ? [row.first_name] : undefined,
  })
  return clean({
    resourceType: "Practitioner",
    id: row.id,
    meta: meta(row.updated_at),
    identifier: row.license_number ? [{ system: SYSTEMS.practitionerLicence, value: row.license_number }] : undefined,
    active: !row.is_deleted,
    name: Object.keys(name).length ? [name] : undefined,
    gender: row.gender ? fhirGender(row.gender) : undefined,
    qualification: row.specialty_confirmed ? [{ code: { text: row.specialty_confirmed } }] : undefined,
  }) as FhirResource
}

export type OrganizationRow = {
  id: string
  name: string
  slug?: string | null
  facility_type?: string | null
  district?: string | null
  address?: string | null
  phone?: string | null
  country_code?: string | null
  is_active?: boolean | null
  updated_at?: string | null
  dhis2_org_unit_id?: string | null
}

export function organizationToFhir(row: OrganizationRow): FhirResource {
  return clean({
    resourceType: "Organization",
    id: row.id,
    meta: meta(row.updated_at),
    identifier: [
      row.slug ? { system: SYSTEMS.facility, value: row.slug } : null,
      row.dhis2_org_unit_id ? { system: SYSTEMS.dhis2OrgUnit, value: row.dhis2_org_unit_id } : null,
    ].filter(Boolean),
    active: row.is_active !== false,
    type: [{ coding: [{ system: SYSTEMS.organizationType, code: "prov", display: "Healthcare Provider" }], text: row.facility_type ?? undefined }].map((t) => clean(t)),
    name: row.name,
    telecom: row.phone ? [{ system: "phone", value: row.phone, use: "work" }] : undefined,
    address: [clean({ text: row.address ?? undefined, district: row.district ?? undefined, country: (row.country_code ?? "UG").trim() })],
  }) as FhirResource
}

// --- Encounter ---------------------------------------------------------------

export type EncounterRow = {
  id: string
  patient_id: string | null
  clinician_id?: string | null
  status: string | null
  visit_date: string | null
  signed_at?: string | null
  disposition_at?: string | null
  chief_complaint?: string | null
  metadata?: Record<string, unknown> | null
  is_deleted?: boolean | null
  updated_at?: string | null
}

export function encounterStatusToFhir(status: Opt<string>, isDeleted?: Opt<boolean>) {
  if (isDeleted) return "entered-in-error"
  switch (status) {
    case "open":
      return "arrived"
    case "in_progress":
      return "in-progress"
    case "signed":
    case "completed":
      return "finished"
    case "cancelled":
      return "cancelled"
    default:
      return "unknown"
  }
}

export function encounterToFhir(row: EncounterRow, opts: { tenantId: string }): FhirResource {
  const setting = String(row.metadata?.setting ?? row.metadata?.encounter_class ?? "").toLowerCase()
  const classCode: EncounterClassCode =
    setting === "ipd" || setting === "inpatient" ? "IMP" : setting === "emergency" || setting === "er" ? "EMER" : setting === "tele" ? "VR" : "AMB"
  const end = row.signed_at ?? row.disposition_at
  return clean({
    resourceType: "Encounter",
    id: row.id,
    meta: meta(row.updated_at),
    status: encounterStatusToFhir(row.status, row.is_deleted),
    class: { system: SYSTEMS.v3ActCode, code: classCode },
    subject: ref("Patient", row.patient_id),
    participant: row.clinician_id ? [{ individual: { reference: `Practitioner/${row.clinician_id}` } }] : undefined,
    period: row.visit_date ? clean({ start: instant(row.visit_date), end: instant(end) }) : undefined,
    reasonCode: row.chief_complaint ? [{ text: row.chief_complaint.slice(0, 500) }] : undefined,
    serviceProvider: { reference: `Organization/${opts.tenantId}` },
  }) as FhirResource
}

// --- Condition (ICD-11) --------------------------------------------------------

export type DiagnosisRow = {
  id: string
  encounter_id: string
  patient_id: string | null
  stem_code: string
  title: string
  certainty: string | null
  diagnosis_type?: string | null
  icd_release?: string | null
  selected_by?: string | null
  created_at?: string | null
  updated_at?: string | null
  is_deleted?: boolean | null
}

export function conditionToFhir(row: DiagnosisRow): FhirResource {
  const verification = row.is_deleted
    ? "entered-in-error"
    : row.certainty === "suspected"
      ? "provisional"
      : row.certainty === "differential"
        ? "differential"
        : "confirmed"
  return clean({
    resourceType: "Condition",
    id: row.id,
    meta: meta(row.updated_at ?? row.created_at),
    clinicalStatus: row.is_deleted ? undefined : { coding: [{ system: SYSTEMS.conditionClinical, code: "active" }] },
    verificationStatus: { coding: [{ system: SYSTEMS.conditionVerification, code: verification }] },
    category: [{ coding: [{ system: SYSTEMS.conditionCategory, code: "encounter-diagnosis", display: "Encounter Diagnosis" }] }],
    code: {
      coding: [
        clean({ system: SYSTEMS.icd11Mms, version: row.icd_release ?? undefined, code: row.stem_code, display: row.title }),
      ],
      text: row.title,
    },
    subject: ref("Patient", row.patient_id) ?? { display: "unknown patient" },
    encounter: ref("Encounter", row.encounter_id),
    recordedDate: instant(row.created_at),
    recorder: ref("Practitioner", row.selected_by),
  }) as FhirResource
}

// --- Observation / DiagnosticReport (LOINC) ---------------------------------------

export type LabResultRow = {
  id: string
  patient_id: string
  encounter_id?: string | null
  lab_order_id?: string | null
  loinc_code: string | null
  test_name: string
  result_value: string | null
  value?: string | null
  numeric_value?: number | string | null
  unit: string | null
  reference_range: string | null
  abnormal_flag: string | null
  status: string | null
  verified_at: string | null
  verified_by?: string | null
  updated_at?: string | null
  specimen_id?: string | null
}

/** Units we can safely tag as UCUM (case-sensitive codes). Others go as unit text only. */
const UCUM_UNITS = new Set([
  "g/dL", "g/L", "mg/dL", "mg/L", "mmol/L", "umol/L", "µmol/L", "U/L", "%", "fL", "pg", "10*3/uL", "10*6/uL",
  "10*9/L", "10*12/L", "mm/h", "s", "{copies}/mL", "[IU]/L", "mL/min", "/uL",
])

const FLAG_TO_V3: Record<string, string> = { N: "N", H: "H", L: "L", HH: "HH", LL: "LL", A: "A", AA: "AA", CRIT: "AA", HIGH: "H", LOW: "L" }

export function observationStatus(status: Opt<string>): string {
  switch (String(status ?? "").toLowerCase()) {
    case "final":
    case "verified":
    case "released":
      return "final"
    case "amended":
      return "amended"
    case "corrected":
      return "corrected"
    case "cancelled":
      return "cancelled"
    case "entered-in-error":
      return "entered-in-error"
    case "preliminary":
      return "preliminary"
    default:
      return "unknown"
  }
}

export function observationToFhir(row: LabResultRow): FhirResource {
  const numeric = row.numeric_value === null || row.numeric_value === undefined || row.numeric_value === "" ? NaN : Number(row.numeric_value)
  const raw = row.result_value ?? row.value ?? ""
  const unit = row.unit?.trim() || undefined
  const value = Number.isFinite(numeric)
    ? { valueQuantity: clean({ value: numeric, unit, system: unit && UCUM_UNITS.has(unit) ? SYSTEMS.ucum : undefined, code: unit && UCUM_UNITS.has(unit) ? unit : undefined }) }
    : raw.trim()
      ? { valueString: raw.trim() }
      : {}
  const flag = row.abnormal_flag ? FLAG_TO_V3[row.abnormal_flag.toUpperCase()] : undefined
  return clean({
    resourceType: "Observation",
    id: row.id,
    meta: meta(row.updated_at),
    status: observationStatus(row.status),
    category: [{ coding: [{ system: SYSTEMS.observationCategory, code: "laboratory", display: "Laboratory" }] }],
    code: {
      coding: row.loinc_code ? [{ system: SYSTEMS.loinc, code: row.loinc_code, display: row.test_name }] : undefined,
      text: row.test_name,
    },
    subject: ref("Patient", row.patient_id),
    encounter: ref("Encounter", row.encounter_id),
    effectiveDateTime: instant(row.verified_at),
    issued: instant(row.verified_at),
    performer: row.verified_by ? [{ reference: `Practitioner/${row.verified_by}` }] : undefined,
    ...value,
    dataAbsentReason: Object.keys(value).length ? undefined : { text: "No value recorded" },
    interpretation: flag ? [{ coding: [{ system: SYSTEMS.v3ObservationInterpretation, code: flag }] }] : undefined,
    referenceRange: row.reference_range ? [{ text: row.reference_range }] : undefined,
    specimen: ref("Specimen", row.specimen_id),
    basedOn: ref("ServiceRequest", row.lab_order_id) ? [ref("ServiceRequest", row.lab_order_id)] : undefined,
  }) as FhirResource
}

export type LabReportRow = {
  id: string
  patient_id: string
  encounter_id?: string | null
  clinical_result_id: string
  status: string
  released_at: string | null
  verified_by?: string | null
  updated_at?: string | null
  loinc_code?: string | null
  test_name?: string | null
}

export function diagnosticReportToFhir(row: LabReportRow, opts: { tenantId: string }): FhirResource {
  return clean({
    resourceType: "DiagnosticReport",
    id: row.id,
    meta: meta(row.updated_at),
    status: row.status === "AMENDED" ? "amended" : "final",
    category: [{ coding: [{ system: SYSTEMS.diagnosticServiceSection, code: "LAB", display: "Laboratory" }] }],
    code: {
      coding: row.loinc_code ? [{ system: SYSTEMS.loinc, code: row.loinc_code, display: row.test_name ?? undefined }].map((c) => clean(c)) : undefined,
      text: row.test_name ?? "Laboratory result",
    },
    subject: ref("Patient", row.patient_id),
    encounter: ref("Encounter", row.encounter_id),
    effectiveDateTime: instant(row.released_at),
    issued: instant(row.released_at),
    performer: [{ reference: `Organization/${opts.tenantId}` }],
    resultsInterpreter: row.verified_by ? [{ reference: `Practitioner/${row.verified_by}` }] : undefined,
    result: [{ reference: `Observation/${row.clinical_result_id}` }],
  }) as FhirResource
}

// --- MedicationRequest (ATC + local drug code) ---------------------------------------

export type PrescriptionRow = {
  id: string
  patient_id: string | null
  encounter_id?: string | null
  medication_display: string
  dose?: string | null
  quantity?: number | string | null
  unit?: string | null
  prescriber_id?: string | null
  status: string | null
  created_at?: string | null
  updated_at?: string | null
  atc_code?: string | null
  product_id?: string | null
}

export function medicationRequestStatus(status: Opt<string>): string {
  switch (status) {
    case "active":
    case "verified":
      return "active"
    case "dispensed":
      return "completed"
    case "cancelled":
      return "cancelled"
    case "returned":
      return "stopped"
    default:
      return "unknown"
  }
}

export function medicationRequestToFhir(row: PrescriptionRow, opts: { tenantId: string }): FhirResource {
  const coding = [
    row.atc_code ? { system: SYSTEMS.atc, code: row.atc_code, display: row.medication_display } : null,
    row.product_id ? { system: `${SYSTEMS.localDrug}/${opts.tenantId}`, code: String(row.product_id), display: row.medication_display } : null,
  ].filter(Boolean)
  const qty = row.quantity === null || row.quantity === undefined ? NaN : Number(row.quantity)
  return clean({
    resourceType: "MedicationRequest",
    id: row.id,
    meta: meta(row.updated_at ?? row.created_at),
    status: medicationRequestStatus(row.status),
    intent: "order",
    medicationCodeableConcept: clean({ coding, text: row.medication_display }),
    subject: ref("Patient", row.patient_id) ?? { display: "unknown patient" },
    encounter: ref("Encounter", row.encounter_id),
    authoredOn: instant(row.created_at),
    requester: ref("Practitioner", row.prescriber_id),
    dosageInstruction: row.dose ? [{ text: row.dose }] : undefined,
    dispenseRequest: Number.isFinite(qty) ? { quantity: clean({ value: qty, unit: row.unit ?? undefined }) } : undefined,
  }) as FhirResource
}

// --- Specimen -----------------------------------------------------------------

export type SpecimenRow = {
  id: string
  accession_number: string | null
  patient_id: string | null
  specimen_type: string | null
  lab_order_id?: string | null
  collected_at?: string | null
  updated_at?: string | null
}

export function specimenToFhir(row: SpecimenRow): FhirResource {
  return clean({
    resourceType: "Specimen",
    id: row.id,
    meta: meta(row.updated_at),
    accessionIdentifier: row.accession_number ? { value: row.accession_number } : undefined,
    type: row.specimen_type ? { text: row.specimen_type } : undefined,
    subject: ref("Patient", row.patient_id),
    request: row.lab_order_id ? [{ reference: `ServiceRequest/${row.lab_order_id}` }] : undefined,
    collection: row.collected_at ? { collectedDateTime: instant(row.collected_at) } : undefined,
  }) as FhirResource
}

// --- Bundle -----------------------------------------------------------------

export function searchsetBundle(params: {
  baseUrl: string
  resourceType: string
  resources: FhirResource[]
  selfQuery: string
  nextQuery?: string | null
  total?: number
}) {
  const link = [{ relation: "self", url: `${params.baseUrl}/${params.resourceType}${params.selfQuery ? `?${params.selfQuery}` : ""}` }]
  if (params.nextQuery) link.push({ relation: "next", url: `${params.baseUrl}/${params.resourceType}?${params.nextQuery}` })
  return clean({
    resourceType: "Bundle",
    type: "searchset",
    timestamp: new Date().toISOString(),
    total: params.total,
    link,
    entry: params.resources.map((resource) => ({
      fullUrl: `${params.baseUrl}/${resource.resourceType}/${resource.id}`,
      resource,
      search: { mode: "match" },
    })),
  })
}

export function operationOutcome(
  severity: "fatal" | "error" | "warning" | "information",
  code: string,
  diagnostics: string,
) {
  return { resourceType: "OperationOutcome" as const, issue: [{ severity, code, diagnostics }] }
}
