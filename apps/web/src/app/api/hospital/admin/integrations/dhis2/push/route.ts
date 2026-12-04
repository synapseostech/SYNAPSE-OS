import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { buildHmis105Report } from '@synapse/interop/hmis105'
import { hmis105ToDataValues, type Hmis105Mapping } from '@synapse/interop'
import { isContextError, logHospitalAudit, requireHospitalAdminContext, requireHospitalCapability } from '../../../../../../../lib/hospital-admin'
import { loadFacilityDiagnoses } from '../../../../../../../lib/hospital-reports/load-diagnoses'
import { dhis2AdapterFor, loadConnection, rowState } from '../../../../../../../lib/interop/connections'
import { recordExchange } from '../../../../../../../lib/interop/audit'
import { interopRateLimit } from '../../../../../../../lib/interop/rate-limit'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const UTC_OFFSET_MS = 3 * 3_600_000
const ENCOUNTER_CAP = 20_000

function periodBounds(period: string): { start: string; end: string } | null {
  if (!/^\d{6}$/.test(period)) return null
  const y = Number(period.slice(0, 4))
  const m = Number(period.slice(4, 6)) - 1
  if (m < 0 || m > 11 || y < 2000 || y > 2100) return null
  return { start: new Date(Date.UTC(y, m, 1) - UTC_OFFSET_MS).toISOString(), end: new Date(Date.UTC(y, m + 1, 1) - UTC_OFFSET_MS).toISOString() }
}

/**
 * Send one month's HMIS 105 to DHIS2 (or validate it with dryRun). Aggregate
 * counts only. Sandbox/disabled connections use the simulation adapter, which
 * never leaves Synapse. Unmapped cells are reported, never guessed.
 */
export async function POST(req: NextRequest) {
  const ctx = await requireHospitalAdminContext()
  if (isContextError(ctx)) return ctx
  const cap = await requireHospitalCapability(ctx, 'settings', 'write')
  if (cap) return cap
  const limit = await interopRateLimit(`dhis2-push:${ctx.tenantId}`, 10)
  if (!limit.success) return NextResponse.json({ error: 'Too many pushes; wait a minute' }, { status: 429 })

  const body = (await req.json().catch(() => ({}))) as { period?: string; dryRun?: boolean }
  const period = String(body.period ?? '')
  const bounds = periodBounds(period)
  if (!bounds) return NextResponse.json({ error: 'period must be YYYYMM' }, { status: 400 })
  const dryRun = body.dryRun !== false

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const conn = await loadConnection(db, ctx.tenantId, 'dhis2')
  const state = conn ? rowState(conn) : 'disabled'
  if (conn?.mode === 'live' && state !== 'ready') return NextResponse.json({ error: 'DHIS2 live settings are incomplete' }, { status: 409 })
  const orgUnit = conn?.config?.org_unit
  if (!orgUnit) return NextResponse.json({ error: 'Set the facility org unit uid first' }, { status: 409 })

  const loaded = await loadFacilityDiagnoses(db, ctx, bounds, ENCOUNTER_CAP)
  if ('error' in loaded) return NextResponse.json({ error: loaded.error }, { status: 500 })
  const report = buildHmis105Report(period, loaded.rows)

  const { data: maps } = await db.from('dhis2_hmis_mappings')
    .select('tenant_id, category_key, age_band, sex, data_element, category_option_combo, attribute_option_combo')
    .or(`tenant_id.is.null,tenant_id.eq.${ctx.tenantId}`).eq('form', 'HMIS105')
  // A facility mapping replaces the global default for the same cell.
  const byCell = new Map<string, Hmis105Mapping>()
  for (const m of ((maps ?? []) as Array<Record<string, string | null>>).sort((a, b) => (a.tenant_id ? 1 : 0) - (b.tenant_id ? 1 : 0))) {
    byCell.set(`${m.category_key}|${m.age_band}|${m.sex}`, {
      categoryKey: String(m.category_key), ageBand: m.age_band as Hmis105Mapping['ageBand'], sex: m.sex as Hmis105Mapping['sex'],
      dataElement: String(m.data_element), categoryOptionCombo: m.category_option_combo, attributeOptionCombo: m.attribute_option_combo,
    })
  }
  const built = hmis105ToDataValues(report, orgUnit, [...byCell.values()])
  if (!built.values.length) {
    return NextResponse.json({ error: 'Nothing to send: no mapped cases this month', unmapped: built.unmapped, totals: report.totals }, { status: 422 })
  }

  const startedAt = Date.now()
  const adapter = dhis2AdapterFor(conn)
  const result = await adapter.pushDataValueSet(built.values, period, orgUnit, { dataSet: conn?.config?.data_set ?? null, dryRun })
  const live = adapter.mode === 'live'
  await recordExchange(db, {
    tenantId: ctx.tenantId, connectionId: conn?.id ?? null, actorProfileId: ctx.userId, direction: 'outbound', system: 'dhis2',
    operation: `${dryRun ? 'dry-run' : 'push'} HMIS105 ${period}${live ? '' : ' (simulation)'}`, recordCount: built.values.length,
    outcome: result.ok ? 'ok' : 'error', errorCode: result.ok ? null : result.code, startedAt,
  })
  if (!dryRun) {
    await db.from('dhis2_export_log').insert({
      tenant_id: ctx.tenantId, export_date: new Date().toISOString().slice(0, 10), records_exported: result.ok ? built.values.length : 0,
      status: result.ok ? (live ? 'succeeded' : 'simulated') : 'failed', error_message: result.ok ? null : result.code,
    })
    await logHospitalAudit({ ctx, action: 'INSERT', tableName: 'dhis2_export_log', recordId: ctx.tenantId, newValue: { period, values: built.values.length, ok: result.ok, live } })
  }
  return NextResponse.json({
    ok: result.ok,
    mode: live ? 'live' : 'simulation',
    dryRun,
    period,
    values: built.values.length,
    mappedCases: built.mappedCases,
    unmapped: built.unmapped,
    result: result.ok ? result.data : { code: result.code, message: result.message },
  }, { status: result.ok ? 200 : 502 })
}
