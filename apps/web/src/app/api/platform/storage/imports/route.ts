import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requirePlatformAdminApi } from '../../../../../lib/platform/auth'
import { loadImportStorage, purgeImportFiles } from '../../../../../lib/platform/import-storage.server'
import { logPlatformEvent } from '../../../../platform/_lib/platform-data'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const purgeSchema = z.object({ tenantId: z.string().uuid(), sessionId: z.string().uuid() }).strict()

/**
 * Removes every working file of one Tally import (uploaded export and plan).
 * The data the import applied stays; the import can no longer be rolled back
 * or replayed from its plan.
 */
export async function POST(request: Request) {
  const auth = await requirePlatformAdminApi('tenant.manage')
  if (!auth.ok) return auth.response
  const parsed = purgeSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'tenantId and sessionId are required' }, { status: 400 })
  const { tenantId, sessionId } = parsed.data

  const rows = await loadImportStorage()
  if (!rows) return NextResponse.json({ error: 'Apply migration 20261210100000 first.' }, { status: 503 })
  const row = rows.find((r) => r.tenantId === tenantId && r.sessionId === sessionId)
  if (!row) return NextResponse.json({ error: 'No files found for that import.' }, { status: 404 })

  const result = await purgeImportFiles(tenantId, sessionId)
  await logPlatformEvent({
    actorId: auth.profile.id,
    action: 'IMPORT_FILES_PURGED',
    entityType: 'pharmacy_import_session',
    entityId: sessionId,
    tenantId,
    metadata: { files: result.removed, bytes: row.bytes, status: row.status, failed: result.failed },
  })
  if (result.failed) return NextResponse.json({ error: `Removed ${result.removed} of ${row.files} files; try again.` }, { status: 502 })
  return NextResponse.json({ ok: true, removed: result.removed, bytes: row.bytes })
}
