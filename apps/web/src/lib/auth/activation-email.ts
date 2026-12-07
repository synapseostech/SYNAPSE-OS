import { signShortToken } from '@synapse/auth'
import { sendActivationEmail } from '../resend'

export type ActivationEmailResult = {
  sent: boolean
  error?: string
}

/**
 * Links in emails must point at our own hosts. The request origin is kept for
 * synapseos.tech hosts (facility subdomains) and local development; any other
 * Host header falls back to NEXT_PUBLIC_APP_URL, so a forged Host can never put
 * an attacker's domain in front of a signed activation token.
 */
export function trustedEmailOrigin(origin: string): string {
  const fallback = (process.env.NEXT_PUBLIC_APP_URL ?? 'https://www.synapseos.tech').replace(/\/$/, '')
  try {
    const url = new URL(origin)
    const host = url.hostname.toLowerCase()
    const ours = host === 'synapseos.tech' || host.endsWith('.synapseos.tech')
    const local = (host === 'localhost' || host === '127.0.0.1') && process.env.NODE_ENV !== 'production'
    if ((ours && url.protocol === 'https:') || local) return url.origin
  } catch {
    /* fall through */
  }
  return fallback
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function trySendActivationEmail({
  origin,
  userId,
  email,
  name,
  logContext,
}: {
  origin: string
  userId: string
  email: string
  name: string
  logContext: string
}): Promise<ActivationEmailResult> {
  const token = await signShortToken({ sub: userId, purpose: 'verify' }, '24h')
  const activationUrl = `${trustedEmailOrigin(origin)}/api/auth/activate?token=${encodeURIComponent(token)}`

  try {
    await sendActivationEmail(email, name, activationUrl)
    return { sent: true }
  } catch (error) {
    const message = errorMessage(error)
    console.error(`[${logContext}] activation email failed error="${message}"`)
    return { sent: false, error: message }
  }
}
