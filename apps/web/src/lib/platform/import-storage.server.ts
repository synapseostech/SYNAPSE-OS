import 'server-only'

import { supabaseAdmin } from '@synapse/db/admin'
import { retentionAction, type ImportStorageRow, type RetentionAction } from './import-retention'

export const IMPORT_BUCKET = 'pharmacy-imports'
const REMOVE_BATCH = 100

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => supabaseAdmin as any

type RpcRow = {
  tenant_id: string
  session_id: string
  tenant_name: string | null
  status: string | null
  created_at: string | null
  completed_at: string | null
  files_purged_at: string | null
  first_file_at: string
  files: number | string
  bytes: number | string
  source_files: number | string
  source_bytes: number | string
}

/** Import files per session, largest first. Null when the migration is not applied. */
export async function loadImportStorage(): Promise<ImportStorageRow[] | null> {
  const { data, error } = await db().rpc('platform_import_storage')
  if (error) return null
  return ((data ?? []) as RpcRow[]).map((r) => ({
    tenantId: r.tenant_id,
    sessionId: r.session_id,
    tenantName: r.tenant_name,
    status: r.status,
    createdAt: r.created_at,
    completedAt: r.completed_at,
    filesPurgedAt: r.files_purged_at,
    firstFileAt: r.first_file_at,
    files: Number(r.files),
    bytes: Number(r.bytes),
    sourceFiles: Number(r.source_files),
    sourceBytes: Number(r.source_bytes),
  }))
}

export type PurgeResult = { removed: number; failed: boolean }

/**
 * Removes one import's files through the Storage API. With `sourcesOnly` the
 * plan JSON stays (rollback and replay still work); otherwise everything goes
 * and the session is marked so its screens can say why the plan is missing.
 */
export async function purgeImportFiles(tenantId: string, sessionId: string, sourcesOnly = false): Promise<PurgeResult> {
  const { data, error } = await db().rpc('platform_import_objects', {
    p_tenant_id: tenantId,
    p_session_id: sessionId,
    p_sources_only: sourcesOnly,
  })
  if (error) return { removed: 0, failed: true }
  const paths = (data ?? []) as string[]
  const bucket = db().storage.from(IMPORT_BUCKET)
  let removed = 0
  for (let i = 0; i < paths.length; i += REMOVE_BATCH) {
    const batch = paths.slice(i, i + REMOVE_BATCH)
    const { error: removeError } = await bucket.remove(batch)
    if (removeError) return { removed, failed: true }
    removed += batch.length
  }
  if (!sourcesOnly) {
    await db()
      .from('pharmacy_import_sessions')
      .update({ files_purged_at: new Date().toISOString() })
      .eq('id', sessionId)
      .eq('tenant_id', tenantId)
  }
  return { removed, failed: false }
}

export type SweepEntry = { tenantId: string; sessionId: string; action: Exclude<RetentionAction, 'keep'>; removed: number; failed: boolean }

/** Applies the retention policy to every import, up to `maxSessions` per run. */
export async function sweepImportStorage(now = new Date(), maxSessions = 25): Promise<{ ok: boolean; entries: SweepEntry[]; freedBytes: number }> {
  const rows = await loadImportStorage()
  if (!rows) return { ok: false, entries: [], freedBytes: 0 }
  const entries: SweepEntry[] = []
  let freedBytes = 0
  for (const row of rows) {
    if (entries.length >= maxSessions) break
    const action = retentionAction(row, now)
    if (action === 'keep') continue
    const result = await purgeImportFiles(row.tenantId, row.sessionId, action === 'purge_sources')
    if (!result.failed) freedBytes += action === 'purge_sources' ? row.sourceBytes : row.bytes
    entries.push({ tenantId: row.tenantId, sessionId: row.sessionId, action, ...result })
  }
  return { ok: entries.every((e) => !e.failed), entries, freedBytes }
}
