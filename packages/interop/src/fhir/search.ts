/**
 * Parse FHIR search query strings into a typed plan the route applies to a
 * Supabase query. Unknown parameters are reported (handling=strict semantics),
 * so a partner never silently gets an unfiltered result.
 */

import { FHIR_SEARCH_PARAMS, type ProvenFhirResource } from "./r4"

export type DateBound = { op: "eq" | "ge" | "le" | "gt" | "lt"; value: string }

export type SearchPlan = {
  ids: string[]
  patient?: string
  encounter?: string
  code?: { system?: string; code: string }
  identifier?: { system?: string; value: string }
  name?: string
  gender?: string
  status?: string
  category?: string
  accession?: string
  birthdate?: DateBound[]
  date: DateBound[]
  lastUpdated: DateBound[]
  count: number
  offset: number
}

export const MAX_PAGE = 100
export const DEFAULT_PAGE = 50

const CONTROL = new Set(["_count", "_offset", "_format", "_summary"])
const DATE_RE = /^(eq|ge|le|gt|lt)?(\d{4}(-\d{2}(-\d{2}(T[0-9:.]+(Z|[+-]\d{2}:\d{2})?)?)?)?)$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function refId(value: string, type: string): string | null {
  const v = value.trim()
  const id = v.startsWith(`${type}/`) ? v.slice(type.length + 1) : v
  return UUID_RE.test(id) ? id : null
}

function token(value: string): { system?: string; code: string } | null {
  const v = value.trim()
  if (!v) return null
  const bar = v.indexOf("|")
  if (bar === -1) return { code: v }
  const system = v.slice(0, bar)
  const code = v.slice(bar + 1)
  if (!code) return null
  return system ? { system, code } : { code }
}

function dates(values: string[]): DateBound[] | null {
  const out: DateBound[] = []
  for (const raw of values) {
    const m = DATE_RE.exec(raw.trim())
    if (!m) return null
    out.push({ op: (m[1] as DateBound["op"]) ?? "eq", value: m[2]! })
  }
  return out
}

export type SearchParseResult = { ok: true; plan: SearchPlan } | { ok: false; error: string }

export function parseFhirSearch(resource: ProvenFhirResource, params: URLSearchParams): SearchParseResult {
  const allowed = new Set(FHIR_SEARCH_PARAMS[resource])
  const plan: SearchPlan = { ids: [], date: [], lastUpdated: [], count: DEFAULT_PAGE, offset: 0 }
  const keys = [...new Set(params.keys())]
  for (const key of keys) {
    const values = params.getAll(key).flatMap((v) => (key === "_id" ? v.split(",") : [v]))
    if (CONTROL.has(key)) continue
    const base = key.split(":")[0]!
    if (!allowed.has(base) || key.includes(":")) {
      return { ok: false, error: `Search parameter '${key}' is not supported on ${resource}` }
    }
    const v = values[0] ?? ""
    switch (base) {
      case "_id": {
        const ids = values.map((x) => x.trim()).filter(Boolean)
        if (!ids.every((x) => UUID_RE.test(x))) return { ok: false, error: "_id must be one or more ids" }
        plan.ids = ids.slice(0, MAX_PAGE)
        break
      }
      case "patient":
      case "encounter": {
        const id = refId(v, base === "patient" ? "Patient" : "Encounter")
        if (!id) return { ok: false, error: `${base} must be a ${base === "patient" ? "Patient" : "Encounter"} id` }
        plan[base] = id
        break
      }
      case "code": {
        const t = token(v)
        if (!t) return { ok: false, error: "code must be [system|]code" }
        plan.code = t
        break
      }
      case "identifier": {
        const t = token(v)
        if (!t) return { ok: false, error: "identifier must be [system|]value" }
        plan.identifier = { system: t.system, value: t.code }
        break
      }
      case "name":
        if (v.trim().length < 2) return { ok: false, error: "name needs at least 2 characters" }
        plan.name = v.trim().slice(0, 100)
        break
      case "gender":
        if (!["male", "female", "other", "unknown"].includes(v)) return { ok: false, error: "gender must be male|female|other|unknown" }
        plan.gender = v
        break
      case "status":
        plan.status = v.trim()
        break
      case "category":
        plan.category = v.trim()
        break
      case "accession":
        plan.accession = v.trim()
        break
      case "birthdate":
      case "date":
      case "_lastUpdated": {
        const d = dates(values)
        if (!d) return { ok: false, error: `${base} must be [eq|ge|le|gt|lt]YYYY[-MM[-DD[Thh:mm:ss]]]` }
        if (base === "birthdate") plan.birthdate = d
        else if (base === "date") plan.date = d
        else plan.lastUpdated = d
        break
      }
    }
  }
  const count = params.get("_count")
  if (count !== null) {
    const n = Number(count)
    if (!Number.isInteger(n) || n < 0) return { ok: false, error: "_count must be a non-negative integer" }
    plan.count = Math.min(n, MAX_PAGE)
  }
  const offset = params.get("_offset")
  if (offset !== null) {
    const n = Number(offset)
    if (!Number.isInteger(n) || n < 0 || n > 10_000) return { ok: false, error: "_offset must be 0–10000" }
    plan.offset = n
  }
  return { ok: true, plan }
}

/** Query string for the next page, preserving every parameter except _offset. */
export function nextPageQuery(params: URLSearchParams, plan: SearchPlan, returned: number): string | null {
  if (returned < plan.count || plan.count === 0) return null
  const next = new URLSearchParams(params)
  next.set("_offset", String(plan.offset + plan.count))
  next.set("_count", String(plan.count))
  return next.toString()
}

/** Expand a FHIR date prefix bound to an ISO range edge for Postgres comparison. */
export function dateBoundFilters(bounds: DateBound[]): Array<{ op: "gte" | "lte" | "gt" | "lt"; value: string }> {
  const out: Array<{ op: "gte" | "lte" | "gt" | "lt"; value: string }> = []
  for (const b of bounds) {
    const { start, end } = precisionRange(b.value)
    if (b.op === "eq") {
      out.push({ op: "gte", value: start }, { op: "lt", value: end })
    } else if (b.op === "ge") out.push({ op: "gte", value: start })
    else if (b.op === "gt") out.push({ op: "gte", value: end })
    else if (b.op === "lt") out.push({ op: "lt", value: start })
    else out.push({ op: "lt", value: end })
  }
  return out
}

function precisionRange(v: string): { start: string; end: string } {
  if (v.includes("T")) {
    const d = new Date(v)
    return { start: d.toISOString(), end: new Date(d.getTime() + 1000).toISOString() }
  }
  const [y, m, d] = v.split("-").map(Number) as [number, number?, number?]
  if (d) return { start: iso(y, m! - 1, d), end: iso(y, m! - 1, d + 1) }
  if (m) return { start: iso(y, m - 1, 1), end: iso(y, m, 1) }
  return { start: iso(y, 0, 1), end: iso(y + 1, 0, 1) }
}

function iso(y: number, m: number, d: number) {
  return new Date(Date.UTC(y, m, d)).toISOString()
}
