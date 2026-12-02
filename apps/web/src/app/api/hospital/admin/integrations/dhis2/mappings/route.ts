import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { HMIS105_OPD_CATEGORIES } from '@synapse/interop/hmis105'
import { supabaseAdmin } from '@synapse/db/admin'
import { isContextError, logHospitalAudit, requireHospitalAdminContext, requireHospitalCapability } from '../../../../../../../lib/hospital-admin'

export const dynamic = 'force-dynamic'

const COLS = 'id, tenant_id, category_key, age_band, sex, data_element, category_option_combo, attribute_option_combo, updated_at'
const uid = z.string().regex(/^[A-Za-z][A-Za-z0-9]{10}$/, 'must be an 11-character DHIS2 uid')
const keys = new Set(HMIS105_OPD_CATEGORIES.map((c) => c.key))

const schema = z.object({
  mappings: z.array(z.object({
    categoryKey: z.string().refine((k) => keys.has(k), 'unknown HMIS 105 line'),
    ageBand: z.enum(['0_28d', '29d_4y', '5_59y', '60y', '*']),
    sex: z.enum(['M', 'F', '*']),
    dataElement: uid,
    categoryOptionCombo: uid.nullable().optional(),
    attributeOptionCombo: uid.nullable().optional(),
  })).max(2000),
})

/** This facility's HMIS 105 → DHIS2 mappings, plus the global defaults it inherits. */
export async function GET() {
  const ctx = await requireHospitalAdminContext()
  if (isContextError(ctx)) return ctx
  const cap = await requireHospitalCapability(ctx, 'settings', 'read')
  if (cap) return cap
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data, error } = await db.from('dhis2_hmis_mappings').select(COLS).or(`tenant_id.is.null,tenant_id.eq.${ctx.tenantId}`).eq('form', 'HMIS105')
  if (error) return NextResponse.json({ error: 'Could not load mappings' }, { status: 500 })
  return NextResponse.json({
    categories: HMIS105_OPD_CATEGORIES.map(({ key, label, group }) => ({ key, label, group })),
    mappings: data ?? [],
  })
}

/** Replace this facility's mappings (global defaults are untouched). */
export async function PUT(req: NextRequest) {
  const ctx = await requireHospitalAdminContext()
  if (isContextError(ctx)) return ctx
  const cap = await requireHospitalCapability(ctx, 'settings', 'write')
  if (cap) return cap
  const parsed = schema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  const seen = new Set<string>()
  for (const m of parsed.data.mappings) {
    const k = `${m.categoryKey}|${m.ageBand}|${m.sex}`
    if (seen.has(k)) return NextResponse.json({ error: `Duplicate mapping for ${k}` }, { status: 400 })
    seen.add(k)
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { error: delError } = await db.from('dhis2_hmis_mappings').delete().eq('tenant_id', ctx.tenantId).eq('form', 'HMIS105')
  if (delError) return NextResponse.json({ error: 'Could not save mappings' }, { status: 500 })
  if (parsed.data.mappings.length) {
    const { error } = await db.from('dhis2_hmis_mappings').insert(parsed.data.mappings.map((m) => ({
      tenant_id: ctx.tenantId, form: 'HMIS105', category_key: m.categoryKey, age_band: m.ageBand, sex: m.sex,
      data_element: m.dataElement, category_option_combo: m.categoryOptionCombo ?? null, attribute_option_combo: m.attributeOptionCombo ?? null,
      updated_by: ctx.userId,
    })))
    if (error) return NextResponse.json({ error: 'Could not save mappings' }, { status: 500 })
  }
  await logHospitalAudit({ ctx, action: 'UPDATE', tableName: 'dhis2_hmis_mappings', recordId: ctx.tenantId, newValue: { count: parsed.data.mappings.length } })
  return NextResponse.json({ saved: parsed.data.mappings.length })
}
