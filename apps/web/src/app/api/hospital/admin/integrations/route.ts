import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { isContextError, requireHospitalAdminContext, requireHospitalCapability } from '../../../../../lib/hospital-admin'
import { DESCRIPTORS, loadConnections, publicView } from '../../../../../lib/interop/connections'
import { secretsKey } from '../../../../../lib/interop/secrets'
import { tokenSecret } from '../../../../../lib/interop/tokens'

export const dynamic = 'force-dynamic'

/** Integration settings overview for this facility. No secret values, ever. */
export async function GET() {
  const ctx = await requireHospitalAdminContext()
  if (isContextError(ctx)) return ctx
  const cap = await requireHospitalCapability(ctx, 'settings', 'read')
  if (cap) return cap

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const [connections, clients, log, reviews] = await Promise.all([
    loadConnections(db, ctx.tenantId),
    db.from('interop_partner_clients')
      .select('id, name, partner_kind, client_id, secret_hint, scopes, share_national_id, rate_limit_per_minute, is_active, expires_at, last_used_at, created_at, revoked_at')
      .eq('tenant_id', ctx.tenantId)
      .order('created_at', { ascending: false })
      .limit(100),
    db.from('interop_exchange_log')
      .select('id, direction, system, operation, resource_type, record_count, outcome, http_status, error_code, partner_client_id, created_at, duration_ms')
      .eq('tenant_id', ctx.tenantId)
      .order('created_at', { ascending: false })
      .limit(100),
    db.from('interop_import_records')
      .select('id, resource_type, source_system, candidate_ids, reason, created_at')
      .eq('tenant_id', ctx.tenantId)
      .eq('action', 'review')
      .is('resolved_at', null)
      .order('created_at', { ascending: false })
      .limit(100),
  ])

  return NextResponse.json(
    {
      descriptors: DESCRIPTORS,
      connections: connections.map(publicView),
      clients: clients.data ?? [],
      log: log.data ?? [],
      reviews: (reviews.data ?? []).map((r: { candidate_ids?: string[] }) => ({ ...r, candidate_count: r.candidate_ids?.length ?? 0, candidate_ids: undefined })),
      server: { secretsKeyConfigured: !!secretsKey(), tokenSigningConfigured: !!tokenSecret() },
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}
