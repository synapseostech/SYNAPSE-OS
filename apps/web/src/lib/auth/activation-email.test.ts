import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@synapse/auth', () => ({ signShortToken: vi.fn(async () => 'tok') }))
vi.mock('../resend', () => ({ sendActivationEmail: vi.fn(async () => undefined) }))

import { trustedEmailOrigin } from './activation-email'

describe('trustedEmailOrigin', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('keeps our own https hosts, including facility subdomains', () => {
    expect(trustedEmailOrigin('https://www.synapseos.tech')).toBe('https://www.synapseos.tech')
    expect(trustedEmailOrigin('https://mulago.synapseos.tech')).toBe('https://mulago.synapseos.tech')
  })

  it('replaces a forged or foreign host with the configured app URL', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://www.synapseos.tech/')
    expect(trustedEmailOrigin('https://evil.example')).toBe('https://www.synapseos.tech')
    expect(trustedEmailOrigin('https://synapseos.tech.evil.example')).toBe('https://www.synapseos.tech')
    expect(trustedEmailOrigin('http://www.synapseos.tech')).toBe('https://www.synapseos.tech')
    expect(trustedEmailOrigin('not a url')).toBe('https://www.synapseos.tech')
  })

  it('allows localhost only outside production', () => {
    vi.stubEnv('NODE_ENV', 'development')
    expect(trustedEmailOrigin('http://localhost:3001')).toBe('http://localhost:3001')
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://www.synapseos.tech')
    expect(trustedEmailOrigin('http://localhost:3001')).toBe('https://www.synapseos.tech')
  })
})
