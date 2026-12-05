/**
 * Code systems and identifier namespaces used on the Synapse FHIR surface.
 *
 * International systems use their canonical HL7 / WHO / Regenstrief URIs.
 * Synapse-local namespaces live under https://synapseos.tech/fhir/. Ugandan
 * national namespaces are NOT invented here: the MoH has not published a
 * NamingSystem registry for NIN or HMIS facility codes that we could cite, so
 * they sit under the Synapse namespace with a stable path and can be aliased
 * when MoH/UgandaEMR publish theirs (see docs/interop/README.md, "Open
 * questions for MoH").
 */

export const SYSTEMS = {
  icd11Mms: "http://id.who.int/icd/release/11/mms",
  loinc: "http://loinc.org",
  ucum: "http://unitsofmeasure.org",
  atc: "http://www.whocc.no/atc",
  v3ActCode: "http://terminology.hl7.org/CodeSystem/v3-ActCode",
  v3ObservationInterpretation: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",
  v2IdentifierType: "http://terminology.hl7.org/CodeSystem/v2-0203",
  observationCategory: "http://terminology.hl7.org/CodeSystem/observation-category",
  conditionClinical: "http://terminology.hl7.org/CodeSystem/condition-clinical",
  conditionVerification: "http://terminology.hl7.org/CodeSystem/condition-ver-status",
  conditionCategory: "http://terminology.hl7.org/CodeSystem/condition-category",
  diagnosticServiceSection: "http://terminology.hl7.org/CodeSystem/v2-0074",
  organizationType: "http://terminology.hl7.org/CodeSystem/organization-type",

  /** Synapse person id (SYN-UG-…), stable across facilities. */
  synapseId: "https://synapseos.tech/fhir/sid/synapse-id",
  /** Facility MRN. The facility is identified by Identifier.assigner. */
  mrn: "https://synapseos.tech/fhir/sid/mrn",
  /** Uganda National Identification Number (NIRA). */
  ugNin: "https://synapseos.tech/fhir/sid/ug-nin",
  /** Practitioner council registration number (UMDPC, UNMC, AHPC). */
  practitionerLicence: "https://synapseos.tech/fhir/sid/ug-practitioner-licence",
  /** Facility slug on Synapse. */
  facility: "https://synapseos.tech/fhir/sid/facility",
  /** DHIS2 organisation unit uid (eHMIS). */
  dhis2OrgUnit: "https://synapseos.tech/fhir/sid/dhis2-org-unit",
  /** Synapse/Pharmacy product id, the local drug code. */
  localDrug: "https://synapseos.tech/fhir/CodeSystem/product",
  /** Records imported from a partner keep their source id under this prefix. */
  partnerPrefix: "https://synapseos.tech/fhir/sid/partner/",
} as const

export function partnerIdentifierSystem(partnerSlug: string): string {
  return `${SYSTEMS.partnerPrefix}${partnerSlug.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`
}

/** Encounter.class codes we emit (v3 ActCode). */
export const ENCOUNTER_CLASS = {
  AMB: "ambulatory",
  EMER: "emergency",
  IMP: "inpatient encounter",
  VR: "virtual",
} as const

export type EncounterClassCode = keyof typeof ENCOUNTER_CLASS
