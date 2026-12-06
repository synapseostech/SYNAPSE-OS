export const INCIDENT_SEVERITIES = ["SEV1", "SEV2", "SEV3", "SEV4"] as const
export const INCIDENT_STATUSES = ["INVESTIGATING", "IDENTIFIED", "MITIGATING", "MONITORING", "RESOLVED"] as const

export const SEVERITY_HELP: Record<(typeof INCIDENT_SEVERITIES)[number], string> = {
  SEV1: "Patients or facilities cannot work",
  SEV2: "A main feature is broken for many",
  SEV3: "Degraded or a workaround exists",
  SEV4: "Minor, cosmetic",
}

export type IncidentUpdate = { at: string; status: string; note: string; by: string | null }

/** Timeline entries are kept newest last and capped so the row stays small. */
export function appendIncidentUpdate(existing: unknown, update: IncidentUpdate, cap = 100): IncidentUpdate[] {
  const list = Array.isArray(existing)
    ? existing.filter((u): u is IncidentUpdate => Boolean(u) && typeof u === "object" && typeof (u as IncidentUpdate).at === "string")
    : []
  return [...list, update].slice(-cap)
}

export function incidentDuration(startedAt: string | null | undefined, resolvedAt: string | null | undefined, now = new Date()): string {
  if (!startedAt) return "—"
  const end = resolvedAt ? new Date(resolvedAt) : now
  const minutes = Math.max(0, Math.round((end.getTime() - new Date(startedAt).getTime()) / 60_000))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours} h ${minutes % 60} min`
  return `${Math.floor(hours / 24)} days`
}
