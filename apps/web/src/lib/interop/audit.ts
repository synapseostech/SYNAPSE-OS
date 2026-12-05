import { ipHash } from './secrets'

/**
 * interop_exchange_log writer. The row says who (partner client or staff
 * member), what (system, operation, resource type, Synapse record ids, count),
 * when and the outcome. It never carries names, identifiers, result values or
 * query strings, and the console only ever gets the error code.
 */

export type ExchangeEntry = {
  tenantId: string | null
  partnerClientId?: string | null
  connectionId?: string | null
  actorProfileId?: string | null
  direction: 'inbound' | 'outbound'
  system: string
  operation: string
  resourceType?: string | null
  recordIds?: string[]
  recordCount?: number
  outcome: 'ok' | 'denied' | 'invalid' | 'rate_limited' | 'error' | 'review'
  httpStatus?: number
  errorCode?: string | null
  requestId?: string | null
  ip?: string | null
  startedAt?: number
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function exchangeRow(e: ExchangeEntry) {
  const ids = (e.recordIds ?? []).filter((id) => UUID_RE.test(id))
  return {
    tenant_id: e.tenantId,
    partner_client_id: e.partnerClientId ?? null,
    connection_id: e.connectionId ?? null,
    actor_profile_id: e.actorProfileId ?? null,
    direction: e.direction,
    system: e.system.slice(0, 40),
    operation: e.operation.slice(0, 80),
    resource_type: e.resourceType ?? null,
    record_ids: ids.slice(0, 100),
    record_count: e.recordCount ?? ids.length,
    outcome: e.outcome,
    http_status: e.httpStatus ?? null,
    error_code: e.errorCode ? e.errorCode.slice(0, 60) : null,
    request_id: e.requestId ? e.requestId.slice(0, 80) : null,
    ip_hash: ipHash(e.ip),
    duration_ms: e.startedAt ? Math.max(0, Date.now() - e.startedAt) : null,
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function recordExchange(db: any, e: ExchangeEntry): Promise<boolean> {
  try {
    const { error } = await db.from('interop_exchange_log').insert(exchangeRow(e))
    if (error) {
      console.error('[interop] exchange log write failed', error.code ?? 'unknown')
      return false
    }
    return true
  } catch {
    console.error('[interop] exchange log write threw')
    return false
  }
}

export function clientIp(req: { headers: Headers }): string | null {
  return req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null
}
