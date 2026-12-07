// packages/auth/src/attempt-limit.ts
//
// Shared (Postgres-backed) limiter for guessable secrets: authenticator codes,
// public form submissions and email-sending endpoints. State lives in
// auth_rate_limit_buckets (migration 20261002160000) so every serverless
// instance sees the same counters. Identifiers (user ids, IPs, emails) are never
// stored: the bucket key is HMAC-SHA256(pepper, "<scope>|<identifier>").
//
// Unlike the Upstash limiter in apps/web/src/lib/rate-limit.ts this one never
// fails open: if the database cannot be reached the guarded action is refused.

import { createHmac } from 'node:crypto'
import { supabaseAdmin } from '@synapse/db/admin'

export type AttemptDecision =
  | { allowed: true }
  | { allowed: false; retryAfter: number; reason: 'limited' | 'unavailable' }

type RpcResult = { data: { allowed?: boolean; retry_after?: number } | null; error: { code?: string; message?: string } | null }
type RpcClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<RpcResult> }

const db = () => supabaseAdmin as unknown as RpcClient

function pepper(): string {
  const value = process.env.RATE_LIMIT_PEPPER || process.env.SYNAPSE_JWT_SECRET
  if (!value) throw new Error('[SYNAPSE] RATE_LIMIT_PEPPER or SYNAPSE_JWT_SECRET must be set')
  return value
}

export function attemptBucketKey(scope: string, identifier: string): string {
  return createHmac('sha256', pepper()).update(`${scope}|${identifier.trim().toLowerCase()}`, 'utf8').digest('hex')
}

export type AttemptLimit = { scope: string; limit: number; windowSeconds: number }

/** Authenticator codes: 5 wrong codes per user per 15 minutes, then locked until the window ends. */
export const TOTP_FAILURE_LIMIT: AttemptLimit = { scope: 'totp-failure', limit: 5, windowSeconds: 15 * 60 }

/**
 * Count one request against the bucket and say whether it is within the limit.
 * Use for endpoints where every call counts (sending email, public forms).
 */
export async function consumeAttempt(rule: AttemptLimit, identifier: string): Promise<AttemptDecision> {
  try {
    const { data, error } = await db().rpc('consume_auth_rate_limit', {
      p_bucket_key: attemptBucketKey(rule.scope, identifier),
      p_limit: rule.limit,
      p_window_seconds: rule.windowSeconds,
    })
    if (error || !data) throw new Error(error?.code ?? 'no_data')
    if (data.allowed) return { allowed: true }
    return { allowed: false, retryAfter: Number(data.retry_after ?? rule.windowSeconds), reason: 'limited' }
  } catch (err) {
    console.error(`[attempt-limit] ${rule.scope}: limiter unavailable`, err instanceof Error ? err.message : 'error')
    return { allowed: false, retryAfter: 30, reason: 'unavailable' }
  }
}

/** Whether the bucket is still under its limit, without counting this call. */
export async function attemptStatus(rule: AttemptLimit, identifier: string): Promise<AttemptDecision> {
  try {
    const { data, error } = await db().rpc('auth_rate_limit_status', {
      p_bucket_key: attemptBucketKey(rule.scope, identifier),
      p_limit: rule.limit,
      p_window_seconds: rule.windowSeconds,
    })
    if (error || !data) throw new Error(error?.code ?? 'no_data')
    if (data.allowed) return { allowed: true }
    return { allowed: false, retryAfter: Number(data.retry_after ?? rule.windowSeconds), reason: 'limited' }
  } catch (err) {
    console.error(`[attempt-limit] ${rule.scope}: status unavailable`, err instanceof Error ? err.message : 'error')
    return { allowed: false, retryAfter: 30, reason: 'unavailable' }
  }
}

/** Record one failed attempt (a wrong code). */
export async function recordAttemptFailure(rule: AttemptLimit, identifier: string): Promise<void> {
  await consumeAttempt(rule, identifier)
}

/** Clear the bucket after a successful attempt. Best effort. */
export async function resetAttempts(rule: AttemptLimit, identifier: string): Promise<void> {
  try {
    await db().rpc('reset_auth_rate_limit', { p_bucket_key: attemptBucketKey(rule.scope, identifier) })
  } catch {
    /* best effort */
  }
}

/** Standard JSON body + headers for a refused attempt. */
export function attemptRefusal(decision: Extract<AttemptDecision, { allowed: false }>, message?: string) {
  const status = decision.reason === 'unavailable' ? 503 : 429
  return {
    status,
    body: {
      error:
        message ??
        (decision.reason === 'unavailable'
          ? 'Verification is temporarily unavailable. Please try again shortly.'
          : 'Too many attempts. Please wait before trying again.'),
      code: decision.reason === 'unavailable' ? 'ATTEMPT_LIMIT_UNAVAILABLE' : 'TOO_MANY_ATTEMPTS',
      retryAfter: decision.retryAfter,
    },
    headers: { 'Retry-After': String(decision.retryAfter) },
  }
}

/**
 * Guard a TOTP check for one user: refuse while locked, count a wrong code,
 * clear the counter on success. `check` returns true when the code is valid.
 */
export async function guardTotpAttempt<T>(
  userId: string,
  check: () => Promise<T>,
  isSuccess: (result: T) => boolean,
): Promise<{ locked: Extract<AttemptDecision, { allowed: false }> } | { locked: null; result: T }> {
  const status = await attemptStatus(TOTP_FAILURE_LIMIT, userId)
  if (!status.allowed) return { locked: status }
  const result = await check()
  if (isSuccess(result)) await resetAttempts(TOTP_FAILURE_LIMIT, userId)
  else await recordAttemptFailure(TOTP_FAILURE_LIMIT, userId)
  return { locked: null, result }
}

/**
 * The caller's IP as Vercel reports it. Vercel overwrites x-forwarded-for, so
 * its first entry is the client; x-real-ip is the fallback for other proxies.
 */
export function clientIp(headers: Headers): string {
  return headers.get('x-forwarded-for')?.split(',')[0]?.trim() || headers.get('x-real-ip')?.trim() || 'unknown'
}
