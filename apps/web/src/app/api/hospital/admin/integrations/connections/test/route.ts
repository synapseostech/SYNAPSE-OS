import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { isContextError, requireHospitalAdminContext, requireHospitalCapability } from '../../../../../../../lib/hospital-admin'
import { isIntegrationSystem, loadConnection, publicView, testConnection } from '../../../../../../../lib/interop/connections'
import { recordExchange } from '../../../../../../../lib/interop/audit'
import { interopRateLimit } from '../../../../../../../lib/interop/rate-limit'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const ctx = await requireHospitalAdminContext()
  if (isContextError(ctx)) return ctx
  const cap = await requireHospitalCapability(ctx, 'settings', 'write')
  if (cap) return cap
  const limit = await interopRateLimit(`conn-test:${ctx.tenantId}`, 20)
  if (!limit.success) return NextResponse.json({ error: 'Too many tests; wait a minute' }, { status: 429 })

  const body = (await req.json().catch(() => ({}))) as { system?: string; instanceKey?: string }
  const system = String(body.system ?? '')
  if (!isIntegrationSystem(system)) return NextResponse.json({ error: 'unknown system' }, { status: 400 })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const row = await loadConnection(db, ctx.tenantId, system, String(body.instanceKey ?? 'default'))
  if (!row) return NextResponse.json({ error: 'Save the connection first' }, { status: 404 })

  const startedAt = Date.now()
  const result = await testConnection(row)
  const now = new Date().toISOString()
  await db.from('interop_tenant_connections')
    .update({ last_test_at: now, last_test_status: result.ok ? 'ok' : 'failed', last_test_detail: result.detail.slice(0, 300) })
    .eq('id', row.id)
    .eq('tenant_id', ctx.tenantId)
  await recordExchange(db, {
    tenantId: ctx.tenantId, connectionId: row.id, actorProfileId: ctx.userId, direction: 'outbound', system,
    operation: `test ${row.mode}`, outcome: result.ok ? 'ok' : 'error', errorCode: result.ok ? null : 'TEST_FAILED', startedAt,
  })
  return NextResponse.json({ ok: result.ok, detail: result.detail, connection: publicView({ ...row, last_test_at: now, last_test_status: result.ok ? 'ok' : 'failed', last_test_detail: result.detail }) })
}
