// packages/auth/src/password.ts
import bcrypt from 'bcryptjs'

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12)
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash)
}

export function validatePasswordStrength(password: string): {
  valid: boolean
  errors: string[]
} {
  const errors: string[] = []
  if (password.length < 8) errors.push('At least 8 characters required')
  if (!/[A-Z]/.test(password)) errors.push('At least one uppercase letter required')
  if (!/[0-9]/.test(password)) errors.push('At least one number required')
  if (!/[^A-Za-z0-9]/.test(password)) errors.push('At least one special character required')
  return { valid: errors.length === 0, errors }
}

export const PWNED_RANGE_URL = 'https://api.pwnedpasswords.com/range/'
export const BREACHED_PASSWORD_ERROR =
  'This password has appeared in a known data breach. Choose a different one.'

/**
 * Has this password appeared in a public breach? Uses the HaveIBeenPwned
 * k-anonymity range API: only the first 5 hex characters of the SHA-1 hash
 * leave the server, never the password or its full hash. Fails open (returns
 * false) on timeout or network error so an outage cannot block sign-up.
 */
export async function isPasswordBreached(
  password: string,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<boolean> {
  const { createHash } = await import('node:crypto')
  const sha1 = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase()
  const prefix = sha1.slice(0, 5)
  const suffix = sha1.slice(5)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 2_500)
  try {
    const res = await (options.fetchImpl ?? fetch)(`${PWNED_RANGE_URL}${prefix}`, {
      headers: { 'Add-Padding': 'true', 'User-Agent': 'synapse-os-password-check' },
      signal: controller.signal,
    })
    if (!res.ok) return false
    const body = await res.text()
    for (const line of body.split('\n')) {
      const [candidate, count] = line.trim().split(':')
      // Padding rows carry a count of 0.
      if (candidate === suffix && Number(count) > 0) return true
    }
    return false
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Rules for a password someone is about to set: the strength rules, then the
 * breach check (skipped when the strength rules already fail).
 */
export async function validateNewPassword(
  password: string,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<{ valid: boolean; errors: string[] }> {
  const strength = validatePasswordStrength(password)
  if (!strength.valid) return strength
  if (await isPasswordBreached(password, options)) {
    return { valid: false, errors: [BREACHED_PASSWORD_ERROR] }
  }
  return strength
}
