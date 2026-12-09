import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { createDbMock, staff, TENANT_A } from '../../../../test-utils/hospital-route-mocks'

vi.mock('server-only', () => ({}))

const h = vi.hoisted(() => ({
  db: null as never as ReturnType<typeof import('../../../../test-utils/hospital-route-mocks').createDbMock>,
  ctx: null as unknown,
  cap: vi.fn(),
  mod: vi.fn(),
  audit: vi.fn(),
  patient: vi.fn(),
  active: vi.fn(),
}))

vi.mock('@synapse/db/admin', () => ({
  supabaseAdmin: new Proxy({}, { get: (_t, key) => (h.db as unknown as Record<string, unknown>)[key as string] }),
}))
vi.mock('../../../../lib/hospital-shared', () => ({
  isContextError: (v: unknown) => v instanceof NextResponse,
  requireHospitalCapability: (...a: unknown[]) => h.cap(...a),
  gateHospitalModule: (...a: unknown[]) => h.mod(...a),
  logHospitalAudit: (...a: unknown[]) => h.audit(...a),
  isHospitalModuleActive: (...a: unknown[]) => h.active(...a),
}))
vi.mock('../../../../lib/hospital-dept', () => ({
  requireHospitalStaffContext: async () => h.ctx,
  requireTenantPatient: (...a: unknown[]) => h.patient(...a),
}))

const PATIENT = '11111111-1111-4111-8111-111111111111'
const ENROL = '22222222-2222-4222-8222-222222222222'
const ALERT = '33333333-3333-4333-8333-333333333333'
const TASK = '44444444-4444-4444-8444-444444444444'
const CHW = '55555555-5555-4555-8555-555555555555'

const req = (url: string, method = 'GET', body?: unknown) =>
  new NextRequest(`https://x.test${url}`, { method, body: body === undefined ? undefined : JSON.stringify(body) })
const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) })

function allow(role = 'art_clinician') {
  h.ctx = staff(role)
  h.cap.mockResolvedValue(null)
  h.mod.mockResolvedValue(null)
  h.patient.mockResolvedValue(null)
  h.active.mockResolvedValue(true)
}

afterEach(() => vi.clearAllMocks())

describe('programme access', () => {
  it('HIV routes need hiv.care and the hiv_art module', async () => {
    allow()
    h.db = createDbMock({})
    h.mod.mockResolvedValue(NextResponse.json({ error: 'module_disabled' }, { status: 403 }))
    const { GET } = await import('../hiv/route')
    expect((await GET()).status).toBe(403)
    expect(h.cap).toHaveBeenCalledWith(expect.anything(), 'care', 'read', 'hiv')
    expect(h.mod).toHaveBeenCalledWith(TENANT_A, expect.any(String), 'hiv_art')
    expect(h.db.calls).toHaveLength(0)
  })

  it('a role without the capability is refused before any query', async () => {
    allow('receptionist')
    h.cap.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    h.db = createDbMock({})
    const { POST } = await import('../mental-health/route')
    const res = await POST(req('/api/programmes/mental-health', 'POST', { patientId: PATIENT, instrument: 'gad7', answers: [0, 0, 0, 0, 0, 0, 0], assessedOn: '2026-12-01' }))
    expect(res.status).toBe(403)
    expect(h.cap).toHaveBeenCalledWith(expect.anything(), 'assessment', 'write', 'mental_health')
    expect(h.db.calls).toHaveLength(0)
  })
})

describe('HIV', () => {
  it('enrols with the tenant from the session, not the body', async () => {
    allow()
    h.db = createDbMock({ hiv_enrolments: { data: { id: ENROL }, error: null } })
    const { POST } = await import('../hiv/route')
    const res = await POST(req('/api/programmes/hiv', 'POST', { patientId: PATIENT, enrolledOn: '2026-12-01', entryPoint: 'hiv_testing' }))
    expect(res.status).toBe(201)
    const insert = h.db.calls[0]!.ops.find(([op]) => op === 'insert')![1][0] as Record<string, unknown>
    expect(insert).toMatchObject({ tenant_id: TENANT_A, patient_id: PATIENT, status: 'pre_art' })
    expect(h.patient).toHaveBeenCalledWith(expect.anything(), TENANT_A, PATIENT)
  })

  it('maps a duplicate enrolment to 409', async () => {
    allow()
    h.db = createDbMock({ hiv_enrolments: { data: null, error: { code: '23505', message: 'dup' } } })
    const { POST } = await import('../hiv/route')
    const res = await POST(req('/api/programmes/hiv', 'POST', { patientId: PATIENT, enrolledOn: '2026-12-01', entryPoint: 'hiv_testing' }))
    expect(res.status).toBe(409)
  })

  it('a regimen change needs a reason', async () => {
    allow()
    h.db = createDbMock({ hiv_enrolments: { data: { id: ENROL, patient_id: PATIENT, status: 'on_art', regimen: 'TDF/3TC/DTG' }, error: null } })
    const { POST } = await import('../hiv/[id]/visits/route')
    const res = await POST(
      req(`/api/programmes/hiv/${ENROL}/visits`, 'POST', { visitDate: '2026-12-01', tbScreen: 'no_symptoms', regimen: 'ABC/3TC/DTG', daysDispensed: 30, nextAppointment: '2026-12-31' }),
      params({ id: ENROL }),
    )
    expect(res.status).toBe(400)
    expect(h.db.calls.some((c) => c.table === 'hiv_art_visits')).toBe(false)
  })

  it('no ART visit for a client recorded as died', async () => {
    allow()
    h.db = createDbMock({ hiv_enrolments: { data: { id: ENROL, patient_id: PATIENT, status: 'died', regimen: 'TDF/3TC/DTG' }, error: null } })
    const { POST } = await import('../hiv/[id]/visits/route')
    const res = await POST(
      req(`/api/programmes/hiv/${ENROL}/visits`, 'POST', { visitDate: '2026-12-01', tbScreen: 'no_symptoms', regimen: 'TDF/3TC/DTG', daysDispensed: 30, nextAppointment: '2026-12-31' }),
      params({ id: ENROL }),
    )
    expect(res.status).toBe(409)
  })

  it('an unsuppressed viral load opens a tracing task', async () => {
    allow()
    h.db = createDbMock({
      hiv_enrolments: { data: { id: ENROL, patient_id: PATIENT }, error: null },
      hiv_viral_loads: { data: { id: 'vl1', band: 'unsuppressed' }, error: null },
      programme_tracing_tasks: { data: null, error: null },
    })
    const { POST } = await import('../hiv/[id]/viral-loads/route')
    const res = await POST(req(`/api/programmes/hiv/${ENROL}/viral-loads`, 'POST', { sampleDate: '2026-11-20', resultDate: '2026-12-01', copies: 5400 }), params({ id: ENROL }))
    expect(res.status).toBe(201)
    const task = h.db.calls.find((c) => c.table === 'programme_tracing_tasks')!
    expect(task.ops.find(([op]) => op === 'insert')![1][0]).toMatchObject({ tenant_id: TENANT_A, patient_id: PATIENT, reason: 'unsuppressed_vl' })
  })

  it('a result already entered is not overwritten', async () => {
    allow()
    h.db = createDbMock({ hiv_viral_loads: { data: { id: 'vl1', patient_id: PATIENT, sample_date: '2026-11-01', copies: 40, below_detection: false }, error: null } })
    const { PATCH } = await import('../hiv/[id]/viral-loads/[vlId]/route')
    const res = await PATCH(
      req(`/api/programmes/hiv/${ENROL}/viral-loads/vl1`, 'PATCH', { resultDate: '2026-12-01', copies: 20 }),
      params({ id: ENROL, vlId: '66666666-6666-4666-8666-666666666666' }),
    )
    expect(res.status).toBe(409)
  })
})

describe('mental health', () => {
  it('community follow-up on a risk review opens a tracing task', async () => {
    allow('psychiatrist')
    h.db = createDbMock({
      mental_health_risk_alerts: { data: { id: ALERT, patient_id: PATIENT }, error: null },
      programme_tracing_tasks: { data: null, error: null },
    })
    const { POST } = await import('../mental-health/alerts/[id]/route')
    const res = await POST(req(`/api/programmes/mental-health/alerts/${ALERT}`, 'POST', { action: 'community_follow_up', note: 'Safety plan made; CHW to visit Friday' }), params({ id: ALERT }))
    expect(res.status).toBe(200)
    expect(h.cap).toHaveBeenCalledWith(expect.anything(), 'risk', 'review', 'mental_health')
    expect(h.db.calls.find((c) => c.table === 'programme_tracing_tasks')!.ops.find(([op]) => op === 'insert')![1][0]).toMatchObject({ reason: 'mental_health_risk', tenant_id: TENANT_A })
  })

  it('an alert already reviewed returns 409', async () => {
    allow('psychiatrist')
    h.db = createDbMock({ mental_health_risk_alerts: { data: null, error: null } })
    const { POST } = await import('../mental-health/alerts/[id]/route')
    const res = await POST(req(`/api/programmes/mental-health/alerts/${ALERT}`, 'POST', { action: 'safety_plan', note: 'done' }), params({ id: ALERT }))
    expect(res.status).toBe(409)
  })
})

describe('community', () => {
  it('cannot assign to a CHW from another facility', async () => {
    allow('nurse')
    h.db = createDbMock({ community_health_workers: { data: null, error: null } })
    const { PATCH } = await import('../community/tracing/[id]/route')
    const res = await PATCH(req(`/api/programmes/community/tracing/${TASK}`, 'PATCH', { kind: 'assign', chwId: CHW }), params({ id: TASK }))
    expect(res.status).toBe(400)
    expect(h.db.eqs('community_health_workers')).toContainEqual(['tenant_id', TENANT_A])
    expect(h.db.calls.some((c) => c.table === 'programme_tracing_tasks')).toBe(false)
  })

  it('a visit on a task must be for the same client', async () => {
    allow('chw')
    h.db = createDbMock({
      community_health_workers: { data: { id: CHW, is_active: true }, error: null },
      programme_tracing_tasks: { data: { id: TASK, patient_id: '77777777-7777-4777-8777-777777777777', status: 'open' }, error: null },
    })
    const { POST } = await import('../community/visits/route')
    const res = await POST(req('/api/programmes/community/visits', 'POST', { chwId: CHW, patientId: PATIENT, tracingTaskId: TASK, visitDate: '2026-12-01', visitType: 'art_tracing', outcome: 'completed' }))
    expect(res.status).toBe(400)
    expect(h.db.calls.some((c) => c.table === 'chw_visits')).toBe(false)
  })

  it('suggests late HIV clients only when HIV is switched on', async () => {
    allow('nurse')
    h.active.mockResolvedValue(false)
    h.db = createDbMock({ community_health_workers: { data: [], error: null }, programme_tracing_tasks: { data: [], error: null }, chw_visits: { data: [], error: null } })
    const { GET } = await import('../community/route')
    const body = await (await GET()).json()
    expect(body.suggestions).toEqual([])
    expect(h.db.calls.some((c) => c.table === 'hiv_enrolments')).toBe(false)
  })
})
