/**
 * DHIS2 /api/dataValueSets responses. 2.38+ wraps the ImportSummary in a
 * WebMessage ({ httpStatus, status, response }); older servers return the
 * ImportSummary itself. HTTP 200 is not success on its own: a summary with
 * status ERROR, or values ignored with conflicts, means the report did not land.
 */

export type Dhis2ImportCounts = { imported: number; updated: number; ignored: number; deleted: number }
export type Dhis2Conflict = { object: string; value: string }

export type Dhis2ImportOutcome = {
  status: "SUCCESS" | "WARNING" | "ERROR" | "UNKNOWN"
  counts: Dhis2ImportCounts
  conflicts: Dhis2Conflict[]
  accepted: boolean
}

function n(v: unknown): number {
  const x = Number(v)
  return Number.isFinite(x) ? x : 0
}

export function parseDhis2ImportSummary(body: unknown): Dhis2ImportOutcome {
  const root = (body && typeof body === "object" ? body : {}) as Record<string, unknown>
  const summary = (root.response && typeof root.response === "object" ? root.response : root) as Record<string, unknown>
  const raw = String(summary.status ?? root.status ?? "").toUpperCase()
  const status: Dhis2ImportOutcome["status"] =
    raw === "SUCCESS" || raw === "OK" ? "SUCCESS" : raw === "WARNING" ? "WARNING" : raw === "ERROR" ? "ERROR" : "UNKNOWN"
  const c = (summary.importCount ?? {}) as Record<string, unknown>
  const counts = { imported: n(c.imported), updated: n(c.updated), ignored: n(c.ignored), deleted: n(c.deleted) }
  const conflicts = (Array.isArray(summary.conflicts) ? summary.conflicts : [])
    .slice(0, 50)
    .map((x) => {
      const o = (x ?? {}) as Record<string, unknown>
      return { object: String(o.object ?? ""), value: String(o.value ?? "").slice(0, 300) }
    })
  const accepted = status === "SUCCESS" || (status === "WARNING" && counts.ignored === 0 && conflicts.length === 0)
  return { status, counts, conflicts, accepted }
}
