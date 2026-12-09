/**
 * Retention for Tally import working files (bucket `pharmacy-imports`).
 *
 * - The uploaded export (XML / Excel / CSV / zip) is only read while the plan
 *   is built, so once an import is complete it goes at the next sweep.
 * - The plan (JSON) backs rollback, playback and the replay timeline, so a
 *   completed import keeps it for COMPLETE_KEEP_DAYS.
 * - An import that never completed (pending, failed, abandoned) keeps its
 *   files for UNFINISHED_KEEP_DAYS, then everything goes.
 * - Files whose session row no longer exists go after ORPHAN_KEEP_DAYS.
 *
 * The data an import applied lives in the database and is never touched.
 */

export const COMPLETE_KEEP_DAYS = 30
export const UNFINISHED_KEEP_DAYS = 14
export const ORPHAN_KEEP_DAYS = 2

export type ImportStorageRow = {
  tenantId: string
  sessionId: string
  tenantName: string | null
  status: string | null
  createdAt: string | null
  completedAt: string | null
  filesPurgedAt: string | null
  firstFileAt: string
  files: number
  bytes: number
  sourceFiles: number
  sourceBytes: number
}

export type RetentionAction = 'purge_all' | 'purge_sources' | 'keep'

const DAY = 24 * 60 * 60 * 1000

function ageDays(iso: string | null, now: Date): number {
  if (!iso) return 0
  return (now.getTime() - new Date(iso).getTime()) / DAY
}

export function retentionAction(row: ImportStorageRow, now: Date): RetentionAction {
  if (row.files === 0) return 'keep'
  // Purged before but files reappeared (a retry wrote again): clear them again.
  if (row.filesPurgedAt) return 'purge_all'
  if (row.status === null) return ageDays(row.firstFileAt, now) >= ORPHAN_KEEP_DAYS ? 'purge_all' : 'keep'
  if (row.status === 'complete') {
    if (ageDays(row.completedAt ?? row.createdAt, now) >= COMPLETE_KEEP_DAYS) return 'purge_all'
    return row.sourceFiles > 0 ? 'purge_sources' : 'keep'
  }
  return ageDays(row.createdAt ?? row.firstFileAt, now) >= UNFINISHED_KEEP_DAYS ? 'purge_all' : 'keep'
}

export function describeRetention(row: ImportStorageRow, now: Date): string {
  if (row.filesPurgedAt) return 'Files removed'
  if (row.status === null) return `No import record; removed after ${ORPHAN_KEEP_DAYS} days`
  if (row.status === 'complete') {
    const left = Math.max(0, Math.ceil(COMPLETE_KEEP_DAYS - ageDays(row.completedAt ?? row.createdAt, now)))
    return `Complete; plan kept ${left} more day${left === 1 ? '' : 's'} for rollback`
  }
  const left = Math.max(0, Math.ceil(UNFINISHED_KEEP_DAYS - ageDays(row.createdAt ?? row.firstFileAt, now)))
  return `Not finished; removed in ${left} day${left === 1 ? '' : 's'}`
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Groups Oracle objects (tenants/<t>/imports/<s>/...) per import. Pure, so it is tested without Storage. */
export function groupImportObjects(objects: Array<{ key: string; size: number; lastModified: string }>): Map<string, { tenantId: string; sessionId: string; firstFileAt: string; files: number; bytes: number; sourceFiles: number; sourceBytes: number }> {
  const groups = new Map<string, { tenantId: string; sessionId: string; firstFileAt: string; files: number; bytes: number; sourceFiles: number; sourceBytes: number }>()
  for (const o of objects) {
    const parts = o.key.split('/')
    if (parts[0] !== 'tenants' || parts[2] !== 'imports' || parts.length < 5) continue
    const tenantId = parts[1] ?? ''
    const sessionId = parts[3] ?? ''
    if (!UUID.test(tenantId) || !UUID.test(sessionId)) continue
    const key = `${tenantId}/${sessionId}`
    const g = groups.get(key) ?? { tenantId, sessionId, firstFileAt: o.lastModified, files: 0, bytes: 0, sourceFiles: 0, sourceBytes: 0 }
    g.files += 1
    g.bytes += o.size
    if (!o.key.endsWith('.json')) {
      g.sourceFiles += 1
      g.sourceBytes += o.size
    }
    if (o.lastModified && (!g.firstFileAt || o.lastModified < g.firstFileAt)) g.firstFileAt = o.lastModified
    groups.set(key, g)
  }
  return groups
}
