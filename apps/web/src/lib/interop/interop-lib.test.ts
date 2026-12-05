import { describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { decryptSecrets, encryptSecrets, generateClientCredentials, ipHash, secretsKey, sha256Hex } from './secrets'
import { signPartnerToken, verifyPartnerToken } from './tokens'
import { exchangeRow } from './audit'
import { localLimit } from './rate-limit'
import { rowState, validateSaveInput } from './connections'

const SECRET = 'x'.repeat(40)

describe('secrets', () => {
  it('round-trips AES-256-GCM and detects tampering', () => {
    const key = randomBytes(32)
    const c = encryptSecrets({ api_token: 'tok-123' }, key)
    expect(c).not.toContain('tok-123')
    expect(decryptSecrets(c, key)).toEqual({ api_token: 'tok-123' })
    const parts = c.split(':')
    parts[3] = Buffer.from('tampered').toString('base64url')
    expect(() => decryptSecrets(parts.join(':'), key)).toThrow()
    expect(() => decryptSecrets(c, randomBytes(32))).toThrow()
  })
  it('reads the key from env as hex or base64 and refuses wrong lengths', () => {
    expect(secretsKey({ INTEROP_SECRETS_KEY: randomBytes(32).toString('hex') } as never)?.length).toBe(32)
    expect(secretsKey({ INTEROP_SECRETS_KEY: randomBytes(32).toString('base64') } as never)?.length).toBe(32)
    expect(secretsKey({ INTEROP_SECRETS_KEY: 'short' } as never)).toBeNull()
    expect(secretsKey({} as never)).toBeNull()
  })
  it('generates credentials whose secret is only kept as a hash', () => {
    const c = generateClientCredentials()
    expect(c.clientId).toMatch(/^syn_[a-z0-9]{24}$/)
    expect(c.secretHash).toBe(sha256Hex(c.secret))
    expect(c.secret.length).toBeGreaterThanOrEqual(43)
  })
  it('hashes IPs with a salt and never returns the IP', () => {
    const h = ipHash('41.210.1.2', { INTEROP_LOG_SALT: 'salt' } as never)
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(ipHash('41.210.1.2', {} as never)).toBeNull()
  })
})

describe('partner tokens', () => {
  it('verifies a fresh token and rejects expired, wrong-secret and alg:none tokens', () => {
    const now = Date.UTC(2026, 11, 2)
    const { token } = signPartnerToken({ clientId: 'syn_a', clientRowId: 'c1', tenantId: 't1', scopes: ['system/Patient.read'] }, SECRET, now)
    expect(verifyPartnerToken(token, SECRET, now + 1000)).toMatchObject({ tid: 't1', cid: 'c1', scope: 'system/Patient.read' })
    expect(verifyPartnerToken(token, SECRET, now + 901_000)).toBeNull()
    expect(verifyPartnerToken(token, 'y'.repeat(40), now)).toBeNull()
    const [, body] = token.split('.')
    const none = `${Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')}.${body}.`
    expect(verifyPartnerToken(none, SECRET, now)).toBeNull()
  })
})

describe('exchange log rows carry no PHI', () => {
  it('keeps only uuids, truncates codes and hashes the IP', () => {
    process.env.INTEROP_LOG_SALT = 'salt'
    const row = exchangeRow({
      tenantId: 't', direction: 'inbound', system: 'fhir', operation: 'search Patient', outcome: 'ok',
      recordIds: ['00000000-0000-4000-8000-000000000001', 'Nakato Sarah', 'CF12345678901A'], ip: '41.210.1.2',
    })
    expect(row.record_ids).toEqual(['00000000-0000-4000-8000-000000000001'])
    expect(JSON.stringify(row)).not.toMatch(/Nakato|CF1234|41\.210/)
  })
})

describe('rate limit fallback', () => {
  it('limits per key per minute without Redis (does not fail open)', () => {
    const t = Date.UTC(2026, 11, 2, 10, 0, 5)
    for (let i = 0; i < 3; i++) expect(localLimit('k-test', 3, t).success).toBe(true)
    expect(localLimit('k-test', 3, t).success).toBe(false)
    expect(localLimit('k-test', 3, t + 60_000).success).toBe(true)
  })
})

describe('connection settings', () => {
  it('validates keys, URLs, uids and TINs', () => {
    expect(validateSaveInput({ system: 'efris', instanceKey: 'default', mode: 'live', config: { tin: '123' }, secrets: {} })).toMatch(/TIN/)
    expect(validateSaveInput({ system: 'dhis2', instanceKey: 'default', mode: 'live', config: { base_url: 'http://hmis.example' }, secrets: {} })).toMatch(/https/)
    expect(validateSaveInput({ system: 'dhis2', instanceKey: 'default', mode: 'live', config: { org_unit: 'bad' }, secrets: {} })).toMatch(/uid/)
    expect(validateSaveInput({ system: 'nira', instanceKey: 'default', mode: 'live', config: { hacker: 'x' }, secrets: {} })).toMatch(/Unknown/)
    expect(validateSaveInput({ system: 'insurer', instanceKey: 'jub', mode: 'sandbox', config: { insurer_code: 'JUB' }, secrets: { api_token: 'x' } })).toBeNull()
  })
  it('derives state from settings without decrypting secrets', () => {
    expect(rowState({ system: 'dhis2', mode: 'live', config: { base_url: 'https://x', org_unit: 'AbCdEfGhIjK' }, secret_fields: ['token'] })).toBe('ready')
    expect(rowState({ system: 'dhis2', mode: 'live', config: { base_url: 'https://x' }, secret_fields: [] })).toBe('needs_credentials')
    expect(rowState({ system: 'cphl', mode: 'sandbox', config: {}, secret_fields: [] })).toBe('sandbox')
  })
})
