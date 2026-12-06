/**
 * Summaries of ai_call_logs for the platform AI page. Pure functions over the
 * rows so they can be tested without a database.
 */

export type AiLogRow = {
  created_at: string
  feature: string
  provider: string | null
  model: string | null
  success: boolean
  failure: string | null
  latency_ms: number | null
  tenant_id: string | null
  identifiers_removed: number | null
}

export type UsageGroup = {
  key: string
  calls: number
  ok: number
  successRate: number | null
  p50Ms: number | null
  p95Ms: number | null
  failures: Record<string, number>
}

export type AiUsageSummary = {
  calls: number
  ok: number
  successRate: number | null
  p50Ms: number | null
  p95Ms: number | null
  identifiersRemoved: number
  switchedOff: number
  lastCallAt: string | null
  byFeature: UsageGroup[]
  byProvider: UsageGroup[]
  byTenant: UsageGroup[]
  daily: Array<{ day: string; calls: number; failed: number }>
}

export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]!
}

function group(rows: AiLogRow[], keyOf: (r: AiLogRow) => string | null): UsageGroup[] {
  const buckets = new Map<string, AiLogRow[]>()
  for (const row of rows) {
    const key = keyOf(row)
    if (!key) continue
    const list = buckets.get(key) ?? []
    list.push(row)
    buckets.set(key, list)
  }
  return [...buckets.entries()]
    .map(([key, list]) => {
      const ok = list.filter((r) => r.success).length
      const latencies = list.filter((r) => r.success && typeof r.latency_ms === "number").map((r) => r.latency_ms!).sort((a, b) => a - b)
      const failures: Record<string, number> = {}
      for (const r of list) if (!r.success) failures[r.failure ?? "unknown"] = (failures[r.failure ?? "unknown"] ?? 0) + 1
      return {
        key,
        calls: list.length,
        ok,
        successRate: list.length ? ok / list.length : null,
        p50Ms: percentile(latencies, 50),
        p95Ms: percentile(latencies, 95),
        failures,
      }
    })
    .sort((a, b) => b.calls - a.calls)
}

export function summariseAiUsage(rows: AiLogRow[], days = 7, now: Date = new Date()): AiUsageSummary {
  const ok = rows.filter((r) => r.success).length
  const latencies = rows.filter((r) => r.success && typeof r.latency_ms === "number").map((r) => r.latency_ms!).sort((a, b) => a - b)
  const daily = new Map<string, { calls: number; failed: number }>()
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(now.getTime() - i * 86_400_000).toISOString().slice(0, 10)
    daily.set(d, { calls: 0, failed: 0 })
  }
  for (const r of rows) {
    const d = daily.get(r.created_at.slice(0, 10))
    if (!d) continue
    d.calls += 1
    if (!r.success) d.failed += 1
  }
  return {
    calls: rows.length,
    ok,
    successRate: rows.length ? ok / rows.length : null,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    identifiersRemoved: rows.reduce((n, r) => n + (r.identifiers_removed ?? 0), 0),
    switchedOff: rows.filter((r) => r.failure === "disabled").length,
    lastCallAt: rows.reduce<string | null>((latest, r) => (!latest || r.created_at > latest ? r.created_at : latest), null),
    byFeature: group(rows, (r) => r.feature),
    byProvider: group(rows, (r) => r.provider),
    byTenant: group(rows, (r) => r.tenant_id).slice(0, 15),
    daily: [...daily.entries()].map(([day, v]) => ({ day, ...v })),
  }
}
