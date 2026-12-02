/**
 * FHIR R4 (4.0.1) structural validator for the resources Synapse serves and
 * accepts. It checks, against the R4 element definitions:
 *
 *   - every element is defined for the resource or datatype (unknown keys are
 *     errors, which catches vendor fields leaking onto the wire),
 *   - cardinality (required elements, single vs repeating),
 *   - primitive formats (id, code, uri, date, dateTime, instant, decimal, …),
 *   - required bindings on status-type codes,
 *   - choice types (`value[x]`): at most one variant, and one when required,
 *   - JSON rules: no nulls, no empty strings, arrays or objects.
 *
 * It is not a terminology server and does not evaluate FHIRPath invariants
 * beyond the few written out below. The element lists follow the R4 spec
 * (hl7.org/fhir/R4); elements we never read are allowed with a shallow check so
 * that valid inbound resources from UgandaEMR/OpenMRS are not rejected.
 */

type Primitive =
  | "string" | "code" | "id" | "uri" | "url" | "canonical" | "markdown"
  | "boolean" | "integer" | "positiveInt" | "unsignedInt" | "decimal"
  | "date" | "dateTime" | "instant" | "time" | "base64Binary"

type Complex =
  | "Coding" | "CodeableConcept" | "Identifier" | "Reference" | "HumanName"
  | "Period" | "Quantity" | "Range" | "Ratio" | "Address" | "ContactPoint"
  | "Meta" | "Narrative" | "Annotation" | "Attachment" | "Extension"

type ElementType = Primitive | Complex | "Backbone" | "Resource" | "any"

type ElementDef = {
  type: ElementType
  min?: 0 | 1
  max?: 1 | "*"
  binding?: readonly string[]
  elements?: Record<string, ElementDef>
}

type Defs = Record<string, ElementDef>

const one = (type: ElementType, extra: Partial<ElementDef> = {}): ElementDef => ({ type, max: 1, ...extra })
const many = (type: ElementType, extra: Partial<ElementDef> = {}): ElementDef => ({ type, max: "*", ...extra })
const req = (type: ElementType, extra: Partial<ElementDef> = {}): ElementDef => ({ type, min: 1, max: 1, ...extra })
const backbone = (elements: Defs, max: 1 | "*" = "*", min: 0 | 1 = 0): ElementDef => ({ type: "Backbone", elements, max, min })

const PRIMITIVE_RE: Partial<Record<Primitive, RegExp>> = {
  id: /^[A-Za-z0-9\-.]{1,64}$/,
  code: /^[^\s]+( [^\s]+)*$/,
  uri: /^\S*$/,
  url: /^\S*$/,
  canonical: /^\S*$/,
  date: /^([0-9]([0-9]([0-9][1-9]|[1-9]0)|[1-9]00)|[1-9]000)(-(0[1-9]|1[0-2])(-(0[1-9]|[1-2][0-9]|3[0-1]))?)?$/,
  dateTime:
    /^([0-9]([0-9]([0-9][1-9]|[1-9]0)|[1-9]00)|[1-9]000)(-(0[1-9]|1[0-2])(-(0[1-9]|[1-2][0-9]|3[0-1])(T([01][0-9]|2[0-3]):[0-5][0-9]:([0-5][0-9]|60)(\.[0-9]+)?(Z|(\+|-)((0[0-9]|1[0-3]):[0-5][0-9]|14:00)))?)?)?$/,
  instant:
    /^([0-9]([0-9]([0-9][1-9]|[1-9]0)|[1-9]00)|[1-9]000)-(0[1-9]|1[0-2])-(0[1-9]|[1-2][0-9]|3[0-1])T([01][0-9]|2[0-3]):[0-5][0-9]:([0-5][0-9]|60)(\.[0-9]+)?(Z|(\+|-)((0[0-9]|1[0-3]):[0-5][0-9]|14:00))$/,
  time: /^([01][0-9]|2[0-3]):[0-5][0-9]:([0-5][0-9]|60)(\.[0-9]+)?$/,
  base64Binary: /^(\s*([0-9a-zA-Z+/=]){4}\s*)+$/,
}

// ---------------------------------------------------------------------------
// Datatypes
// ---------------------------------------------------------------------------

const DATATYPES: Record<Complex, Defs> = {
  Extension: { url: req("uri") },
  Coding: { system: one("uri"), version: one("string"), code: one("code"), display: one("string"), userSelected: one("boolean") },
  CodeableConcept: { coding: many("Coding"), text: one("string") },
  Identifier: {
    use: one("code", { binding: ["usual", "official", "temp", "secondary", "old"] }),
    type: one("CodeableConcept"),
    system: one("uri"),
    value: one("string"),
    period: one("Period"),
    assigner: one("Reference"),
  },
  Reference: { reference: one("string"), type: one("uri"), identifier: one("Identifier"), display: one("string") },
  HumanName: {
    use: one("code", { binding: ["usual", "official", "temp", "nickname", "anonymous", "old", "maiden"] }),
    text: one("string"),
    family: one("string"),
    given: many("string"),
    prefix: many("string"),
    suffix: many("string"),
    period: one("Period"),
  },
  Period: { start: one("dateTime"), end: one("dateTime") },
  Quantity: {
    value: one("decimal"),
    comparator: one("code", { binding: ["<", "<=", ">=", ">"] }),
    unit: one("string"),
    system: one("uri"),
    code: one("code"),
  },
  Range: { low: one("Quantity"), high: one("Quantity") },
  Ratio: { numerator: one("Quantity"), denominator: one("Quantity") },
  Address: {
    use: one("code", { binding: ["home", "work", "temp", "old", "billing"] }),
    type: one("code", { binding: ["postal", "physical", "both"] }),
    text: one("string"),
    line: many("string"),
    city: one("string"),
    district: one("string"),
    state: one("string"),
    postalCode: one("string"),
    country: one("string"),
    period: one("Period"),
  },
  ContactPoint: {
    system: one("code", { binding: ["phone", "fax", "email", "pager", "url", "sms", "other"] }),
    value: one("string"),
    use: one("code", { binding: ["home", "work", "temp", "old", "mobile"] }),
    rank: one("positiveInt"),
    period: one("Period"),
  },
  Meta: {
    versionId: one("id"),
    lastUpdated: one("instant"),
    source: one("uri"),
    profile: many("canonical"),
    security: many("Coding"),
    tag: many("Coding"),
  },
  Narrative: {
    status: req("code", { binding: ["generated", "extensions", "additional", "empty"] }),
    div: req("string"),
  },
  Annotation: { authorReference: one("Reference"), authorString: one("string"), time: one("dateTime"), text: req("markdown") },
  Attachment: {
    contentType: one("code"),
    language: one("code"),
    data: one("base64Binary"),
    url: one("url"),
    size: one("unsignedInt"),
    hash: one("base64Binary"),
    title: one("string"),
    creation: one("dateTime"),
  },
}

/** Elements every DomainResource carries. */
const DOMAIN: Defs = {
  resourceType: req("code"),
  id: one("id"),
  meta: one("Meta"),
  implicitRules: one("uri"),
  language: one("code"),
  text: one("Narrative"),
  contained: many("Resource"),
  extension: many("Extension"),
  modifierExtension: many("Extension"),
}

// ---------------------------------------------------------------------------
// Resources
// ---------------------------------------------------------------------------

const ADMIN_GENDER = ["male", "female", "other", "unknown"] as const

const PATIENT: Defs = {
  identifier: many("Identifier"),
  active: one("boolean"),
  name: many("HumanName"),
  telecom: many("ContactPoint"),
  gender: one("code", { binding: ADMIN_GENDER }),
  birthDate: one("date"),
  deceasedBoolean: one("boolean"),
  deceasedDateTime: one("dateTime"),
  address: many("Address"),
  maritalStatus: one("CodeableConcept"),
  multipleBirthBoolean: one("boolean"),
  multipleBirthInteger: one("integer"),
  photo: many("Attachment"),
  contact: backbone({
    relationship: many("CodeableConcept"),
    name: one("HumanName"),
    telecom: many("ContactPoint"),
    address: one("Address"),
    gender: one("code", { binding: ADMIN_GENDER }),
    organization: one("Reference"),
    period: one("Period"),
  }),
  communication: backbone({ language: req("CodeableConcept"), preferred: one("boolean") }),
  generalPractitioner: many("Reference"),
  managingOrganization: one("Reference"),
  link: backbone({ other: req("Reference"), type: req("code", { binding: ["replaced-by", "replaces", "refer", "seealso"] }) }),
}

const PRACTITIONER: Defs = {
  identifier: many("Identifier"),
  active: one("boolean"),
  name: many("HumanName"),
  telecom: many("ContactPoint"),
  address: many("Address"),
  gender: one("code", { binding: ADMIN_GENDER }),
  birthDate: one("date"),
  photo: many("Attachment"),
  qualification: backbone({
    identifier: many("Identifier"),
    code: req("CodeableConcept"),
    period: one("Period"),
    issuer: one("Reference"),
  }),
  communication: many("CodeableConcept"),
}

const ORGANIZATION: Defs = {
  identifier: many("Identifier"),
  active: one("boolean"),
  type: many("CodeableConcept"),
  name: one("string"),
  alias: many("string"),
  telecom: many("ContactPoint"),
  address: many("Address"),
  partOf: one("Reference"),
  contact: backbone({
    purpose: one("CodeableConcept"),
    name: one("HumanName"),
    telecom: many("ContactPoint"),
    address: one("Address"),
  }),
  endpoint: many("Reference"),
}

const ENCOUNTER_STATUS = [
  "planned", "arrived", "triaged", "in-progress", "onleave", "finished", "cancelled", "entered-in-error", "unknown",
] as const

const ENCOUNTER: Defs = {
  identifier: many("Identifier"),
  status: req("code", { binding: ENCOUNTER_STATUS }),
  statusHistory: backbone({ status: req("code", { binding: ENCOUNTER_STATUS }), period: req("Period") }),
  class: req("Coding"),
  classHistory: backbone({ class: req("Coding"), period: req("Period") }),
  type: many("CodeableConcept"),
  serviceType: one("CodeableConcept"),
  priority: one("CodeableConcept"),
  subject: one("Reference"),
  episodeOfCare: many("Reference"),
  basedOn: many("Reference"),
  participant: backbone({ type: many("CodeableConcept"), period: one("Period"), individual: one("Reference") }),
  appointment: many("Reference"),
  period: one("Period"),
  length: one("Quantity"),
  reasonCode: many("CodeableConcept"),
  reasonReference: many("Reference"),
  diagnosis: backbone({ condition: req("Reference"), use: one("CodeableConcept"), rank: one("positiveInt") }),
  account: many("Reference"),
  hospitalization: backbone({
    preAdmissionIdentifier: one("Identifier"),
    origin: one("Reference"),
    admitSource: one("CodeableConcept"),
    reAdmission: one("CodeableConcept"),
    dietPreference: many("CodeableConcept"),
    specialCourtesy: many("CodeableConcept"),
    specialArrangement: many("CodeableConcept"),
    destination: one("Reference"),
    dischargeDisposition: one("CodeableConcept"),
  }, 1),
  location: backbone({
    location: req("Reference"),
    status: one("code", { binding: ["planned", "active", "reserved", "completed"] }),
    physicalType: one("CodeableConcept"),
    period: one("Period"),
  }),
  serviceProvider: one("Reference"),
  partOf: one("Reference"),
}

const CONDITION: Defs = {
  identifier: many("Identifier"),
  clinicalStatus: one("CodeableConcept"),
  verificationStatus: one("CodeableConcept"),
  category: many("CodeableConcept"),
  severity: one("CodeableConcept"),
  code: one("CodeableConcept"),
  bodySite: many("CodeableConcept"),
  subject: req("Reference"),
  encounter: one("Reference"),
  onsetDateTime: one("dateTime"),
  onsetAge: one("Quantity"),
  onsetPeriod: one("Period"),
  onsetRange: one("Range"),
  onsetString: one("string"),
  abatementDateTime: one("dateTime"),
  abatementAge: one("Quantity"),
  abatementPeriod: one("Period"),
  abatementRange: one("Range"),
  abatementString: one("string"),
  recordedDate: one("dateTime"),
  recorder: one("Reference"),
  asserter: one("Reference"),
  stage: backbone({ summary: one("CodeableConcept"), assessment: many("Reference"), type: one("CodeableConcept") }),
  evidence: backbone({ code: many("CodeableConcept"), detail: many("Reference") }),
  note: many("Annotation"),
}

const REFERENCE_RANGE = backbone({
  low: one("Quantity"),
  high: one("Quantity"),
  type: one("CodeableConcept"),
  appliesTo: many("CodeableConcept"),
  age: one("Range"),
  text: one("string"),
})

const OBS_VALUE: Defs = {
  valueQuantity: one("Quantity"),
  valueCodeableConcept: one("CodeableConcept"),
  valueString: one("string"),
  valueBoolean: one("boolean"),
  valueInteger: one("integer"),
  valueRange: one("Range"),
  valueRatio: one("Ratio"),
  valueSampledData: one("any"),
  valueTime: one("time"),
  valueDateTime: one("dateTime"),
  valuePeriod: one("Period"),
}

const OBSERVATION: Defs = {
  identifier: many("Identifier"),
  basedOn: many("Reference"),
  partOf: many("Reference"),
  status: req("code", {
    binding: ["registered", "preliminary", "final", "amended", "corrected", "cancelled", "entered-in-error", "unknown"],
  }),
  category: many("CodeableConcept"),
  code: req("CodeableConcept"),
  subject: one("Reference"),
  focus: many("Reference"),
  encounter: one("Reference"),
  effectiveDateTime: one("dateTime"),
  effectivePeriod: one("Period"),
  effectiveTiming: one("any"),
  effectiveInstant: one("instant"),
  issued: one("instant"),
  performer: many("Reference"),
  ...OBS_VALUE,
  dataAbsentReason: one("CodeableConcept"),
  interpretation: many("CodeableConcept"),
  note: many("Annotation"),
  bodySite: one("CodeableConcept"),
  method: one("CodeableConcept"),
  specimen: one("Reference"),
  device: one("Reference"),
  referenceRange: REFERENCE_RANGE,
  hasMember: many("Reference"),
  derivedFrom: many("Reference"),
  component: backbone({
    code: req("CodeableConcept"),
    ...OBS_VALUE,
    dataAbsentReason: one("CodeableConcept"),
    interpretation: many("CodeableConcept"),
    referenceRange: REFERENCE_RANGE,
  }),
}

const DIAGNOSTIC_REPORT: Defs = {
  identifier: many("Identifier"),
  basedOn: many("Reference"),
  status: req("code", {
    binding: ["registered", "partial", "preliminary", "final", "amended", "corrected", "appended", "cancelled", "entered-in-error", "unknown"],
  }),
  category: many("CodeableConcept"),
  code: req("CodeableConcept"),
  subject: one("Reference"),
  encounter: one("Reference"),
  effectiveDateTime: one("dateTime"),
  effectivePeriod: one("Period"),
  issued: one("instant"),
  performer: many("Reference"),
  resultsInterpreter: many("Reference"),
  specimen: many("Reference"),
  result: many("Reference"),
  imagingStudy: many("Reference"),
  media: backbone({ comment: one("string"), link: req("Reference") }),
  conclusion: one("string"),
  conclusionCode: many("CodeableConcept"),
  presentedForm: many("Attachment"),
}

const DOSAGE: ElementDef = backbone({
  sequence: one("integer"),
  text: one("string"),
  additionalInstruction: many("CodeableConcept"),
  patientInstruction: one("string"),
  timing: one("any"),
  asNeededBoolean: one("boolean"),
  asNeededCodeableConcept: one("CodeableConcept"),
  site: one("CodeableConcept"),
  route: one("CodeableConcept"),
  method: one("CodeableConcept"),
  doseAndRate: many("any"),
  maxDosePerPeriod: one("Ratio"),
  maxDosePerAdministration: one("Quantity"),
  maxDosePerLifetime: one("Quantity"),
})

const MEDICATION_REQUEST: Defs = {
  identifier: many("Identifier"),
  status: req("code", {
    binding: ["active", "on-hold", "cancelled", "completed", "entered-in-error", "stopped", "draft", "unknown"],
  }),
  statusReason: one("CodeableConcept"),
  intent: req("code", {
    binding: ["proposal", "plan", "order", "original-order", "reflex-order", "filler-order", "instance-order", "option"],
  }),
  category: many("CodeableConcept"),
  priority: one("code", { binding: ["routine", "urgent", "asap", "stat"] }),
  doNotPerform: one("boolean"),
  reportedBoolean: one("boolean"),
  reportedReference: one("Reference"),
  medicationCodeableConcept: one("CodeableConcept"),
  medicationReference: one("Reference"),
  subject: req("Reference"),
  encounter: one("Reference"),
  supportingInformation: many("Reference"),
  authoredOn: one("dateTime"),
  requester: one("Reference"),
  performer: one("Reference"),
  performerType: one("CodeableConcept"),
  recorder: one("Reference"),
  reasonCode: many("CodeableConcept"),
  reasonReference: many("Reference"),
  instantiatesCanonical: many("canonical"),
  instantiatesUri: many("uri"),
  basedOn: many("Reference"),
  groupIdentifier: one("Identifier"),
  courseOfTherapyType: one("CodeableConcept"),
  insurance: many("Reference"),
  note: many("Annotation"),
  dosageInstruction: DOSAGE,
  dispenseRequest: backbone({
    initialFill: backbone({ quantity: one("Quantity"), duration: one("Quantity") }, 1),
    dispenseInterval: one("Quantity"),
    validityPeriod: one("Period"),
    numberOfRepeatsAllowed: one("unsignedInt"),
    quantity: one("Quantity"),
    expectedSupplyDuration: one("Quantity"),
    performer: one("Reference"),
  }, 1),
  substitution: backbone({
    allowedBoolean: one("boolean"),
    allowedCodeableConcept: one("CodeableConcept"),
    reason: one("CodeableConcept"),
  }, 1),
  priorPrescription: one("Reference"),
  detectedIssue: many("Reference"),
  eventHistory: many("Reference"),
}

const MEDICATION_DISPENSE: Defs = {
  identifier: many("Identifier"),
  partOf: many("Reference"),
  status: req("code", {
    binding: ["preparation", "in-progress", "cancelled", "on-hold", "completed", "entered-in-error", "stopped", "declined", "unknown"],
  }),
  statusReasonCodeableConcept: one("CodeableConcept"),
  statusReasonReference: one("Reference"),
  category: one("CodeableConcept"),
  medicationCodeableConcept: one("CodeableConcept"),
  medicationReference: one("Reference"),
  subject: one("Reference"),
  context: one("Reference"),
  supportingInformation: many("Reference"),
  performer: backbone({ function: one("CodeableConcept"), actor: req("Reference") }),
  location: one("Reference"),
  authorizingPrescription: many("Reference"),
  type: one("CodeableConcept"),
  quantity: one("Quantity"),
  daysSupply: one("Quantity"),
  whenPrepared: one("dateTime"),
  whenHandedOver: one("dateTime"),
  destination: one("Reference"),
  receiver: many("Reference"),
  note: many("Annotation"),
  dosageInstruction: DOSAGE,
  substitution: many("any"),
  detectedIssue: many("Reference"),
  eventHistory: many("Reference"),
}

const SPECIMEN: Defs = {
  identifier: many("Identifier"),
  accessionIdentifier: one("Identifier"),
  status: one("code", { binding: ["available", "unavailable", "unsatisfactory", "entered-in-error"] }),
  type: one("CodeableConcept"),
  subject: one("Reference"),
  receivedTime: one("dateTime"),
  parent: many("Reference"),
  request: many("Reference"),
  collection: backbone({
    collector: one("Reference"),
    collectedDateTime: one("dateTime"),
    collectedPeriod: one("Period"),
    duration: one("any"),
    quantity: one("Quantity"),
    method: one("CodeableConcept"),
    bodySite: one("CodeableConcept"),
    fastingStatusCodeableConcept: one("CodeableConcept"),
    fastingStatusDuration: one("any"),
  }, 1),
  processing: many("any"),
  container: many("any"),
  condition: many("CodeableConcept"),
  note: many("Annotation"),
}

const SERVICE_REQUEST: Defs = {
  identifier: many("Identifier"),
  instantiatesCanonical: many("canonical"),
  instantiatesUri: many("uri"),
  basedOn: many("Reference"),
  replaces: many("Reference"),
  requisition: one("Identifier"),
  status: req("code", { binding: ["draft", "active", "on-hold", "revoked", "completed", "entered-in-error", "unknown"] }),
  intent: req("code", {
    binding: ["proposal", "plan", "directive", "order", "original-order", "reflex-order", "filler-order", "instance-order", "option"],
  }),
  category: many("CodeableConcept"),
  priority: one("code", { binding: ["routine", "urgent", "asap", "stat"] }),
  doNotPerform: one("boolean"),
  code: one("CodeableConcept"),
  orderDetail: many("CodeableConcept"),
  quantityQuantity: one("Quantity"),
  quantityRatio: one("Ratio"),
  quantityRange: one("Range"),
  subject: req("Reference"),
  encounter: one("Reference"),
  occurrenceDateTime: one("dateTime"),
  occurrencePeriod: one("Period"),
  occurrenceTiming: one("any"),
  asNeededBoolean: one("boolean"),
  asNeededCodeableConcept: one("CodeableConcept"),
  authoredOn: one("dateTime"),
  requester: one("Reference"),
  performerType: one("CodeableConcept"),
  performer: many("Reference"),
  locationCode: many("CodeableConcept"),
  locationReference: many("Reference"),
  reasonCode: many("CodeableConcept"),
  reasonReference: many("Reference"),
  insurance: many("Reference"),
  supportingInfo: many("Reference"),
  specimen: many("Reference"),
  bodySite: many("CodeableConcept"),
  note: many("Annotation"),
  patientInstruction: one("string"),
  relevantHistory: many("Reference"),
}

const BUNDLE: Defs = {
  resourceType: req("code"),
  id: one("id"),
  meta: one("Meta"),
  implicitRules: one("uri"),
  language: one("code"),
  identifier: one("Identifier"),
  type: req("code", {
    binding: ["document", "message", "transaction", "transaction-response", "batch", "batch-response", "history", "searchset", "collection"],
  }),
  timestamp: one("instant"),
  total: one("unsignedInt"),
  link: backbone({ relation: req("string"), url: req("uri") }),
  entry: backbone({
    link: many("any"),
    fullUrl: one("uri"),
    resource: one("Resource"),
    search: backbone({ mode: one("code", { binding: ["match", "include", "outcome"] }), score: one("decimal") }, 1),
    request: backbone({
      method: req("code", { binding: ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH"] }),
      url: req("uri"),
      ifNoneMatch: one("string"),
      ifModifiedSince: one("instant"),
      ifMatch: one("string"),
      ifNoneExist: one("string"),
    }, 1),
    response: backbone({
      status: req("string"),
      location: one("uri"),
      etag: one("string"),
      lastModified: one("instant"),
      outcome: one("Resource"),
    }, 1),
  }),
  signature: one("any"),
}

const OPERATION_OUTCOME: Defs = {
  issue: {
    type: "Backbone",
    min: 1,
    max: "*",
    elements: {
      severity: req("code", { binding: ["fatal", "error", "warning", "information"] }),
      code: req("code"),
      details: one("CodeableConcept"),
      diagnostics: one("string"),
      location: many("string"),
      expression: many("string"),
    },
  },
}

const RESOURCES: Record<string, Defs> = {
  Patient: { ...DOMAIN, ...PATIENT },
  Practitioner: { ...DOMAIN, ...PRACTITIONER },
  Organization: { ...DOMAIN, ...ORGANIZATION },
  Encounter: { ...DOMAIN, ...ENCOUNTER },
  Condition: { ...DOMAIN, ...CONDITION },
  Observation: { ...DOMAIN, ...OBSERVATION },
  DiagnosticReport: { ...DOMAIN, ...DIAGNOSTIC_REPORT },
  MedicationRequest: { ...DOMAIN, ...MEDICATION_REQUEST },
  MedicationDispense: { ...DOMAIN, ...MEDICATION_DISPENSE },
  Specimen: { ...DOMAIN, ...SPECIMEN },
  ServiceRequest: { ...DOMAIN, ...SERVICE_REQUEST },
  Bundle: BUNDLE,
  OperationOutcome: { ...DOMAIN, ...OPERATION_OUTCOME },
}

/** Choice groups that must have exactly one variant present. */
const REQUIRED_CHOICES: Record<string, string[][]> = {
  MedicationRequest: [["medicationCodeableConcept", "medicationReference"]],
  MedicationDispense: [["medicationCodeableConcept", "medicationReference"]],
}

export const VALIDATABLE_FHIR_RESOURCES = Object.keys(RESOURCES)

export type FhirValidationIssue = { path: string; message: string }

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

/** `valueQuantity` → `value`, so two variants of one choice can be detected. */
const CHOICE_SUFFIXES = [
  "Quantity", "CodeableConcept", "String", "Boolean", "Integer", "Range", "Ratio", "SampledData", "Time",
  "DateTime", "Period", "Timing", "Instant", "Reference", "Age", "Duration",
]
function choiceRoot(name: string, defs: Defs): string | null {
  for (const suffix of CHOICE_SUFFIXES) {
    if (name.length > suffix.length && name.endsWith(suffix)) {
      const root = name.slice(0, -suffix.length)
      const siblings = Object.keys(defs).filter((k) => k !== name && k.startsWith(root) && CHOICE_SUFFIXES.includes(k.slice(root.length)))
      if (siblings.length) return root
    }
  }
  return null
}

function checkPrimitive(type: Primitive, value: unknown, path: string, out: FhirValidationIssue[], binding?: readonly string[]) {
  switch (type) {
    case "boolean":
      if (typeof value !== "boolean") out.push({ path, message: "must be a boolean" })
      return
    case "integer":
    case "positiveInt":
    case "unsignedInt":
      if (typeof value !== "number" || !Number.isInteger(value)) {
        out.push({ path, message: `must be an ${type}` })
      } else if (type === "positiveInt" && value < 1) {
        out.push({ path, message: "must be ≥ 1" })
      } else if (type === "unsignedInt" && value < 0) {
        out.push({ path, message: "must be ≥ 0" })
      }
      return
    case "decimal":
      if (typeof value !== "number" || !Number.isFinite(value)) out.push({ path, message: "must be a JSON number" })
      return
    default: {
      if (typeof value !== "string") {
        out.push({ path, message: `must be a ${type} string` })
        return
      }
      if (value.length === 0) {
        out.push({ path, message: "must not be an empty string" })
        return
      }
      if (type === "string" || type === "markdown") {
        if (value.trim().length === 0) out.push({ path, message: "must contain non-whitespace" })
      }
      const re = PRIMITIVE_RE[type]
      if (re && !re.test(value)) out.push({ path, message: `is not a valid ${type}` })
      if (binding && !binding.includes(value)) {
        out.push({ path, message: `must be one of ${binding.join(" | ")}` })
      }
    }
  }
}

function checkValue(def: ElementDef, value: unknown, path: string, out: FhirValidationIssue[], depth: number) {
  if (value === null) {
    out.push({ path, message: "null is not allowed in FHIR JSON" })
    return
  }
  const t = def.type
  if (t === "any") return
  if (t === "Resource") {
    if (!isPlainObject(value)) {
      out.push({ path, message: "must be a resource object" })
      return
    }
    validateInto(value, path, out, depth + 1)
    return
  }
  if (t === "Backbone" || t in DATATYPES) {
    if (!isPlainObject(value)) {
      out.push({ path, message: `must be an object (${t === "Backbone" ? "BackboneElement" : t})` })
      return
    }
    const defs: Defs =
      t === "Backbone"
        ? { id: one("string"), extension: many("Extension"), modifierExtension: many("Extension"), ...(def.elements ?? {}) }
        : { id: one("string"), extension: many("Extension"), ...DATATYPES[t as Complex] }
    checkObject(defs, value, path, out, depth)
    if (t === "Reference" && !value.reference && !value.identifier && !value.display) {
      out.push({ path, message: "Reference needs reference, identifier or display" })
    }
    if (t === "Extension") {
      const valueKeys = Object.keys(value).filter((k) => k.startsWith("value"))
      if (valueKeys.length > 1) out.push({ path, message: "Extension has more than one value[x]" })
    }
    return
  }
  checkPrimitive(t as Primitive, value, path, out, def.binding)
}

function checkObject(defs: Defs, obj: Record<string, unknown>, path: string, out: FhirValidationIssue[], depth: number) {
  if (Object.keys(obj).length === 0) out.push({ path, message: "must not be an empty object" })
  const isExtensionDef = defs.url && defs.url.min === 1 && Object.keys(defs).length <= 4
  const seenChoice = new Map<string, string>()
  for (const [key, value] of Object.entries(obj)) {
    // Primitive extensions (`_birthDate`) are allowed alongside their element.
    if (key.startsWith("_") && defs[key.slice(1)]) continue
    // Extension.value[x] can be any type; check shape loosely.
    if (isExtensionDef && key.startsWith("value")) continue
    const def = defs[key]
    const p = path ? `${path}.${key}` : key
    if (!def) {
      out.push({ path: p, message: "is not an element of this type in FHIR R4" })
      continue
    }
    const root = choiceRoot(key, defs)
    if (root) {
      const prior = seenChoice.get(root)
      if (prior) out.push({ path: p, message: `only one of ${root}[x] may be present (also ${prior})` })
      else seenChoice.set(root, key)
    }
    if (def.max === "*") {
      if (!Array.isArray(value)) {
        out.push({ path: p, message: "must be an array (cardinality 0..*)" })
        continue
      }
      if (value.length === 0) out.push({ path: p, message: "must not be an empty array" })
      value.forEach((item, i) => checkValue(def, item, `${p}[${i}]`, out, depth))
    } else {
      if (Array.isArray(value)) {
        out.push({ path: p, message: "must not be an array (cardinality ..1)" })
        continue
      }
      checkValue(def, value, p, out, depth)
    }
  }
  for (const [key, def] of Object.entries(defs)) {
    if (def.min === 1 && obj[key] === undefined) {
      out.push({ path: path ? `${path}.${key}` : key, message: "is required" })
    }
  }
}

function validateInto(resource: Record<string, unknown>, path: string, out: FhirValidationIssue[], depth: number) {
  if (depth > 4) {
    out.push({ path, message: "resources nested too deeply" })
    return
  }
  const type = resource.resourceType
  if (typeof type !== "string" || !type) {
    out.push({ path: path ? `${path}.resourceType` : "resourceType", message: "is required" })
    return
  }
  const defs = RESOURCES[type]
  if (!defs) {
    out.push({ path: path ? `${path}.resourceType` : "resourceType", message: `${type} is not supported by Synapse` })
    return
  }
  checkObject(defs, resource, path, out, depth)
  for (const group of REQUIRED_CHOICES[type] ?? []) {
    if (!group.some((k) => resource[k] !== undefined)) {
      out.push({ path: path ? `${path}.${group[0]}` : group[0]!, message: `one of ${group.join(" | ")} is required` })
    }
  }
  if (type === "Observation") {
    const hasValue = Object.keys(resource).some((k) => k.startsWith("value"))
    if (hasValue && resource.dataAbsentReason !== undefined) {
      out.push({ path: path ? `${path}.dataAbsentReason` : "dataAbsentReason", message: "obs-6: dataAbsentReason only when there is no value" })
    }
  }
}

/** Validate one resource (or Bundle) against the R4 definitions above. Empty = valid. */
export function validateR4(resource: unknown): FhirValidationIssue[] {
  const out: FhirValidationIssue[] = []
  if (!isPlainObject(resource)) return [{ path: "", message: "a FHIR resource must be a JSON object" }]
  validateInto(resource, "", out, 0)
  return out
}

/** Convenience: an OperationOutcome listing the issues, for 400/422 responses. */
export function validationOutcome(issues: FhirValidationIssue[]) {
  return {
    resourceType: "OperationOutcome" as const,
    issue: issues.slice(0, 50).map((i) => ({
      severity: "error" as const,
      code: "structure",
      diagnostics: `${i.path || "(resource)"}: ${i.message}`,
      expression: i.path ? [i.path] : undefined,
    })),
  }
}
