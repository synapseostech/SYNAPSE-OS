import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { logHospitalAudit } from '../../../../../lib/hospital-shared'
import { dbError, invalid, isContextError, programmeAccess, readJson } from '../../../../../lib/programmes/access'
import { chwSchema } from '../../../../../lib/programmes/community'

export const dynamic = 'force-dynamic'

/** Register a community health worker. Without a code, the next CHW-nnn is used. */
export async function POST(req: NextRequest) {
  const ctx = await programmeAccess('community_health', { module: 'community', resource: 'chw', action: 'manage' })
  if (isContextError(ctx)) return ctx
  const parsed = chwSchema.safeParse(await readJson(req))
  if (!parsed.success) return invalid(parsed.error)
  const v = parsed.data
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any

  let code = v.chwCode
  if (!code) {
    const { count } = await db.from('community_health_workers').select('id', { count: 'exact', head: true }).eq('hospital_id', ctx.hospitalId)
    code = `CHW-${String((count ?? 0) + 1).padStart(3, '0')}`
  }

  const { data, error } = await db
    .from('community_health_workers')
    .insert({
      hospital_id: ctx.hospitalId,
      tenant_id: ctx.tenantId,
      chw_code: code,
      full_name: v.fullName,
      phone: v.phone,
      coverage_area: v.area ?? null,
      training_level: v.trainingLevel,
      is_active: true,
      languages: [],
      metadata: {},
    })
    .select('id, chw_code')
    .single()
  if (error) return dbError(error, 'That CHW code is already used. Choose another.')

  await logHospitalAudit({ ctx, action: 'CHW_REGISTERED', tableName: 'community_health_workers', recordId: data.id, newValue: { chw_code: data.chw_code } })
  return NextResponse.json({ id: data.id, chwCode: data.chw_code }, { status: 201 })
}
