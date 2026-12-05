/**
 * FHIR import (UgandaEMR / OpenMRS → Synapse) for Patient and Encounter.
 *
 * Pure: these functions validate an inbound resource, extract the fields
 * Synapse stores, and decide what to do with duplicate candidates. The route
 * does the reads and writes. Identity rule: never auto-merge on name alone.
 *
 *   already imported from this partner (same source id)   → link (idempotent)
 *   no duplicate candidates                                → create
 *   one candidate sharing the national ID                  → link
 *   anything else with candidates                          → review (nothing written)
 */

import { validateR4, type FhirValidationIssue } from "./validate"
import { SYSTEMS } from "./systems"

export type ImportedPatient = {
  sourceId: string
  fullName: string
  dob?: string
  sex: "M" | "F" | null
  phone?: string
  district?: string
  nin?: string
  sourceIdentifiers: Array<{ system: string; value: string }>
}

export type ImportedEncounter = {
  sourceId: string
  subject: { kind: "local"; id: string } | { kind: "source"; sourceId: string }
  status: "open" | "in_progress" | "completed" | "cancelled"
  visitDate: string
  chiefComplaint?: string
  classCode?: string
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; issues: FhirValidationIssue[] }

const NIN_SYSTEM_HINTS = [SYSTEMS.ugNin, "nin", "national", "nira"]
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined
}

export function isLikelyUgandanNin(value: string): boolean {
  return /^[A-Z]{2}[A-Z0-9]{12}$/.test(value.trim().toUpperCase())
}

export function parseInboundPatient(resource: unknown): ParseResult<ImportedPatient> {
  const issues = validateR4(resource)
  if (issues.length) return { ok: false, issues }
  const r = resource as Record<string, unknown>
  if (r.resourceType !== "Patient") return { ok: false, issues: [{ path: "resourceType", message: "expected Patient" }] }
  const sourceId = str(r.id)
  if (!sourceId) return { ok: false, issues: [{ path: "id", message: "the partner's Patient.id is required for idempotent import" }] }

  const names = (r.name as Array<Record<string, unknown>> | undefined) ?? []
  const name = names.find((n) => n.use === "official") ?? names.find((n) => n.use !== "old") ?? names[0]
  const fullName =
    str(name?.text) ??
    [...(((name?.given as string[]) ?? [])), str(name?.family)].filter(Boolean).join(" ").trim()
  if (!fullName) return { ok: false, issues: [{ path: "name", message: "a name is required" }] }

  const identifiers = ((r.identifier as Array<Record<string, unknown>>) ?? [])
    .map((i) => ({ system: str(i.system) ?? "", value: str(i.value) ?? "", typeCode: ((i.type as Record<string, unknown>)?.coding as Array<Record<string, unknown>> | undefined)?.[0]?.code }))
    .filter((i) => i.value)
  const ninId = identifiers.find(
    (i) => i.typeCode === "NI" || NIN_SYSTEM_HINTS.some((h) => i.system.toLowerCase().includes(h)),
  )
  const nin = ninId && isLikelyUgandanNin(ninId.value) ? ninId.value.toUpperCase() : undefined

  const gender = str(r.gender)
  const phone = ((r.telecom as Array<Record<string, unknown>>) ?? []).find((t) => t.system === "phone" || t.system === "sms")
  const address = ((r.address as Array<Record<string, unknown>>) ?? [])[0]

  return {
    ok: true,
    value: {
      sourceId,
      fullName: fullName.replace(/\s+/g, " ").slice(0, 200),
      dob: str(r.birthDate)?.slice(0, 10),
      sex: gender === "male" ? "M" : gender === "female" ? "F" : null,
      phone: str(phone?.value)?.slice(0, 30),
      district: (str(address?.district) ?? str(address?.city))?.slice(0, 80),
      nin,
      sourceIdentifiers: identifiers.map(({ system, value }) => ({ system, value })).slice(0, 10),
    },
  }
}

const ENCOUNTER_STATUS_IN: Record<string, ImportedEncounter["status"]> = {
  planned: "open",
  arrived: "open",
  triaged: "open",
  "in-progress": "in_progress",
  onleave: "in_progress",
  finished: "completed",
  cancelled: "cancelled",
}

export function parseInboundEncounter(resource: unknown): ParseResult<ImportedEncounter> {
  const issues = validateR4(resource)
  if (issues.length) return { ok: false, issues }
  const r = resource as Record<string, unknown>
  if (r.resourceType !== "Encounter") return { ok: false, issues: [{ path: "resourceType", message: "expected Encounter" }] }
  const sourceId = str(r.id)
  if (!sourceId) return { ok: false, issues: [{ path: "id", message: "the partner's Encounter.id is required" }] }
  const status = ENCOUNTER_STATUS_IN[String(r.status)]
  if (!status) return { ok: false, issues: [{ path: "status", message: `status ${String(r.status)} cannot be imported` }] }
  const reference = str((r.subject as Record<string, unknown> | undefined)?.reference)
  if (!reference?.startsWith("Patient/")) return { ok: false, issues: [{ path: "subject", message: "subject must reference a Patient" }] }
  const subjectId = reference.slice("Patient/".length)
  const period = r.period as Record<string, unknown> | undefined
  const visitDate = str(period?.start)
  if (!visitDate || Number.isNaN(new Date(visitDate).getTime())) {
    return { ok: false, issues: [{ path: "period.start", message: "period.start is required" }] }
  }
  const reason = ((r.reasonCode as Array<Record<string, unknown>>) ?? [])[0]
  return {
    ok: true,
    value: {
      sourceId,
      subject: UUID_RE.test(subjectId) ? { kind: "local", id: subjectId } : { kind: "source", sourceId: subjectId },
      status,
      visitDate: new Date(visitDate).toISOString(),
      chiefComplaint: str(reason?.text)?.slice(0, 2000),
      classCode: str((r.class as Record<string, unknown>)?.code),
    },
  }
}

export type DuplicateCandidateLite = { id: string; nin?: string | null; dob?: string | null }

export type MatchDecision =
  | { action: "link"; patientId: string; reason: string }
  | { action: "create"; reason: string }
  | { action: "review"; candidateIds: string[]; reason: string }

export function decidePatientMatch(params: {
  previouslyImportedId?: string | null
  incoming: ImportedPatient
  candidates: DuplicateCandidateLite[]
}): MatchDecision {
  if (params.previouslyImportedId) {
    return { action: "link", patientId: params.previouslyImportedId, reason: "already imported from this partner" }
  }
  if (params.candidates.length === 0) return { action: "create", reason: "no duplicate candidates" }
  const nin = params.incoming.nin?.toUpperCase()
  if (nin) {
    const same = params.candidates.filter((c) => c.nin && c.nin.trim().toUpperCase() === nin)
    if (same.length === 1) {
      const c = same[0]!
      const dobConflict = params.incoming.dob && c.dob && c.dob.slice(0, 10) !== params.incoming.dob
      if (!dobConflict) return { action: "link", patientId: c.id, reason: "same national ID" }
    }
  }
  return {
    action: "review",
    candidateIds: params.candidates.map((c) => c.id),
    reason: "possible duplicate: a person must confirm before the record is linked or created",
  }
}
