import { Ratelimit } from '@upstash/ratelimit'
import { Redis } from '@upstash/redis'

/**
 * Rate limiting for partner endpoints. Uses Upstash Redis when configured
 * (shared across instances). Without Redis it does NOT fail open like the
 * general limiter: it falls back to a per-instance fixed window, which still
 * bounds abuse from one client on one warm instance.
 */

const redis = process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
  ? new Redis({ url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN })
  : null

const limiters = new Map<number, Ratelimit>()
const local = new Map<string, { windowStart: number; count: number }>()

export function localLimit(key: string, perMinute: number, now = Date.now()): { success: boolean; remaining: number; resetMs: number } {
  const windowStart = Math.floor(now / 60_000) * 60_000
  const cur = local.get(key)
  const entry = cur && cur.windowStart === windowStart ? cur : { windowStart, count: 0 }
  entry.count += 1
  local.set(key, entry)
  if (local.size > 10_000) {
    for (const [k, v] of local) if (v.windowStart < windowStart) local.delete(k)
  }
  return { success: entry.count <= perMinute, remaining: Math.max(0, perMinute - entry.count), resetMs: windowStart + 60_000 - now }
}

export async function interopRateLimit(key: string, perMinute: number): Promise<{ success: boolean; remaining: number; resetMs: number }> {
  if (redis) {
    let rl = limiters.get(perMinute)
    if (!rl) {
      rl = new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(perMinute, '1 m'), prefix: `rl:interop:${perMinute}` })
      limiters.set(perMinute, rl)
    }
    try {
      const r = await rl.limit(key)
      return { success: r.success, remaining: r.remaining, resetMs: Math.max(0, r.reset - Date.now()) }
    } catch {
      return localLimit(key, perMinute)
    }
  }
  return localLimit(key, perMinute)
}

export function resetLocalRateLimits(): void {
  local.clear()
}
