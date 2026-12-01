import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

/**
 * Once-a-day code: the password alone signs in only on a phone that entered a
 * correct code earlier today, for the same person and facility. Everything
 * else still sends a code.
 */
const { state, auth, sendOtpEmail } = vi.hoisted(() => {
  type Row = Record<string, unknown>
  const state = { tables: {} as Record<string, Row[]> }
  const auth = {
    verifyPassword: vi.fn(),
    createAndSendOTP: vi.fn(),
    verifyOTP: vi.fn(),
    signToken: vi.fn(),
    createSession: vi.fn(),
    listProfileWorkspaces: vi.fn(),
  }
  return { state, auth, sendOtpEmail: vi.fn() }
})

vi.mock('@synapse/db/admin', () => {
  type Row = Record<string, unknown>
  const table = (name: string): Row[] => (state.tables[name] ??= [])
  function builder(name: string) {
    const filters: Array<(row: Row) => boolean> = []
    let op: 'select' | 'update' | 'upsert' = 'select'
    let payload: Row = {}
    let conflict: string[] = []
    const rows = () => table(name).filter((r) => filters.every((f) => f(r)))
    const run = () => {
      if (op === 'update') {
        for (const r of rows()) Object.assign(r, payload)
        return { data: null, error: null }
      }
      if (op === 'upsert') {
        const hit = table(name).find((r) => conflict.every((c) => r[c] === payload[c]))
        if (hit) Object.assign(hit, payload)
        else table(name).push({ id: `row-${table(name).length + 1}`, ...payload })
        return { data: null, error: null }
      }
      return { data: rows(), error: null }
    }
    const api: Record<string, unknown> = {
      select: () => api,
      eq: (c: string, v: unknown) => {
        filters.push((r) => r[c] === v)
        return api
      },
      update: (p: Row) => {
        op = 'update'
        payload = p
        return api
      },
      upsert: (p: Row, o: { onConflict: string }) => {
        op = 'upsert'
        payload = p
        conflict = o.onConflict.split(',')
        return api
      },
      single: async () => {
        const r = rows()
        return r.length === 1 ? { data: r[0], error: null } : { data: null, error: { code: 'PGRST116' } }
      },
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve(run()).then(resolve, reject),
    }
    return api
  }
  return { supabaseAdmin: { from: (name: string) => builder(name) } }
})

vi.mock('@synapse/auth', () => ({
  ...auth,
  AccountSuspendedError: class extends Error {},
  ACCOUNT_UNAVAILABLE_ERROR: 'unavailable',
  accountStateResponse: () => null,
  classifyAccountState: () => 'active',
  withMembershipSuspension: async (p: unknown) => p,
  pickWorkspace: (list: Array<{ tenantId: string }>, id: string) =>
    id ? list.find((w) => w.tenantId === id) ?? null : list.length === 1 ? list[0] : null,
}))

vi.mock('@/lib/resend', () => ({ sendOtpEmail }))

import { POST as login } from './route'
import { POST as otpVerify } from '../otp-verify/route'

const SECRET = Buffer.alloc(32, 9).toString('base64')
const OTHER_PHONE = Buffer.alloc(32, 3).toString('base64')
const TENANT = '846ac604-d285-4b97-9cf7-21c222b5b876'

function req(path: string, body: Record<string, unknown>) {
  return new NextRequest(`https://synapseos.tech${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', 'user-agent': 'okhttp/4' },
  })
}

async function signInWithCode(deviceSecret?: string) {
  const res = await otpVerify(req('/api/auth/mobile/otp-verify', { email: 'cashier@sadio.ug', otp: '123456', deviceSecret }))
  expect(res.status).toBe(200)
}

beforeEach(() => {
  vi.useRealTimers()
  state.tables = {
    profiles: [
      {
        id: 'p1',
        email: 'cashier@sadio.ug',
        role: 'pharmacy_staff',
        tenant_id: TENANT,
        password_hash: 'hash',
        login_attempts: 0,
        locked_until: null,
        password_changed_at: null,
      },
    ],
    tenants: [{ id: TENANT, name: 'SADIO PHARMACY' }],
    mobile_trusted_devices: [],
  }
  for (const fn of Object.values(auth)) fn.mockReset()
  sendOtpEmail.mockReset()
  auth.verifyPassword.mockResolvedValue(true)
  auth.createAndSendOTP.mockResolvedValue('123456')
  auth.verifyOTP.mockResolvedValue({ valid: true })
  auth.signToken.mockResolvedValue('jwt-token')
  auth.createSession.mockResolvedValue(undefined)
  auth.listProfileWorkspaces.mockResolvedValue([{ tenantId: TENANT, role: 'pharmacy_staff', name: 'SADIO PHARMACY', slug: 'sadio' }])
})

describe('POST /api/auth/mobile/login — once-a-day code', () => {
  it('first sign-in of the day sends a code', async () => {
    const res = await login(req('/api/auth/mobile/login', { email: 'cashier@sadio.ug', password: 'pw', deviceSecret: SECRET }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ otpSent: true })
    expect(sendOtpEmail).toHaveBeenCalledTimes(1)
  })

  it('after a correct code, the same phone signs in with the password alone until midnight', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-30T06:00:00Z'), toFake: ['Date'] })
    await signInWithCode(SECRET)
    const trust = state.tables.mobile_trusted_devices
    expect(trust).toHaveLength(1)
    expect(trust[0].trusted_until).toBe('2026-11-30T21:00:00.000Z')
    expect(trust[0].device_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(trust)).not.toContain(SECRET)

    vi.setSystemTime(new Date('2026-11-30T15:00:00Z'))
    const res = await login(req('/api/auth/mobile/login', { email: 'cashier@sadio.ug', password: 'pw', deviceSecret: SECRET }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toMatchObject({ otpSent: false, verifiedBy: 'trusted_device', token: 'jwt-token' })
    expect(body.user).toMatchObject({ id: 'p1', tenantId: TENANT })
    expect(sendOtpEmail).not.toHaveBeenCalled()
    expect(trust[0].use_count).toBe(1)
  })

  it('the next day asks for a code again', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-30T06:00:00Z'), toFake: ['Date'] })
    await signInWithCode(SECRET)
    vi.setSystemTime(new Date('2026-11-30T21:00:01Z')) // 00:00:01 Kampala, 1 Dec
    const res = await login(req('/api/auth/mobile/login', { email: 'cashier@sadio.ug', password: 'pw', deviceSecret: SECRET }))
    expect(await res.json()).toMatchObject({ otpSent: true })
  })

  it('a wrong password never uses trust', async () => {
    await signInWithCode(SECRET)
    auth.verifyPassword.mockResolvedValue(false)
    const res = await login(req('/api/auth/mobile/login', { email: 'cashier@sadio.ug', password: 'bad', deviceSecret: SECRET }))
    expect(res.status).toBe(401)
    expect(auth.signToken).toHaveBeenCalledTimes(1) // only the code sign-in
  })

  it('another phone, or no device secret, still gets a code', async () => {
    await signInWithCode(SECRET)
    for (const deviceSecret of [OTHER_PHONE, undefined, 'short']) {
      const res = await login(req('/api/auth/mobile/login', { email: 'cashier@sadio.ug', password: 'pw', deviceSecret }))
      expect(await res.json()).toMatchObject({ otpSent: true })
    }
  })

  it('another person on the same shared phone still gets a code', async () => {
    await signInWithCode(SECRET)
    state.tables.profiles.push({ ...state.tables.profiles[0], id: 'p2', email: 'second@sadio.ug' })
    const res = await login(req('/api/auth/mobile/login', { email: 'second@sadio.ug', password: 'pw', deviceSecret: SECRET }))
    expect(await res.json()).toMatchObject({ otpSent: true })
  })

  it('a password change after the code ends the trust', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-30T06:00:00Z'), toFake: ['Date'] })
    await signInWithCode(SECRET)
    state.tables.profiles[0].password_changed_at = '2026-11-30T07:00:00Z'
    vi.setSystemTime(new Date('2026-11-30T08:00:00Z'))
    const res = await login(req('/api/auth/mobile/login', { email: 'cashier@sadio.ug', password: 'pw', deviceSecret: SECRET }))
    expect(await res.json()).toMatchObject({ otpSent: true })
  })

  it('a password changed by a route that does not set password_changed_at still ends the trust', async () => {
    // e.g. mobile change-password, pharmacy admin reset: they only rewrite password_hash.
    await signInWithCode(SECRET)
    expect(state.tables.mobile_trusted_devices[0].password_fingerprint).toMatch(/^[0-9a-f]{64}$/)
    state.tables.profiles[0].password_hash = 'new-hash'
    const res = await login(req('/api/auth/mobile/login', { email: 'cashier@sadio.ug', password: 'pw', deviceSecret: SECRET }))
    expect(await res.json()).toMatchObject({ otpSent: true })
  })

  it('the trust row never stores the password hash itself, and the response never echoes it', async () => {
    await signInWithCode(SECRET)
    expect(JSON.stringify(state.tables.mobile_trusted_devices[0])).not.toContain('"hash"')
    const res = await login(req('/api/auth/mobile/login', { email: 'cashier@sadio.ug', password: 'pw', deviceSecret: SECRET }))
    const text = await res.text()
    expect(text).toContain('trusted_device')
    expect(text).not.toContain('password_hash')
    expect(text).not.toContain(SECRET)
  })

  it('a revoked phone gets a code', async () => {
    await signInWithCode(SECRET)
    state.tables.mobile_trusted_devices[0].revoked_at = new Date().toISOString()
    const res = await login(req('/api/auth/mobile/login', { email: 'cashier@sadio.ug', password: 'pw', deviceSecret: SECRET }))
    expect(await res.json()).toMatchObject({ otpSent: true })
  })

  it('trust is per facility', async () => {
    await signInWithCode(SECRET)
    const other = { tenantId: 'other-tenant', role: 'pharmacy_staff', name: 'Other', slug: 'other' }
    auth.listProfileWorkspaces.mockResolvedValue([{ tenantId: TENANT, role: 'pharmacy_staff', name: 'SADIO', slug: 'sadio' }, other])
    const res = await login(
      req('/api/auth/mobile/login', { email: 'cashier@sadio.ug', password: 'pw', deviceSecret: SECRET, tenantId: 'other-tenant' }),
    )
    expect(await res.json()).toMatchObject({ otpSent: true })
  })

  it('a code sign-in without a device secret records no trust (older app builds)', async () => {
    await signInWithCode(undefined)
    expect(state.tables.mobile_trusted_devices).toHaveLength(0)
  })
})
