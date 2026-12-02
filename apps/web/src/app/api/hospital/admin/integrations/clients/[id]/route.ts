import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { isContextError, logHospitalAudit, requireHospitalAdminContext, requireHospitalCapability } from '../../../../../../../lib/hospital-admin'

export const dynamic = 'force-dynamic'

/** Revoke a partner client. Takes effect on the next request, including live tokens. */
export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  const ctx = await requireHospitalAdminContext()
  if (isContextError(ctx)) return ctx
  const cap = await requireHospitalCapability(ctx, 'settings', 'write')
  if (cap) return cap
  const { id } = await context.params
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data, error } = await db
    .from('interop_partner_clients')
    .update({ is_active: false, revoked_at: new Date().toISOString(), revoked_by: ctx.userId })
    .eq('id', id)
    .eq('tenant_id', ctx.tenantId)
    .is('revoked_at', null)
    .select('id, client_id')
    .maybeSingle()
  if (error) return NextResponse.json({ error: 'Could not revoke' }, { status: 500 })
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  await logHospitalAudit({ ctx, action: 'UPDATE', tableName: 'interop_partner_clients', recordId: id, newValue: { revoked: true, client_id: data.client_id } })
  return NextResponse.json({ revoked: true })
}
