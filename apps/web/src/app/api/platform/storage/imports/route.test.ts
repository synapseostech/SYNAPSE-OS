import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const h = vi.hoisted(() => ({ auth: vi.fn(), load: vi.fn(), purge: vi.fn(), log: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('../../../../../lib/platform/auth', () => ({ requirePlatformAdminApi: h.auth }))
vi.mock('../../../../../lib/platform/import-storage.server', () => ({ loadImportStorage: h.load, purgeImportFiles: h.purge }))
vi.mock('../../../../platform/_lib/platform-data', () => ({ logPlatformEvent: h.log }))

const T = '11111111-1111-4111-8111-111111111111'
const S = '22222222-2222-4222-8222-222222222222'
const post = async (body: unknown) => {
  const { POST } = await import('./route')
  return POST(new Request('http://localhost/api/platform/storage/imports', { method: 'POST', body: JSON.stringify(body) }))
}

afterEach(() => vi.clearAllMocks())

describe('POST /api/platform/storage/imports', () => {
  it('needs tenant.manage', async () => {
    h.auth.mockResolvedValue({ ok: false, response: NextResponse.json({}, { status: 403 }) })
    expect((await post({ tenantId: T, sessionId: S })).status).toBe(403)
    expect(h.auth).toHaveBeenCalledWith('tenant.manage')
    expect(h.purge).not.toHaveBeenCalled()
  })
  it('only deletes an import that has files', async () => {
    h.auth.mockResolvedValue({ ok: true, profile: { id: 'admin' } })
    h.load.mockResolvedValue([])
    expect((await post({ tenantId: T, sessionId: S })).status).toBe(404)
    expect(h.purge).not.toHaveBeenCalled()
  })
  it('deletes and records who did it', async () => {
    h.auth.mockResolvedValue({ ok: true, profile: { id: 'admin' } })
    h.load.mockResolvedValue([{ tenantId: T, sessionId: S, files: 466, bytes: 979_000_000, status: 'complete' }])
    h.purge.mockResolvedValue({ removed: 466, failed: false })
    const res = await post({ tenantId: T, sessionId: S })
    expect(res.status).toBe(200)
    expect(h.purge).toHaveBeenCalledWith(T, S)
    expect(h.log).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'admin', action: 'IMPORT_FILES_PURGED', entityId: S, tenantId: T }))
  })
  it('rejects a malformed body', async () => {
    h.auth.mockResolvedValue({ ok: true, profile: { id: 'admin' } })
    expect((await post({ tenantId: 'x' })).status).toBe(400)
  })
})
