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


/**
 * Rules for a password someone is about to set. Every sign-up, reset, change
 * and admin-set route goes through this, so a stronger check (for example a
 * breached-password lookup) only has to be added here.
 */
export async function validateNewPassword(password: string): Promise<{ valid: boolean; errors: string[] }> {
  return validatePasswordStrength(password)
}
