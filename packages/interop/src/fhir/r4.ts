/**
 * FHIR R4 mappers for the flagship SYNAPSE journey.
 * CapabilityStatement must be generated from this list — never from marketing.
 */

import type { CanonicalObservation, CanonicalPerson, CanonicalSpecimen } from "../canonical"

export const FHIR_VERSION = "4.0.1"

/**
 * Resources served over HTTP with tenant-scoped read and search, mapped from
 * Synapse tables by ./resources.ts and checked against R4 by ./validate.ts.
 */
export const PROVEN_FHIR_RESOURCES = [
  "Patient",
  "Practitioner",
  "Organization",
  "Encounter",
  "Condition",
  "Observation",
  "DiagnosticReport",
  "MedicationRequest",
  "Specimen",
] as const

/** Resources partners may create (import) with a `system/<R>.write` scope. */
export const WRITABLE_FHIR_RESOURCES = ["Patient", "Encounter"] as const

export type ProvenFhirResource = (typeof PROVEN_FHIR_RESOURCES)[number]

/** Mappers exist; HTTP is 501 OperationOutcome until roundtrip is proven. */
export const FLAGSHIP_FHIR_RESOURCES = [
  "Patient",
  "Practitioner",
  "Organization",
  "Encounter",
  "Condition",
  "ServiceRequest",
  "Specimen",
  "Observation",
  "DiagnosticReport",
  "MedicationRequest",
  "MedicationDispense",
] as const

export type FlagshipFhirResource = (typeof FLAGSHIP_FHIR_RESOURCES)[number]

export const UNIMPLEMENTED_FHIR_RESOURCES = ["Immunization", "AllergyIntolerance"] as const

export type FhirResource = {
  resourceType: string
  id: string
  meta?: { profile?: string[]; lastUpdated?: string }
  [key: string]: unknown
}

export type FhirBundle = {
  resourceType: "Bundle"
  type: "searchset"
  total: number
  entry: Array<{ resource: FhirResource }>
}

export type FhirCapabilityStatement = {
  resourceType: "CapabilityStatement"
  status: "draft" | "active" | "retired"
  date: string
  publisher: string
  kind: "instance"
  fhirVersion: string
  format: string[]
  software: { name: string; version: string }
  rest: Array<{
    mode: "server"
    security?: { cors?: boolean; description?: string; service?: unknown[]; extension?: unknown[] }
    resource: Array<{ type: string; interaction: Array<{ code: string }>; searchParam?: Array<{ name: string; type: string }> }>
  }>
}

function meta(): FhirResource["meta"] {
  return { lastUpdated: new Date().toISOString() }
}

export function toFhirPatient(person: CanonicalPerson, tenantId: string): FhirResource {
  return {
    resourceType: "Patient",
    id: person.id,
    meta: meta(),
    identifier: [
      ...(person.synapseId ? [{ system: "https://synapseos.tech/sid", value: person.synapseId }] : []),
      ...person.identifiers.map((item) => ({ system: item.system, value: item.value })),
    ],
    name: [{ family: person.name.family, given: person.name.given, text: person.name.text }],
    gender: person.sex === "F" ? "female" : person.sex === "M" ? "male" : "unknown",
    birthDate: person.birthDate,
  }
}

export function toFhirPractitioner(params: { id: string; display: string; tenantId: string }): FhirResource {
  return {
    resourceType: "Practitioner",
    id: params.id,
    meta: meta(),
    name: [{ text: params.display }],
  }
}

export function toFhirOrganization(params: { id: string; name: string; tenantId: string }): FhirResource {
  return {
    resourceType: "Organization",
    id: params.id,
    meta: meta(),
    name: params.name,
  }
}

export function toFhirEncounter(params: {
  id: string
  patientId: string
  status: "in-progress" | "finished" | "planned"
  classCode: string
  tenantId: string
}): FhirResource {
  return {
    resourceType: "Encounter",
    id: params.id,
    meta: meta(),
    status: params.status,
    class: { system: "http://terminology.hl7.org/CodeSystem/v3-ActCode", code: params.classCode },
    subject: { reference: `Patient/${params.patientId}` },
  }
}

export function toFhirCondition(params: {
  id: string
  patientId: string
  encounterId?: string
  display: string
  stemCode?: string | null
  linearizationUri?: string | null
  release?: string | null
  verificationStatus: "provisional" | "confirmed"
  tenantId: string
}): FhirResource {
  return {
    resourceType: "Condition",
    id: params.id,
    meta: meta(),
    subject: { reference: `Patient/${params.patientId}` },
    encounter: params.encounterId ? { reference: `Encounter/${params.encounterId}` } : undefined,
    code: {
      coding: params.stemCode
        ? [
            {
              system: "http://id.who.int/icd/release/11/mms",
              code: params.stemCode,
              display: params.display,
              version: params.release ?? "2026-01",
            },
          ]
        : [],
      text: params.display,
    },
    verificationStatus: {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/condition-ver-status",
          code: params.verificationStatus,
        },
      ],
    },
  }
}

export function toFhirServiceRequest(params: {
  id: string
  patientId: string
  encounterId?: string
  code: string
  display: string
  intent?: string
  tenantId: string
}): FhirResource {
  return {
    resourceType: "ServiceRequest",
    id: params.id,
    meta: meta(),
    status: "active",
    intent: params.intent ?? "order",
    code: { coding: [{ system: "http://loinc.org", code: params.code, display: params.display }], text: params.display },
    subject: { reference: `Patient/${params.patientId}` },
    encounter: params.encounterId ? { reference: `Encounter/${params.encounterId}` } : undefined,
  }
}

export function toFhirSpecimen(specimen: CanonicalSpecimen, tenantId: string): FhirResource {
  return {
    resourceType: "Specimen",
    id: specimen.id,
    meta: meta(),
    accessionIdentifier: { value: specimen.accession },
    subject: specimen.personId ? { reference: `Patient/${specimen.personId}` } : undefined,
    type: specimen.type ? { text: specimen.type } : undefined,
  }
}

export function toFhirObservation(obs: CanonicalObservation, tenantId: string): FhirResource {
  return {
    resourceType: "Observation",
    id: obs.id,
    meta: meta(),
    status: "final",
    code: { coding: [{ system: "http://loinc.org", code: obs.code, display: obs.display }], text: obs.display },
    subject: obs.personId ? { reference: `Patient/${obs.personId}` } : undefined,
    valueString: obs.value != null ? String(obs.value) : undefined,
    interpretation: obs.interpretation ? [{ coding: [{ code: obs.interpretation }] }] : undefined,
    referenceRange: obs.referenceRange ? [{ text: obs.referenceRange }] : undefined,
    specimen: obs.specimenId ? { reference: `Specimen/${obs.specimenId}` } : undefined,
  }
}

export function toFhirDiagnosticReport(params: {
  id: string
  patientId: string
  observationIds: string[]
  code: string
  display: string
  tenantId: string
}): FhirResource {
  return {
    resourceType: "DiagnosticReport",
    id: params.id,
    meta: meta(),
    status: "final",
    code: { coding: [{ system: "http://loinc.org", code: params.code, display: params.display }], text: params.display },
    subject: { reference: `Patient/${params.patientId}` },
    result: params.observationIds.map((id) => ({ reference: `Observation/${id}` })),
  }
}

export function toFhirMedicationRequest(params: {
  id: string
  patientId: string
  encounterId?: string
  medicationDisplay: string
  status?: string
  tenantId: string
}): FhirResource {
  return {
    resourceType: "MedicationRequest",
    id: params.id,
    meta: meta(),
    status: params.status ?? "active",
    intent: "order",
    medicationCodeableConcept: { text: params.medicationDisplay },
    subject: { reference: `Patient/${params.patientId}` },
    encounter: params.encounterId ? { reference: `Encounter/${params.encounterId}` } : undefined,
  }
}

export function toFhirMedicationDispense(params: {
  id: string
  patientId: string
  medicationRequestId?: string
  medicationDisplay: string
  quantity: number
  tenantId: string
}): FhirResource {
  return {
    resourceType: "MedicationDispense",
    id: params.id,
    meta: meta(),
    status: "completed",
    medicationCodeableConcept: { text: params.medicationDisplay },
    subject: { reference: `Patient/${params.patientId}` },
    authorizingPrescription: params.medicationRequestId
      ? [{ reference: `MedicationRequest/${params.medicationRequestId}` }]
      : undefined,
    quantity: { value: params.quantity },
  }
}

export function searchBundle(resources: FhirResource[]): FhirBundle {
  return {
    resourceType: "Bundle",
    type: "searchset",
    total: resources.length,
    entry: resources.map((resource) => ({ resource })),
  }
}

export function validateFhirResource(resource: FhirResource): string[] {
  const errors: string[] = []
  if (!resource.resourceType) errors.push("resourceType required")
  if (!resource.id) errors.push("id required")
  if (!(FLAGSHIP_FHIR_RESOURCES as readonly string[]).includes(resource.resourceType)) {
    errors.push(`resourceType ${resource.resourceType} is not a flagship SYNAPSE FHIR resource`)
  }
  return errors
}

export const FHIR_SEARCH_PARAMS: Record<ProvenFhirResource, string[]> = {
  Patient: ["_id", "identifier", "name", "birthdate", "gender", "_lastUpdated"],
  Practitioner: ["_id", "identifier", "name"],
  Organization: ["_id"],
  Encounter: ["_id", "patient", "status", "date", "_lastUpdated"],
  Condition: ["_id", "patient", "encounter", "code"],
  Observation: ["_id", "patient", "encounter", "code", "date", "category"],
  DiagnosticReport: ["_id", "patient", "code", "date"],
  MedicationRequest: ["_id", "patient", "encounter", "status"],
  Specimen: ["_id", "patient", "accession"],
}

export function buildCapabilityStatement(now = new Date(), baseUrl = "https://synapseos.tech/fhir"): FhirCapabilityStatement {
  return {
    resourceType: "CapabilityStatement",
    status: "active",
    date: now.toISOString(),
    publisher: "Synapse Health Technologies Ltd",
    kind: "instance",
    fhirVersion: FHIR_VERSION,
    format: ["json"],
    software: { name: "Synapse OS", version: "interop-1" },
    rest: [
      {
        mode: "server",
        security: {
          cors: false,
          description:
            "SMART Backend Services style: partners obtain a bearer token with client_credentials at " +
            `${baseUrl}/auth/token using the client id and secret issued by the facility administrator. ` +
            "Scopes: system/<Resource>.read|write (v1) or .rs|.cu (v2). Every request is tenant-scoped, rate limited and audited.",
          service: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/restful-security-service", code: "SMART-on-FHIR" }] }],
          extension: [
            {
              url: "http://fhir-registry.smarthealthit.org/StructureDefinition/oauth-uris",
              extension: [{ url: "token", valueUri: `${baseUrl}/auth/token` }],
            },
          ],
        },
        resource: PROVEN_FHIR_RESOURCES.map((type) => ({
          type,
          interaction: [
            { code: "read" },
            { code: "search-type" },
            ...((WRITABLE_FHIR_RESOURCES as readonly string[]).includes(type) ? [{ code: "create" }] : []),
          ],
          searchParam: FHIR_SEARCH_PARAMS[type].map((name) => ({ name, type: searchParamType(name) })),
        })),
      },
    ],
  }
}

function searchParamType(name: string): string {
  if (name === "date" || name === "birthdate" || name === "_lastUpdated") return "date"
  if (name === "patient" || name === "encounter") return "reference"
  if (name === "name") return "string"
  return "token"
}

export function isFlagshipFhirResource(type: string): type is FlagshipFhirResource {
  return (FLAGSHIP_FHIR_RESOURCES as readonly string[]).includes(type)
}

export function isProvenFhirResource(type: string): type is ProvenFhirResource {
  return (PROVEN_FHIR_RESOURCES as readonly string[]).includes(type)
}

export function classifyFhirHttpType(resource: string): "proven" | "flagship_unproven" | "unimplemented" | "unknown" {
  if ((UNIMPLEMENTED_FHIR_RESOURCES as readonly string[]).includes(resource)) return "unimplemented"
  if (isProvenFhirResource(resource)) return "proven"
  if (isFlagshipFhirResource(resource)) return "flagship_unproven"
  return "unknown"
}
