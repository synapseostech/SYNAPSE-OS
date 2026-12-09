import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const sweep = vi.hoisted(() => vi.fn())
vi.mock('server-only', () => ({}))
vi.mock('../../../../lib/platform/import-storage.server', () => ({ sweepImportStorage: sweep }))

const call = async (headers: Record<string, string> = {}) => {
  const { GET } = await import('./route')
  return GET(new NextRequest('http://localhost/api/cron/import-retention', { headers }))
}

afterEach(() => {
  vi.clearAllMocks()
  delete process.env.CRON_SECRET
})

describe('GET /api/cron/import-retention', () => {
  it('fails closed without CRON_SECRET', async () => {
    expect((await call({ authorization: 'Bearer x' })).status).toBe(503)
    expect(sweep).not.toHaveBeenCalled()
  })
  it('refuses a wrong secret', async () => {
    process.env.CRON_SECRET = 's3cret'
    expect((await call({ authorization: 'Bearer nope' })).status).toBe(401)
    expect(sweep).not.toHaveBeenCalled()
  })
  it('runs the sweep with the right secret', async () => {
    process.env.CRON_SECRET = 's3cret'
    sweep.mockResolvedValue({ ok: true, entries: [], freedBytes: 0 })
    const res = await call({ authorization: 'Bearer s3cret' })
    expect(res.status).toBe(200)
    expect(sweep).toHaveBeenCalledTimes(1)
  })
})
