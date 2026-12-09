/**
 * Platform read-only mode, switched from admin.synapseos.tech
 * (/platform/system/settings, platform_settings.read_only_mode).
 *
 * While it is on, the web and pharmacy middlewares refuse writes to /api
 * routes with 503 READ_ONLY_MODE, so data stays still during a migration or
 * an incident. Reads keep working. Sign-in, the platform console, payment
 * webhooks, scheduled jobs and health probes are never blocked, so the admin
 * can always turn it back off and money already sent is still recorded.
 *
 * The flag is read over PostgREST with the service key and cached per server
 * instance for READ_ONLY_TTL_MS. If it cannot be read, writes are allowed:
 * a database blip must not freeze every facility.
 */

export const READ_ONLY_TTL_MS = 15_000
export const READ_ONLY_CODE = "READ_ONLY_MODE" as const

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"])

const EXEMPT: RegExp[] = [
  /^\/api\/auth(\/|$)/,
  /^\/api\/platform(\/|$)/,
  /^\/api\/cron(\/|$)/,
  /webhook/,
  /^\/api\/health(\/|$)/,
  /^\/api\/ready$/,
  /^\/api\/csp-report$/,
]

export type ReadOnlyState = { enabled: boolean; message: string }

/** Would read-only mode refuse this request? (Pure: no flag lookup.) */
export function readOnlyApplies(method: string, pathname: string): boolean {
  if (!WRITE_METHODS.has(method.toUpperCase())) return false
  if (!pathname.startsWith("/api/")) return false
  return !EXEMPT.some((re) => re.test(pathname))
}

export function normaliseReadOnly(value: unknown): ReadOnlyState {
  const v = value && typeof value === "object" ? (value as Record<string, unknown>) : {}
  return {
    enabled: v.enabled === true,
    message: typeof v.message === "string" ? v.message.trim().slice(0, 300) : "",
  }
}

export function readOnlyBody(state: ReadOnlyState) {
  return {
    code: READ_ONLY_CODE,
    error:
      state.message ||
      "Synapse is in read-only mode for maintenance. You can view records, but changes cannot be saved right now. Please try again shortly.",
  }
}

let cached: { at: number; state: ReadOnlyState } | null = null

export function clearReadOnlyCache() {
  cached = null
}

export async function fetchReadOnlyMode(options: {
  supabaseUrl?: string
  serviceKey?: string
  fetchImpl?: typeof fetch
  now?: number
} = {}): Promise<ReadOnlyState> {
  const now = options.now ?? Date.now()
  if (cached && now - cached.at < READ_ONLY_TTL_MS) return cached.state
  const url = options.supabaseUrl ?? process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = options.serviceKey ?? process.env.SUPABASE_SERVICE_ROLE_KEY
  let state: ReadOnlyState = { enabled: false, message: "" }
  if (url && key) {
    try {
      const endpoint = new URL(`${url}/rest/v1/platform_settings`)
      endpoint.searchParams.set("select", "value")
      endpoint.searchParams.set("key", "eq.read_only_mode")
      endpoint.searchParams.set("limit", "1")
      const res = await (options.fetchImpl ?? fetch)(endpoint, {
        headers: { apikey: key, Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(1_500),
      })
      if (res.ok) {
        const rows = (await res.json()) as Array<{ value?: unknown }>
        state = normaliseReadOnly(rows[0]?.value)
      }
    } catch {
      // fail open; see the module comment
    }
  }
  cached = { at: now, state }
  return state
}
