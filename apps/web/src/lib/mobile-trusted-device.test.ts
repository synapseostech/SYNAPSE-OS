import { describe, expect, it } from 'vitest'
import {
  hashDeviceSecret,
  isTrustCurrent,
  nextKampalaMidnight,
  passwordFingerprint,
  type TrustedDeviceRow,
} from './mobile-trusted-device'

const SECRET = 'q3Jx9b0_fakeButWellFormedSecret-AAAAAAAAAAAA' // 44 chars, base64url

describe('nextKampalaMidnight (Africa/Kampala, UTC+3, no DST)', () => {
  it('ends the trust at 00:00 Kampala = 21:00 UTC the same UTC day', () => {
    // 09:00 Kampala on 30 Nov → midnight starting 1 Dec Kampala.
    expect(nextKampalaMidnight(new Date('2026-11-30T06:00:00Z')).toISOString()).toBe('2026-11-30T21:00:00.000Z')
  })

  it('a code entered at 23:59 Kampala lasts one minute', () => {
    expect(nextKampalaMidnight(new Date('2026-11-30T20:59:00Z')).toISOString()).toBe('2026-11-30T21:00:00.000Z')
  })

  it('exactly at Kampala midnight, trust runs to the next midnight', () => {
    expect(nextKampalaMidnight(new Date('2026-11-30T21:00:00Z')).toISOString()).toBe('2026-12-01T21:00:00.000Z')
  })

  it('handles the year end', () => {
    expect(nextKampalaMidnight(new Date('2026-12-31T22:30:00Z')).toISOString()).toBe('2027-01-01T21:00:00.000Z')
  })
})

describe('hashDeviceSecret', () => {
  it('hashes a well-formed secret to 64 hex chars, deterministically', () => {
    const h = hashDeviceSecret(SECRET)
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(hashDeviceSecret(SECRET)).toBe(h)
    expect(hashDeviceSecret(`${SECRET.slice(0, -1)}B`)).not.toBe(h)
  })

  it('accepts standard base64 with padding (what the app sends)', () => {
    expect(hashDeviceSecret(Buffer.alloc(32, 7).toString('base64'))).toMatch(/^[0-9a-f]{64}$/)
  })

  it('refuses anything that is not a long random token', () => {
    for (const bad of [undefined, null, 42, '', 'short', 'x'.repeat(42), 'a'.repeat(200), `${SECRET} OR 1=1`, { s: SECRET }]) {
      expect(hashDeviceSecret(bad)).toBeNull()
    }
  })
})

describe('passwordFingerprint', () => {
  it('is 64 hex chars, stable, and differs per hash', () => {
    const f = passwordFingerprint('$2b$12$abc')
    expect(f).toMatch(/^[0-9a-f]{64}$/)
    expect(passwordFingerprint('$2b$12$abc')).toBe(f)
    expect(passwordFingerprint('$2b$12$abd')).not.toBe(f)
  })

  it('is null without a password hash', () => {
    for (const v of [null, undefined, '', 7]) expect(passwordFingerprint(v)).toBeNull()
  })
})

describe('isTrustCurrent', () => {
  const FP = passwordFingerprint('$2b$12$abc')
  const now = new Date('2026-11-30T12:00:00Z')
  const row = (over: Partial<TrustedDeviceRow> = {}): TrustedDeviceRow => ({
    id: 't1',
    trusted_at: '2026-11-30T06:00:00Z',
    trusted_until: '2026-11-30T21:00:00Z',
    revoked_at: null,
    password_fingerprint: FP,
    ...over,
  })

  it('trusts a row from earlier today', () => {
    expect(isTrustCurrent(row(), now, null, FP)).toBe(true)
  })

  it('asks again after midnight', () => {
    expect(isTrustCurrent(row(), new Date('2026-11-30T21:00:00Z'), null, FP)).toBe(false)
  })

  it('asks again when revoked', () => {
    expect(isTrustCurrent(row({ revoked_at: '2026-11-30T10:00:00Z' }), now, null, FP)).toBe(false)
  })

  it('asks again when the password changed after the code was entered', () => {
    expect(isTrustCurrent(row(), now, '2026-11-30T08:00:00Z', FP)).toBe(false)
  })

  it('keeps trust when the password changed before the code was entered', () => {
    expect(isTrustCurrent(row(), now, '2026-11-29T08:00:00Z', FP)).toBe(true)
  })

  it('asks again when the password hash differs from the one trust was granted under', () => {
    expect(isTrustCurrent(row(), now, null, passwordFingerprint('$2b$12$other'))).toBe(false)
    expect(isTrustCurrent(row({ password_fingerprint: null }), now, null, FP)).toBe(false)
    expect(isTrustCurrent(row(), now, null, null)).toBe(false)
  })

  it('fails closed on missing or garbled dates', () => {
    expect(isTrustCurrent(null, now, null, FP)).toBe(false)
    expect(isTrustCurrent(row({ trusted_until: 'nope' }), now, null, FP)).toBe(false)
    expect(isTrustCurrent(row({ trusted_at: '' }), now, null, FP)).toBe(false)
    expect(isTrustCurrent(row(), now, 'garbage', FP)).toBe(false)
  })
})
