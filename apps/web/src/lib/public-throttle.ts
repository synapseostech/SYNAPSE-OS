import 'server-only'
import { NextResponse } from 'next/server'
import { attemptRefusal, clientIp, consumeAttempt, type AttemptLimit } from '@synapse/auth/attempt-limit'

/**
 * Throttle for unauthenticated endpoints that write rows or send email
 * (contact, newsletter, applications, password reset). Shared across
 * instances through Postgres and fails closed, unlike lib/rate-limit.ts,
 * which lets everything through when Upstash is not configured.
 *
 * Returns a ready 429/503 response when the caller is over a limit, else null.
 */
export async function throttlePublic(
  req: Request,
  scope: string,
  opts: { perIp?: Omit<AttemptLimit, 'scope'>; perKey?: { key: string; limit: number; windowSeconds: number } } = {},
): Promise<NextResponse | null> {
  const perIp = opts.perIp ?? { limit: 10, windowSeconds: 60 * 60 }
  const checks = [consumeAttempt({ scope: `${scope}:ip`, ...perIp }, clientIp(req.headers))]
  if (opts.perKey?.key) {
    checks.push(consumeAttempt(
      { scope: `${scope}:key`, limit: opts.perKey.limit, windowSeconds: opts.perKey.windowSeconds },
      opts.perKey.key,
    ))
  }
  const denied = (await Promise.all(checks)).find((d) => !d.allowed)
  if (!denied || denied.allowed) return null
  const refusal = attemptRefusal(denied, denied.reason === 'limited' ? 'Too many requests. Please try again later.' : undefined)
  return NextResponse.json(refusal.body, { status: refusal.status, headers: refusal.headers })
}
