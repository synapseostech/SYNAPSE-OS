import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { validateR4 } from '@synapse/interop/fhir'
import { memoryDb } from '../../lib/interop/testing/memory-db'
import { sha256Hex } from '../../lib/interop/secrets'
import { resetLocalRateLimits } from '../../lib/interop/rate-limit'

/**
 * FHIR partner API: authentication, SMART scopes, rate limiting, tenant
 * isolation, import with duplicate review, and the audit trail. Two facilities
 * are seeded; every assertion checks facility B's data never reaches A.
 */

const h = vi.hoisted(() => ({ db: null as unknown as { from: (t: string) => unknown }, staff: null as null | { id: string; role?: string; tenantId?: string | null } }))
vi.mock('@synapse/db/admin', () => ({ supabaseAdmin: { from: (t: string) => h.db.from(t) } }))
vi.mock('../../lib/auth/getCurrentUser', () => ({ getCurrentUser: async () => h.staff }))

import { GET as search, POST as create } from './[resource]/route'
import { GET as read } from './[resource]/[id]/route'
import { POST as token } from './auth/token/route'
import { GET as metadata } from './metadata/route'

const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'
const PA = 'a1111111-0000-4000-8000-000000000001'
const PB = 'b1111111-0000-4000-8000-000000000001'
const SECRET_A = 'partner-a-secret-value-0123456789'
const CLIENT_A = 'syn_aaaaaaaaaaaaaaaaaaaaaaaa'

function client(over: Record<string, unknown> = {}) {
  return {
    id: 'c0000000-0000-4000-8000-00000000000a', tenant_id: A, client_id: CLIENT_A, secret_hash: sha256Hex(SECRET_A),
    scopes: ['system/Patient.read', 'system/Patient.write', 'system/Encounter.read', 'system/Encounter.write'],
    share_national_id: false, rate_limit_per_minute: 300, is_active: true, expires_at: null, revoked_at: null, partner_kind: 'ugandaemr', ...over,
  }
}

let mem: ReturnType<typeof memoryDb>
function seed(clientOver: Record<string, unknown> = {}) {
  mem = memoryDb({
    interop_partner_clients: [client(clientOver)],
    patients: [
      { id: PA, tenant_id: A, mrn: 'A-1', full_name: 'Nakato Sarah', dob: '1990-04-02', sex: 'F', nin: 'CF12345678901A', is_deleted: false, updated_at: '2026-12-01T00:00:00Z' },
      { id: PB, tenant_id: B, mrn: 'B-1', full_name: 'Okello John', dob: '1985-01-01', sex: 'M', nin: 'CM12345678901B', is_deleted: false, updated_at: '2026-12-01T00:00:00Z' },
    ],
    encounters: [
      { id: 'e1111111-0000-4000-8000-00000000000a', tenant_id: A, patient_id: PA, status: 'signed', visit_date: '2026-11-30T08:00:00Z', is_deleted: false },
      { id: 'e1111111-0000-4000-8000-00000000000b', tenant_id: B, patient_id: PB, status: 'open', visit_date: '2026-11-30T08:00:00Z', is_deleted: false },
    ],
    lab_results: [
      { id: 'o1111111-0000-4000-8000-00000000000a'.replace('o', 'f'), tenant_id: A, patient_id: PA, loinc_code: '718-7', test_name: 'Hemoglobin', result_value: '11', numeric_value: 11, unit: 'g/dL', status: 'final', verified_at: '2026-11-30T10:00:00Z' },
    ],
    interop_exchange_log: [],
    interop_import_records: [],
  })
  h.db = mem.db as never
}

const basic = (id = CLIENT_A, secret = SECRET_A) => `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`
const get = (path: string, auth?: string) => new NextRequest(`https://synapseos.tech/fhir/${path}`, { headers: auth ? { authorization: auth } : {} })
const params = <T,>(p: T) => ({ params: Promise.resolve(p) })
const lastLog = () => mem.tables.interop_exchange_log!.at(-1)!

beforeEach(() => {
  process.env.INTEROP_TOKEN_SECRET = 'test-token-secret-0123456789-abcdefghij'
  delete process.env.UPSTASH_REDIS_REST_URL
  h.staff = null
  resetLocalRateLimits()
  seed()
})

describe('FHIR authentication', () => {
  it('serves the CapabilityStatement without auth', async () => {
    const res = await metadata(get('metadata'))
    expect(res.status).toBe(200)
    expect((await res.json()).resourceType).toBe('CapabilityStatement')
  })

  it('rejects an anonymous request and audits the denial', async () => {
    const res = await search(get('Patient'), params({ resource: 'Patient' }))
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toContain('Bearer')
    expect(lastLog()).toMatchObject({ outcome: 'denied', error_code: 'LOGIN_REQUIRED', record_ids: [] })
  })

  it('rejects a wrong secret, an unknown scheme and a revoked client', async () => {
    expect((await search(get('Patient', basic(CLIENT_A, 'wrong-secret-0123456789')), params({ resource: 'Patient' }))).status).toBe(401)
    expect((await search(get('Patient', 'Digest abc'), params({ resource: 'Patient' }))).status).toBe(401)
    seed({ revoked_at: '2026-12-01T00:00:00Z', is_active: false })
    expect((await search(get('Patient', basic()), params({ resource: 'Patient' }))).status).toBe(401)
  })

  it('issues a token for client_credentials and accepts it; a tampered token fails', async () => {
    const res = await token(new NextRequest('https://synapseos.tech/fhir/auth/token', {
      method: 'POST', headers: { authorization: basic(), 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials&scope=system/Patient.read%20system/Observation.read',
    }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.scope).toBe('system/Patient.read') // Observation was never granted
    const ok = await search(get('Patient', `Bearer ${body.access_token}`), params({ resource: 'Patient' }))
    expect(ok.status).toBe(200)
    // Change a character well inside the signature: the last base64url character
    // carries padding bits, so editing only the end can leave the signature intact.
    const at = body.access_token.length - 8
    const tampered = body.access_token.slice(0, at) + (body.access_token[at] === 'A' ? 'Q' : 'A') + body.access_token.slice(at + 1)
    expect((await search(get('Patient', `Bearer ${tampered}`), params({ resource: 'Patient' }))).status).toBe(401)
    // Revocation applies to tokens already issued.
    mem.tables.interop_partner_clients![0]!.revoked_at = '2026-12-02T00:00:00Z'
    expect((await search(get('Patient', `Bearer ${body.access_token}`), params({ resource: 'Patient' }))).status).toBe(401)
  })

  it('refuses token requests with a bad client or grant', async () => {
    const bad = await token(new NextRequest('https://synapseos.tech/fhir/auth/token', { method: 'POST', body: `grant_type=client_credentials&client_id=${CLIENT_A}&client_secret=nope-nope-nope-nope` }))
    expect(bad.status).toBe(401)
    expect((await bad.json()).error).toBe('invalid_client')
    const grant = await token(new NextRequest('https://synapseos.tech/fhir/auth/token', { method: 'POST', body: 'grant_type=password' }))
    expect((await grant.json()).error).toBe('unsupported_grant_type')
  })
})

describe('FHIR scopes, rate limit and tenancy', () => {
  it('returns only the caller facility’s patients, as valid R4, and audits record ids', async () => {
    const res = await search(get('Patient', basic()), params({ resource: 'Patient' }))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('application/fhir+json')
    const bundle = await res.json()
    expect(validateR4(bundle)).toEqual([])
    expect(bundle.entry.map((e: { resource: { id: string } }) => e.resource.id)).toEqual([PA])
    expect(JSON.stringify(bundle)).not.toContain('CF12345678901A') // NIN not granted
    expect(lastLog()).toMatchObject({ tenant_id: A, outcome: 'ok', record_ids: [PA], resource_type: 'Patient', direction: 'inbound' })
    expect(JSON.stringify(lastLog())).not.toContain('Nakato')
  })

  it('answers 404 for another facility’s record, exactly as for a missing one', async () => {
    const res = await read(get(`Patient/${PB}`, basic()), params({ resource: 'Patient', id: PB }))
    expect(res.status).toBe(404)
    const enc = await search(get(`Encounter?patient=${PB}`, basic()), params({ resource: 'Encounter' }))
    expect((await enc.json()).entry ?? []).toEqual([])
  })

  it('enforces SMART scopes per resource', async () => {
    const res = await search(get('Observation', basic()), params({ resource: 'Observation' }))
    expect(res.status).toBe(403)
    expect(lastLog()).toMatchObject({ outcome: 'denied', error_code: 'INSUFFICIENT_SCOPE' })
  })

  it('refuses NIN search unless the client was granted it', async () => {
    const q = 'Patient?identifier=https://synapseos.tech/fhir/sid/ug-nin|CF12345678901A'
    expect((await search(get(q, basic()), params({ resource: 'Patient' }))).status).toBe(403)
    seed({ share_national_id: true })
    const res = await search(get(q, basic()), params({ resource: 'Patient' }))
    expect((await res.json()).entry.map((e: { resource: { id: string } }) => e.resource.id)).toEqual([PA])
  })

  it('rejects unsupported search parameters instead of ignoring them', async () => {
    expect((await search(get('Patient?address=Kampala', basic()), params({ resource: 'Patient' }))).status).toBe(400)
  })

  it('rate limits per client with Retry-After', async () => {
    seed({ rate_limit_per_minute: 10 })
    for (let i = 0; i < 10; i++) expect((await search(get('Patient', basic()), params({ resource: 'Patient' }))).status).toBe(200)
    const res = await search(get('Patient', basic()), params({ resource: 'Patient' }))
    expect(res.status).toBe(429)
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(lastLog()).toMatchObject({ outcome: 'rate_limited' })
  })

  it('lets clinical staff read their own facility with a session, but not write or use other roles', async () => {
    h.staff = { id: 'staff-1', role: 'nurse', tenantId: A }
    const ok = await search(get('Observation'), params({ resource: 'Observation' }))
    expect(ok.status).toBe(200)
    expect((await ok.json()).entry).toHaveLength(1)
    h.staff = { id: 'staff-2', role: 'cashier', tenantId: A }
    expect((await search(get('Observation'), params({ resource: 'Observation' }))).status).toBe(403)
    h.staff = { id: 'staff-1', role: 'nurse', tenantId: A }
    const post = await create(new NextRequest('https://synapseos.tech/fhir/Patient', { method: 'POST', headers: { 'content-type': 'application/fhir+json' }, body: '{}' }), params({ resource: 'Patient' }))
    expect(post.status).toBe(403)
  })

  it('501 for mapped-but-unserved resources and 404 for unknown types', async () => {
    expect((await search(get('ServiceRequest', basic()), params({ resource: 'ServiceRequest' }))).status).toBe(501)
    expect((await search(get('Foo', basic()), params({ resource: 'Foo' }))).status).toBe(404)
  })
})

describe('FHIR import (UgandaEMR → Synapse)', () => {
  const patient = (over: Record<string, unknown> = {}) => ({
    resourceType: 'Patient', id: 'emr-1', name: [{ family: 'Auma', given: ['Grace'] }], gender: 'female', birthDate: '2001-05-06', ...over,
  })
  const post = (resource: string, body: unknown) =>
    create(new NextRequest(`https://synapseos.tech/fhir/${resource}`, { method: 'POST', headers: { authorization: basic(), 'content-type': 'application/fhir+json' }, body: JSON.stringify(body) }), params({ resource }))

  it('creates a new patient in the caller facility, idempotently', async () => {
    const res = await post('Patient', patient())
    expect(res.status).toBe(201)
    const created = await res.json()
    expect(res.headers.get('location')).toContain(`/fhir/Patient/${created.id}`)
    expect(mem.tables.patients!.find((p) => p.id === created.id)).toMatchObject({ tenant_id: A, full_name: 'Grace Auma', sex: 'F' })
    const again = await post('Patient', patient())
    expect(again.status).toBe(200)
    expect((await again.json()).id).toBe(created.id)
    expect(mem.tables.patients!.filter((p) => p.full_name === 'Grace Auma')).toHaveLength(1)
  })

  it('queues a possible duplicate for review and writes no patient', async () => {
    const before = mem.tables.patients!.length
    const res = await post('Patient', patient({ id: 'emr-2', name: [{ text: 'Nakato Sarah' }], birthDate: '1990-04-02' }))
    expect(res.status).toBe(202)
    expect(mem.tables.patients!.length).toBe(before)
    expect(mem.tables.interop_import_records!.at(-1)).toMatchObject({ action: 'review', tenant_id: A, candidate_ids: [PA] })
    expect(lastLog()).toMatchObject({ outcome: 'review' })
  })

  it('does not match against another facility’s patients', async () => {
    const res = await post('Patient', patient({ id: 'emr-3', name: [{ text: 'Okello John' }], birthDate: '1985-01-01' }))
    expect(res.status).toBe(201)
  })

  it('rejects invalid R4 with an OperationOutcome', async () => {
    const res = await post('Patient', patient({ gender: 'F' }))
    expect(res.status).toBe(422)
    expect((await res.json()).resourceType).toBe('OperationOutcome')
  })

  it('imports an encounter for a patient imported earlier, and refuses unknown subjects', async () => {
    const p = await (await post('Patient', patient())).json()
    const enc = { resourceType: 'Encounter', id: 'visit-9', status: 'finished', class: { system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: 'AMB' }, subject: { reference: 'Patient/emr-1' }, period: { start: '2026-11-20T09:00:00+03:00' } }
    const res = await post('Encounter', enc)
    expect(res.status).toBe(201)
    expect(mem.tables.encounters!.at(-1)).toMatchObject({ tenant_id: A, patient_id: p.id, status: 'completed' })
    expect((await post('Encounter', { ...enc, id: 'visit-10', subject: { reference: 'Patient/unknown-x' } })).status).toBe(422)
    expect((await post('Encounter', { ...enc, id: 'visit-11', subject: { reference: `Patient/${PB}` } })).status).toBe(422)
  })
})
