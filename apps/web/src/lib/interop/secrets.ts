import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

/**
 * Secrets for external systems (insurer tokens, NIRA client secrets, DHIS2
 * passwords) are encrypted with AES-256-GCM under INTEROP_SECRETS_KEY before
 * they reach the database, and decrypted only in memory for the call that
 * needs them. The key is 32 random bytes, base64 or hex, in the Vercel env;
 * it is never in code or in the database.
 */

const VERSION = 'v1'

function b64url(buf: Buffer): string {
  return buf.toString('base64url')
}

export function secretsKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  const raw = env.INTEROP_SECRETS_KEY?.trim()
  if (!raw) return null
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64')
  return key.length === 32 ? key : null
}

export function encryptSecrets(values: Record<string, string>, key: Buffer): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(JSON.stringify(values), 'utf8'), cipher.final()])
  return `${VERSION}:${b64url(iv)}:${b64url(cipher.getAuthTag())}:${b64url(body)}`
}

export function decryptSecrets(payload: string | null | undefined, key: Buffer): Record<string, string> {
  if (!payload) return {}
  const [version, iv, tag, body] = payload.split(':')
  if (version !== VERSION || !iv || !tag || body === undefined) throw new Error('SECRET_FORMAT')
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'))
  decipher.setAuthTag(Buffer.from(tag, 'base64url'))
  const text = Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8')
  const parsed = JSON.parse(text) as unknown
  if (!parsed || typeof parsed !== 'object') return {}
  return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex')
  const y = Buffer.from(b, 'hex')
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y)
}

/** New partner credentials: a public client id and a 256-bit secret shown once. */
export function generateClientCredentials(): { clientId: string; secret: string; secretHash: string; hint: string } {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  // randomInt is rejection-sampled, so every character is equally likely.
  const clientId = `syn_${Array.from({ length: 24 }, () => alphabet[randomInt(alphabet.length)]).join('')}`
  const secret = randomBytes(32).toString('base64url')
  return { clientId, secret, secretHash: sha256Hex(secret), hint: secret.slice(-4) }
}

/** Salted hash of a client IP for the exchange log; the raw IP is never stored. */
export function ipHash(ip: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  const salt = env.INTEROP_LOG_SALT ?? env.INTEROP_TOKEN_SECRET
  if (!ip || !salt) return null
  return sha256Hex(`${salt}|${ip}`)
}
