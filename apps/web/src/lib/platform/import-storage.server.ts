import 'server-only'

import { supabaseAdmin } from '@synapse/db/admin'
import { importObjectStoreFromEnv } from '@synapse/db/object-store'
import type { StoredObject } from '@synapse/db/object-store'
import { groupImportObjects, retentionAction, type ImportStorageRow, type RetentionAction } from './import-retention'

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

/** Adds the imports kept in Oracle Object Storage to the Supabase rows. */
async function withOracleRows(rows: ImportStorageRow[]): Promise<ImportStorageRow[]> {
  const store = importObjectStoreFromEnv()
  if (!store) return rows
  let objects: StoredObject[]
  try {
    objects = await store.list('tenants/')
  } catch {
    return rows
  }
  const groups = groupImportObjects(objects)
  if (groups.size === 0) return rows
  const byKey = new Map(rows.map((r) => [`${r.tenantId}/${r.sessionId}`, r]))
  const missing = [...groups.values()].filter((g) => !byKey.has(`${g.tenantId}/${g.sessionId}`))
  const sessions = new Map<string, { status: string | null; created_at: string | null; completed_at: string | null; files_purged_at: string | null; tenant_id: string }>()
  const names = new Map<string, string | null>()
  if (missing.length > 0) {
    const { data } = await db()
      .from('pharmacy_import_sessions')
      .select('id, tenant_id, status, created_at, completed_at, files_purged_at')
      .in('id', missing.map((g) => g.sessionId))
    for (const s of (data ?? []) as Array<{ id: string; tenant_id: string; status: string | null; created_at: string | null; completed_at: string | null; files_purged_at: string | null }>) sessions.set(s.id, s)
    const { data: tenants } = await db().from('tenants').select('id, name').in('id', [...new Set(missing.map((g) => g.tenantId))])
    for (const t of (tenants ?? []) as Array<{ id: string; name: string | null }>) names.set(t.id, t.name)
  }
  for (const g of groups.values()) {
    const existing = byKey.get(`${g.tenantId}/${g.sessionId}`)
    if (existing) {
      existing.files += g.files
      existing.bytes += g.bytes
      existing.sourceFiles += g.sourceFiles
      existing.sourceBytes += g.sourceBytes
      if (g.firstFileAt && g.firstFileAt < existing.firstFileAt) existing.firstFileAt = g.firstFileAt
      continue
    }
    const s = sessions.get(g.sessionId)
    const owned = s && s.tenant_id === g.tenantId ? s : null
    rows.push({
      tenantId: g.tenantId,
      sessionId: g.sessionId,
      tenantName: names.get(g.tenantId) ?? null,
      status: owned?.status ?? null,
      createdAt: owned?.created_at ?? null,
      completedAt: owned?.completed_at ?? null,
      filesPurgedAt: owned?.files_purged_at ?? null,
      firstFileAt: g.firstFileAt,
      files: g.files,
      bytes: g.bytes,
      sourceFiles: g.sourceFiles,
      sourceBytes: g.sourceBytes,
    })
  }
  return rows.sort((a, b) => b.bytes - a.bytes)
}

/** Import files per session (Supabase and Oracle), largest first. Null when the migration is not applied. */
export async function loadImportStorage(): Promise<ImportStorageRow[] | null> {
  const { data, error } = await db().rpc('platform_import_storage')
  if (error) return null
  return withOracleRows(((data ?? []) as RpcRow[]).map((r) => ({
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
  })))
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
  const store = importObjectStoreFromEnv()
  if (store) {
    try {
      const objects = await store.list(`tenants/${tenantId}/imports/${sessionId}/`)
      const keys = objects.map((o) => o.key).filter((k) => !sourcesOnly || !k.endsWith('.json'))
      const failed = await store.remove(keys)
      removed += keys.length - failed
      if (failed) return { removed, failed: true }
    } catch {
      return { removed, failed: true }
    }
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
