import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@synapse/db/admin', () => ({ supabaseAdmin: { rpc: mocks.rpc } }))

import { attemptBucketKey, consumeAttempt, guardTotpAttempt, TOTP_FAILURE_LIMIT } from './attempt-limit'

describe('attempt limiter', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    process.env.RATE_LIMIT_PEPPER = 'test-pepper'
  })

  it('never stores the raw identifier', () => {
    const key = attemptBucketKey('totp-failure', 'User@Example.com')
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(key).toBe(attemptBucketKey('totp-failure', 'user@example.com'))
    expect(key).not.toBe(attemptBucketKey('other-scope', 'user@example.com'))
  })

  it('refuses a locked user without checking the code', async () => {
    mocks.rpc.mockResolvedValue({ data: { allowed: false, retry_after: 600 }, error: null })
    const check = vi.fn(async () => true)
    const out = await guardTotpAttempt('u1', check, (ok) => ok)
    expect(out.locked).toEqual({ allowed: false, retryAfter: 600, reason: 'limited' })
    expect(check).not.toHaveBeenCalled()
  })

  it('counts a wrong code and clears the bucket on a right one', async () => {
    mocks.rpc.mockResolvedValue({ data: { allowed: true }, error: null })
    await guardTotpAttempt('u1', async () => false, (ok) => ok)
    expect(mocks.rpc).toHaveBeenLastCalledWith('consume_auth_rate_limit', expect.objectContaining({
      p_limit: TOTP_FAILURE_LIMIT.limit,
      p_window_seconds: TOTP_FAILURE_LIMIT.windowSeconds,
    }))
    await guardTotpAttempt('u1', async () => true, (ok) => ok)
    expect(mocks.rpc).toHaveBeenLastCalledWith('reset_auth_rate_limit', expect.any(Object))
  })

  it('fails closed when the database is unreachable', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST000' } })
    expect(await consumeAttempt({ scope: 'x', limit: 3, windowSeconds: 60 }, 'id')).toMatchObject({ allowed: false, reason: 'unavailable' })
    const check = vi.fn(async () => true)
    const out = await guardTotpAttempt('u1', check, (ok) => ok)
    expect(out.locked).toMatchObject({ reason: 'unavailable' })
    expect(check).not.toHaveBeenCalled()
  })
})
