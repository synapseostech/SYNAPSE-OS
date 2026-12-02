import { beforeEach, describe, expect, it, vi } from 'vitest'
import { randomBytes } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { memoryDb } from '../../../../../lib/interop/testing/memory-db'
import { sha256Hex } from '../../../../../lib/interop/secrets'
import { resetLocalRateLimits } from '../../../../../lib/interop/rate-limit'

const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'

const h = vi.hoisted(() => ({
  db: null as unknown as { from: (t: string) => unknown },
  ctx: null as unknown,
  cap: null as Response | null,
  audits: [] as unknown[],
}))
vi.mock('@synapse/db/admin', () => ({ supabaseAdmin: { from: (t: string) => h.db.from(t) } }))
vi.mock('../../../../../lib/hospital-admin', () => ({
  isContextError: (v: unknown) => v instanceof NextResponse,
  requireHospitalAdminContext: async () => h.ctx,
  requireHospitalCapability: async () => h.cap,
  logHospitalAudit: async (a: unknown) => { h.audits.push(a) },
}))

import { GET as overview } from './route'
import { PUT as saveConn } from './connections/route'
import { POST as testConn } from './connections/test/route'
import { POST as createClient } from './clients/route'
import { DELETE as revokeClient } from './clients/[id]/route'
import { PUT as saveMappings } from './dhis2/mappings/route'
import { POST as pushHmis } from './dhis2/push/route'

let mem: ReturnType<typeof memoryDb>
const json = (url: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })

beforeEach(() => {
  process.env.INTEROP_SECRETS_KEY = randomBytes(32).toString('hex')
  h.ctx = { userId: 'admin-a', tenantId: A, hospitalId: A, role: 'hospital_admin', email: '', facilityType: 'hospital', fullName: null }
  h.cap = null
  h.audits = []
  resetLocalRateLimits()
  mem = memoryDb({
    interop_partner_clients: [{ id: 'cb000000-0000-4000-8000-00000000000b', tenant_id: B, client_id: 'syn_bbbbbbbbbbbbbbbbbbbbbbbb', secret_hash: 'b'.repeat(64), secret_hint: 'bbbb', scopes: [], revoked_at: null, is_active: true, created_at: '2026-12-01' }],
    interop_tenant_connections: [{ id: 'kb000000-0000-4000-8000-00000000000b'.replace('k', 'd'), tenant_id: B, system: 'nira', instance_key: 'default', display_name: 'NIRA', mode: 'live', config: {}, secret_ciphertext: 'v1:a:b:c', secret_fields: ['client_secret'] }],
    interop_exchange_log: [{ id: 'l1', tenant_id: B, operation: 'search Patient', created_at: '2026-12-01' }],
    interop_import_records: [],
    dhis2_hmis_mappings: [],
  })
  h.db = mem.db as never
})

describe('integration admin routes', () => {
  it('pass through the admin context and capability refusals', async () => {
    h.ctx = NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    expect((await overview()).status).toBe(403)
    expect((await createClient(json('/x', 'POST', {}))).status).toBe(403)
    h.ctx = { userId: 'admin-a', tenantId: A }
    h.cap = NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    expect((await saveConn(json('/x', 'PUT', {}))).status).toBe(403)
  })

  it('overview shows only this facility and never secret material', async () => {
    const body = await (await overview()).json()
    expect(body.clients).toEqual([])
    expect(body.connections).toEqual([])
    expect(body.log).toEqual([])
    expect(JSON.stringify(body)).not.toMatch(/secret_ciphertext|secret_hash|v1:a:b:c/)
  })

  it('issues credentials once: the response has the secret, the database only its hash', async () => {
    const res = await createClient(json('/x', 'POST', { name: 'UgandaEMR', partnerKind: 'ugandaemr', scopes: ['system/Patient.read', 'system/Patient.write'] }))
    expect(res.status).toBe(201)
    const { client, clientSecret } = await res.json()
    const row = mem.tables.interop_partner_clients!.find((r) => r.client_id === client.client_id)!
    expect(row).toMatchObject({ tenant_id: A, secret_hash: sha256Hex(clientSecret), created_by: 'admin-a' })
    expect(JSON.stringify(row)).not.toContain(clientSecret)
    expect(JSON.stringify(h.audits)).not.toContain(clientSecret)
  })

  it('refuses scopes Synapse does not grant', async () => {
    const res = await createClient(json('/x', 'POST', { name: 'X', partnerKind: 'other', scopes: ['system/Observation.write'] }))
    expect(res.status).toBe(400)
  })

  it('cannot revoke another facility’s client', async () => {
    const res = await revokeClient(new Request('http://x'), { params: Promise.resolve({ id: 'cb000000-0000-4000-8000-00000000000b' }) })
    expect(res.status).toBe(404)
    expect(mem.tables.interop_partner_clients![0]!.revoked_at).toBeNull()
  })

  it('encrypts secrets, keeps them on blank re-save, and never audits values', async () => {
    const put = (secrets: Record<string, string | null>, mode = 'sandbox') =>
      saveConn(json('/x', 'PUT', { system: 'insurer', instanceKey: 'jubilee', mode, config: { insurer_code: 'JUB', endpoint_url: 'https://payer.example/fhir', provider_id: 'P1' }, secrets }))
    const res = await put({ api_token: 'super-secret-token' })
    expect(res.status).toBe(200)
    const view = (await res.json()).connection
    expect(view).toMatchObject({ system: 'insurer', instanceKey: 'jubilee', secretFieldsSet: ['api_token'], state: 'sandbox' })
    const row = mem.tables.interop_tenant_connections!.find((r) => r.tenant_id === A)!
    expect(String(row.secret_ciphertext)).toMatch(/^v1:/)
    expect(JSON.stringify(row)).not.toContain('super-secret-token')
    expect(JSON.stringify(h.audits)).not.toContain('super-secret-token')
    const cipher = row.secret_ciphertext
    await put({ api_token: '' }, 'live')
    expect(mem.tables.interop_tenant_connections!.find((r) => r.tenant_id === A)!.secret_ciphertext).toBe(cipher)
  })

  it('refuses to store secrets without the server key, and unknown settings', async () => {
    delete process.env.INTEROP_SECRETS_KEY
    const res = await saveConn(json('/x', 'PUT', { system: 'nira', mode: 'live', config: {}, secrets: { client_secret: 's' } }))
    expect(res.status).toBe(503)
    const bad = await saveConn(json('/x', 'PUT', { system: 'nira', mode: 'sandbox', config: { evil: 'x' }, secrets: {} }))
    expect(bad.status).toBe(400)
  })

  it('tests a sandbox connection without network and records the result', async () => {
    await saveConn(json('/x', 'PUT', { system: 'efris', mode: 'sandbox', config: {}, secrets: {} }))
    const res = await testConn(json('/x', 'POST', { system: 'efris' }))
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.detail).toMatch(/sandbox FDN/)
    expect(mem.tables.interop_exchange_log!.at(-1)).toMatchObject({ tenant_id: A, system: 'efris', direction: 'outbound', outcome: 'ok' })
  })

  it('a live NIRA connection reports that it waits for the authority spec', async () => {
    await saveConn(json('/x', 'PUT', { system: 'nira', mode: 'live', config: { endpoint_url: 'https://nira.example', institution_code: 'I1' }, secrets: { client_id: 'a', client_secret: 'b' } }))
    const body = await (await testConn(json('/x', 'POST', { system: 'nira' }))).json()
    expect(body.ok).toBe(false)
    expect(body.connection.state).toBe('live_spec_pending')
  })

  it('validates and replaces HMIS 105 mappings for this facility only', async () => {
    const bad = await saveMappings(json('/x', 'PUT', { mappings: [{ categoryKey: 'nope', ageBand: '*', sex: '*', dataElement: 'AbCdEfGhIjK' }] }))
    expect(bad.status).toBe(400)
    const ok = await saveMappings(json('/x', 'PUT', { mappings: [{ categoryKey: 'malaria_confirmed', ageBand: '5_59y', sex: 'M', dataElement: 'AbCdEfGhIjK', categoryOptionCombo: 'LmNoPqRsTuV' }] }))
    expect(ok.status).toBe(200)
    expect(mem.tables.dhis2_hmis_mappings).toEqual([expect.objectContaining({ tenant_id: A, data_element: 'AbCdEfGhIjK' })])
  })

  it('pushes HMIS 105 through the simulation adapter with this facility’s mappings only', async () => {
    expect((await pushHmis(json('/x', 'POST', { period: '202611' }))).status).toBe(409) // no org unit yet
    await saveConn(json('/x', 'PUT', { system: 'dhis2', mode: 'sandbox', config: { org_unit: 'OrgUnitA001' }, secrets: {} }))
    mem.tables.encounters = [
      { id: 'e-a', tenant_id: A, hospital_id: A, is_deleted: false, visit_date: '2026-11-10T08:00:00Z', patients: { dob: '1990-01-01', sex: 'M' } },
      { id: 'e-b', tenant_id: B, hospital_id: B, is_deleted: false, visit_date: '2026-11-10T08:00:00Z', patients: { dob: '1990-01-01', sex: 'M' } },
    ]
    mem.tables.encounter_diagnoses = [
      { encounter_id: 'e-a', tenant_id: A, is_deleted: false, stem_code: '1F40.Z', certainty: 'confirmed' },
      { encounter_id: 'e-b', tenant_id: B, is_deleted: false, stem_code: '1F40.Z', certainty: 'confirmed' },
    ]
    mem.tables.dhis2_hmis_mappings = [
      { tenant_id: B, form: 'HMIS105', category_key: 'malaria_confirmed', age_band: '*', sex: '*', data_element: 'OtherTenant' },
      { tenant_id: A, form: 'HMIS105', category_key: 'malaria_confirmed', age_band: '5_59y', sex: 'M', data_element: 'AbCdEfGhIjK', category_option_combo: 'LmNoPqRsTuV' },
    ]
    const res = await pushHmis(json('/x', 'POST', { period: '202611', dryRun: false }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toMatchObject({ ok: true, mode: 'simulation', values: 1, mappedCases: 1, unmapped: [] })
    expect(mem.tables.interop_exchange_log!.at(-1)).toMatchObject({ tenant_id: A, system: 'dhis2', record_count: 1, outcome: 'ok' })
    expect(mem.tables.dhis2_export_log!.at(-1)).toMatchObject({ tenant_id: A, status: 'simulated', records_exported: 1 })
  })
})
