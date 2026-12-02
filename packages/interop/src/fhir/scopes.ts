/**
 * SMART-on-FHIR scopes (v1 and v2 syntax) for partner access.
 *
 *   system/Patient.read        v1: read + search
 *   system/Patient.write       v1: create + update
 *   system/*.read              v1 wildcard
 *   system/Observation.rs      v2: read + search
 *   system/Patient.cu          v2: create + update
 *
 * Partners (UgandaEMR, OpenMRS, an insurer's claims engine) authenticate as
 * systems, never as a user, so only the `system/` context is granted to API
 * keys. Signed-in staff are mapped to `user/` scopes for in-app reads.
 */

export type FhirInteraction = "read" | "search" | "create" | "update"

export type ParsedScope = {
  context: "system" | "user" | "patient"
  resource: string
  interactions: Set<FhirInteraction>
}

const V1: Record<string, FhirInteraction[]> = {
  read: ["read", "search"],
  write: ["create", "update"],
  "*": ["read", "search", "create", "update"],
}

const V2_LETTER: Record<string, FhirInteraction | null> = {
  c: "create",
  r: "read",
  u: "update",
  d: null, // delete is never granted on Synapse
  s: "search",
}

const SCOPE_RE = /^(system|user|patient)\/([A-Za-z]+|\*)\.([a-z*]+)$/

export function parseScope(raw: string): ParsedScope | null {
  const m = SCOPE_RE.exec(raw.trim())
  if (!m) return null
  const [, context, resource, perms] = m as unknown as [string, ParsedScope["context"], string, string]
  if (V1[perms]) return { context, resource, interactions: new Set(V1[perms]) }
  // v2: letters in c-r-u-d-s order, each at most once.
  if (!/^c?r?u?d?s?$/.test(perms)) return null
  const interactions = new Set<FhirInteraction>()
  for (const letter of perms) {
    const i = V2_LETTER[letter]
    if (i) interactions.add(i)
  }
  if (!interactions.size) return null
  return { context, resource, interactions }
}

export function parseScopes(raw: string | string[]): ParsedScope[] {
  const list = Array.isArray(raw) ? raw : raw.split(/\s+/)
  return list.map(parseScope).filter((s): s is ParsedScope => s !== null)
}

/** True when any granted scope allows `interaction` on `resource`. */
export function scopeAllows(granted: ParsedScope[], resource: string, interaction: FhirInteraction): boolean {
  return granted.some(
    (s) => (s.resource === "*" || s.resource === resource) && s.interactions.has(interaction),
  )
}

/** Scopes a partner may be granted, for validation of the admin form. */
export const GRANTABLE_RESOURCES = [
  "Patient",
  "Encounter",
  "Observation",
  "Condition",
  "MedicationRequest",
  "DiagnosticReport",
  "Practitioner",
  "Organization",
  "Specimen",
] as const

export const WRITABLE_RESOURCES = ["Patient", "Encounter"] as const

/**
 * Normalise a requested scope list for a new partner client: only `system/`
 * scopes, only resources we serve, write only where Synapse accepts writes.
 * Returns the cleaned list and anything refused, so the UI can say why.
 */
export function normaliseGrantedScopes(requested: string[]): { granted: string[]; refused: string[] } {
  const granted: string[] = []
  const refused: string[] = []
  for (const raw of requested) {
    const s = parseScope(raw)
    if (!s || s.context !== "system") {
      refused.push(raw)
      continue
    }
    const resourceOk = s.resource === "*" || (GRANTABLE_RESOURCES as readonly string[]).includes(s.resource)
    const wantsWrite = s.interactions.has("create") || s.interactions.has("update")
    const writeOk = !wantsWrite || (WRITABLE_RESOURCES as readonly string[]).includes(s.resource)
    if (!resourceOk || !writeOk) {
      refused.push(raw)
      continue
    }
    if (!granted.includes(raw.trim())) granted.push(raw.trim())
  }
  return { granted, refused }
}

/** Narrow a token request's `scope` to what the client was granted (RFC 6749 §3.3). */
export function intersectScopes(requested: string | null | undefined, granted: string[]): string[] {
  if (!requested || !requested.trim()) return [...granted]
  const want = requested.split(/\s+/).filter(Boolean)
  return want.filter((w) => granted.includes(w))
}
