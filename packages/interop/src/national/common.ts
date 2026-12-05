/**
 * Shared shape for Ugandan national and payer integrations.
 *
 * Every adapter is a runtime `Connector` (describe + health) with a typed,
 * domain-specific API on top. Three modes:
 *
 *   disabled  nothing leaves Synapse; calls fail with DISABLED
 *   sandbox   deterministic local mock, safe for training and tests; results
 *             are marked `sandbox: true` and must never be shown as official
 *   live      real transport. Refuses with NEEDS_CREDENTIALS until every
 *             required credential is present, and with LIVE_SPEC_PENDING where
 *             the authority has not given us an interface specification yet.
 *             We never invent undocumented production APIs.
 */

import type { ConnectorFailure, ConnectorKind, ConnectorResult, ConnectorDescriptor, ConnectorHealth } from "../runtime/contract"

export type NationalSystem = "nira" | "cphl" | "insurer" | "efris"
export type ConnectionMode = "disabled" | "sandbox" | "live"
export type ConnectionState = "disabled" | "sandbox" | "needs_credentials" | "live_spec_pending" | "ready"

export type CredentialField = {
  key: string
  label: string
  secret: boolean
  required: boolean
  help?: string
}

export type SystemDescriptor = {
  system: NationalSystem
  name: string
  authority: string
  standard: string
  direction: "outbound" | "inbound" | "both"
  /** `implemented`: live transport exists and only needs credentials. */
  liveTransport: "implemented" | "spec_pending"
  configFields: CredentialField[]
  secretFields: CredentialField[]
}

export type NationalConnectionConfig = {
  tenantId: string
  mode: ConnectionMode
  /** Non-secret settings (TIN, facility code, endpoint). */
  config: Record<string, string | undefined>
  /** Decrypted secrets, in memory only for the duration of a call. */
  secrets: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  now?: () => Date
}

export function missingCredentials(desc: SystemDescriptor, cfg: Pick<NationalConnectionConfig, "config" | "secrets">): string[] {
  const missing: string[] = []
  for (const f of desc.configFields) if (f.required && !cfg.config[f.key]?.trim()) missing.push(f.key)
  for (const f of desc.secretFields) if (f.required && !cfg.secrets[f.key]?.trim()) missing.push(f.key)
  return missing
}

export function connectionState(desc: SystemDescriptor, cfg: Pick<NationalConnectionConfig, "mode" | "config" | "secrets">): ConnectionState {
  if (cfg.mode === "disabled") return "disabled"
  if (cfg.mode === "sandbox") return "sandbox"
  if (missingCredentials(desc, cfg).length) return "needs_credentials"
  if (desc.liveTransport === "spec_pending") return "live_spec_pending"
  return "ready"
}

export function fail(code: string, message: string, retryable = false): ConnectorFailure {
  return { ok: false, code, message, retryable }
}

/** Common pre-flight for every adapter call: the failure, or null to proceed in that mode. */
export function gate(desc: SystemDescriptor, cfg: NationalConnectionConfig): ConnectorFailure | null {
  const state = connectionState(desc, cfg)
  if (state === "disabled") return fail("DISABLED", `${desc.name} is switched off for this facility`)
  if (state === "needs_credentials") {
    return fail("NEEDS_CREDENTIALS", `${desc.name} live mode needs: ${missingCredentials(desc, cfg).join(", ")}`)
  }
  if (state === "live_spec_pending") {
    return fail("LIVE_SPEC_PENDING", `${desc.authority} has not issued the interface specification Synapse needs for live ${desc.name}`)
  }
  return null
}

export function describeConnector(desc: SystemDescriptor, tenantId: string): ConnectorDescriptor {
  return {
    id: `${desc.system}:${tenantId}`,
    tenantId,
    kind: desc.system as ConnectorKind,
    displayName: desc.name,
    capabilities: ["push", "health"],
  }
}

export async function stateHealth(desc: SystemDescriptor, cfg: NationalConnectionConfig): Promise<ConnectorResult<ConnectorHealth>> {
  const checkedAt = (cfg.now?.() ?? new Date()).toISOString()
  const state = connectionState(desc, cfg)
  if (state === "sandbox") return { ok: true, data: { status: "ok", detail: "sandbox (mock) mode", checkedAt } }
  if (state === "ready") return { ok: true, data: { status: "ok", detail: "credentials present", checkedAt } }
  return { ok: true, data: { status: "down", detail: state, checkedAt } }
}

/** Small stable hash for deterministic sandbox answers (not cryptographic). */
export function sandboxHash(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export async function postJson(
  cfg: NationalConnectionConfig,
  url: string,
  body: unknown,
  headers: Record<string, string>,
  timeoutMs = 20_000,
): Promise<{ ok: true; status: number; json: unknown } | ConnectorFailure> {
  const f = cfg.fetchImpl ?? fetch
  try {
    const res = await f(url, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const json = await res.json().catch(() => null)
    if (res.status >= 500 || res.status === 429) return fail("REMOTE_UNAVAILABLE", `HTTP ${res.status}`, true)
    if (res.status === 401 || res.status === 403) return fail("REMOTE_AUTH", `HTTP ${res.status}: credentials rejected`)
    if (!res.ok) return fail("REMOTE_REJECTED", `HTTP ${res.status}`)
    return { ok: true, status: res.status, json }
  } catch (err) {
    return fail("NETWORK", err instanceof Error ? err.name : "network error", true)
  }
}
