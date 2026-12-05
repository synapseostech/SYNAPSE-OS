import {
  NATIONAL_DESCRIPTORS,
  connectionState,
  createCphlAdapter,
  createDhis2Adapter,
  createEfrisAdapter,
  createInsurerAdapter,
  createNiraAdapter,
  isDhis2Uid,
  isNationalSystem,
  type ConnectionMode,
  type ConnectionState,
  type CredentialField,
  type NationalConnectionConfig,
  type SystemDescriptor,
} from '@synapse/interop'
import { decryptSecrets, encryptSecrets, secretsKey } from './secrets'

/**
 * Per-facility connections to DHIS2, NIRA, CPHL, insurers and EFRIS.
 * Non-secret settings live in `config`; secrets are encrypted with
 * INTEROP_SECRETS_KEY and only decrypted inside a call. Nothing here logs
 * config or secret values.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

export type IntegrationSystem = 'dhis2' | 'nira' | 'cphl' | 'insurer' | 'efris'

export const DHIS2_DESCRIPTOR: Omit<SystemDescriptor, 'system'> & { system: 'dhis2' } = {
  system: 'dhis2',
  name: 'DHIS2 / eHMIS (HMIS 105)',
  authority: 'Ministry of Health — Division of Health Information (hmis.health.go.ug)',
  standard: 'DHIS2 Web API /api/dataValueSets (aggregate), ADX-compatible values',
  direction: 'outbound',
  liveTransport: 'implemented',
  configFields: [
    { key: 'base_url', label: 'DHIS2 base URL', secret: false, required: true, help: 'e.g. https://hmis.health.go.ug' },
    { key: 'org_unit', label: 'Facility org unit uid', secret: false, required: true, help: '11-character DHIS2 uid of this facility' },
    { key: 'data_set', label: 'HMIS 105 data set uid', secret: false, required: false },
    { key: 'username', label: 'Integration username', secret: false, required: false },
  ],
  secretFields: [
    { key: 'password', label: 'Password', secret: true, required: false },
    { key: 'token', label: 'Personal access token', secret: true, required: false, help: 'Preferred over a password (DHIS2 2.37+)' },
  ],
}

export const DESCRIPTORS: Record<IntegrationSystem, { name: string; authority: string; standard: string; direction: string; liveTransport: string; configFields: CredentialField[]; secretFields: CredentialField[] }> = {
  dhis2: DHIS2_DESCRIPTOR,
  ...NATIONAL_DESCRIPTORS,
}

export function isIntegrationSystem(v: string): v is IntegrationSystem {
  return v === 'dhis2' || isNationalSystem(v)
}

export type ConnectionRow = {
  id: string
  tenant_id: string
  system: IntegrationSystem
  instance_key: string
  display_name: string
  mode: ConnectionMode
  config: Record<string, string>
  secret_ciphertext: string | null
  secret_fields: string[] | null
  last_test_at: string | null
  last_test_status: string | null
  last_test_detail: string | null
  updated_at: string | null
}

const ROW_COLS = 'id, tenant_id, system, instance_key, display_name, mode, config, secret_ciphertext, secret_fields, last_test_at, last_test_status, last_test_detail, updated_at'

export async function loadConnections(db: Db, tenantId: string): Promise<ConnectionRow[]> {
  const { data } = await db.from('interop_tenant_connections').select(ROW_COLS).eq('tenant_id', tenantId).order('system')
  return (data ?? []) as ConnectionRow[]
}

export async function loadConnection(db: Db, tenantId: string, system: IntegrationSystem, instanceKey = 'default'): Promise<ConnectionRow | null> {
  const { data } = await db.from('interop_tenant_connections').select(ROW_COLS).eq('tenant_id', tenantId).eq('system', system).eq('instance_key', instanceKey).maybeSingle()
  return (data as ConnectionRow | null) ?? null
}

export function dhis2State(cfg: { mode: ConnectionMode; config: Record<string, string | undefined>; secrets: Record<string, string | undefined> }): ConnectionState {
  if (cfg.mode === 'disabled') return 'disabled'
  if (cfg.mode === 'sandbox') return 'sandbox'
  if (!cfg.config.base_url || !cfg.config.org_unit || !(cfg.secrets.token || (cfg.config.username && cfg.secrets.password))) return 'needs_credentials'
  return 'ready'
}

/** State from the row alone: secret presence is read from secret_fields, so no decryption is needed. */
export function rowState(row: Pick<ConnectionRow, 'system' | 'mode' | 'config' | 'secret_fields'>): ConnectionState {
  const present = Object.fromEntries((row.secret_fields ?? []).map((k) => [k, 'set']))
  if (row.system === 'dhis2') return dhis2State({ mode: row.mode, config: row.config ?? {}, secrets: present })
  return connectionState(NATIONAL_DESCRIPTORS[row.system], { mode: row.mode, config: row.config ?? {}, secrets: present })
}

export function publicView(row: ConnectionRow) {
  return {
    id: row.id,
    system: row.system,
    instanceKey: row.instance_key,
    displayName: row.display_name,
    mode: row.mode,
    state: rowState(row),
    config: row.config ?? {},
    secretFieldsSet: row.secret_fields ?? [],
    lastTestAt: row.last_test_at,
    lastTestStatus: row.last_test_status,
    lastTestDetail: row.last_test_detail,
    updatedAt: row.updated_at,
  }
}

export type SaveInput = {
  system: IntegrationSystem
  instanceKey: string
  displayName?: string
  mode: ConnectionMode
  config: Record<string, string>
  /** Blank values keep the stored secret; `null` clears it. */
  secrets: Record<string, string | null>
}

export type SaveResult = { ok: true; row: ConnectionRow; changedSecrets: string[] } | { ok: false; status: number; error: string }

export function validateSaveInput(input: SaveInput): string | null {
  const desc = DESCRIPTORS[input.system]
  const configKeys = new Set(desc.configFields.map((f) => f.key))
  const secretKeys = new Set(desc.secretFields.map((f) => f.key))
  for (const [k, v] of Object.entries(input.config)) {
    if (!configKeys.has(k)) return `Unknown setting ${k}`
    if (typeof v !== 'string' || v.length > 300) return `${k} must be text up to 300 characters`
    if (/url$/.test(k) && v && !/^https?:\/\/[^\s]+$/i.test(v)) return `${k} must be an http(s) URL`
    if (/url$/.test(k) && v && input.mode === 'live' && !/^https:\/\//i.test(v) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/)/i.test(v)) {
      return `${k} must use https in live mode`
    }
  }
  for (const k of Object.keys(input.secrets)) if (!secretKeys.has(k)) return `Unknown secret ${k}`
  if (input.system === 'dhis2' && input.config.org_unit && !isDhis2Uid(input.config.org_unit)) return 'org_unit must be an 11-character DHIS2 uid'
  if (input.system === 'efris' && input.config.tin && !/^\d{10}$/.test(input.config.tin)) return 'TIN must be 10 digits'
  return null
}

export async function saveConnection(db: Db, tenantId: string, actorId: string, input: SaveInput, env: NodeJS.ProcessEnv = process.env): Promise<SaveResult> {
  const invalid = validateSaveInput(input)
  if (invalid) return { ok: false, status: 400, error: invalid }
  const existing = await loadConnection(db, tenantId, input.system, input.instanceKey)
  const changed = Object.entries(input.secrets).filter(([, v]) => v === null || (typeof v === 'string' && v.trim() !== ''))
  let ciphertext = existing?.secret_ciphertext ?? null
  let fields = existing?.secret_fields ?? []
  if (changed.length) {
    const key = secretsKey(env)
    if (!key) return { ok: false, status: 503, error: 'INTEROP_SECRETS_KEY is not configured on the server, so secrets cannot be stored' }
    let current: Record<string, string> = {}
    try {
      current = decryptSecrets(existing?.secret_ciphertext, key)
    } catch {
      current = {}
    }
    for (const [k, v] of changed) {
      if (v === null) delete current[k]
      else current[k] = v.trim()
    }
    ciphertext = Object.keys(current).length ? encryptSecrets(current, key) : null
    fields = Object.keys(current).sort()
  }
  const config = Object.fromEntries(Object.entries(input.config).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v))
  const row = {
    tenant_id: tenantId,
    system: input.system,
    instance_key: input.instanceKey,
    display_name: (input.displayName?.trim() || DESCRIPTORS[input.system].name).slice(0, 120),
    mode: input.mode,
    config,
    secret_ciphertext: ciphertext,
    secret_fields: fields,
    updated_by: actorId,
    updated_at: new Date().toISOString(),
    ...(existing ? {} : { created_by: actorId }),
  }
  const { data, error } = await db
    .from('interop_tenant_connections')
    .upsert(row, { onConflict: 'tenant_id,system,instance_key' })
    .select(ROW_COLS)
    .single()
  if (error || !data) return { ok: false, status: 500, error: 'Could not save the connection' }
  return { ok: true, row: data as ConnectionRow, changedSecrets: changed.map(([k]) => k) }
}

export function runtimeConfig(row: ConnectionRow, env: NodeJS.ProcessEnv = process.env): NationalConnectionConfig & { secretsError?: string } {
  let secrets: Record<string, string> = {}
  let secretsError: string | undefined
  if (row.secret_ciphertext) {
    const key = secretsKey(env)
    if (!key) secretsError = 'INTEROP_SECRETS_KEY missing'
    else {
      try {
        secrets = decryptSecrets(row.secret_ciphertext, key)
      } catch {
        secretsError = 'stored secrets could not be decrypted (key rotated?)'
      }
    }
  }
  return { tenantId: row.tenant_id, mode: row.mode, config: row.config ?? {}, secrets, secretsError }
}

export function dhis2AdapterFor(row: ConnectionRow | null, env: NodeJS.ProcessEnv = process.env) {
  if (!row || row.mode !== 'live') return createDhis2Adapter({ mode: 'simulation', baseUrl: null })
  const cfg = runtimeConfig(row, env)
  const auth = cfg.secrets.token
    ? { type: 'token' as const, token: cfg.secrets.token }
    : cfg.config.username && cfg.secrets.password
      ? { type: 'basic' as const, username: cfg.config.username, password: cfg.secrets.password }
      : { type: 'none' as const }
  return createDhis2Adapter({ mode: 'live', baseUrl: cfg.config.base_url ?? null, auth })
}

/**
 * Connection test. Sandbox runs a representative mock call. Live never sends
 * a real transaction (no invoice, claim or identity query): it checks the
 * configuration and, for DHIS2, reads /api/system/info.
 */
export async function testConnection(row: ConnectionRow, env: NodeJS.ProcessEnv = process.env): Promise<{ ok: boolean; detail: string }> {
  const state = rowState(row)
  if (state === 'disabled') return { ok: false, detail: 'Switched off' }
  if (state === 'needs_credentials') return { ok: false, detail: 'Missing required settings or secrets' }
  if (state === 'live_spec_pending') return { ok: false, detail: 'Credentials stored; waiting for the authority’s interface specification' }
  const cfg = runtimeConfig(row, env)
  if (cfg.secretsError) return { ok: false, detail: cfg.secretsError }

  if (row.system === 'dhis2') {
    const h = await dhis2AdapterFor(row, env).healthCheck()
    return { ok: h.ok, detail: `${h.status}: ${h.detail ?? ''}`.slice(0, 300) }
  }
  if (row.mode === 'live') {
    return { ok: true, detail: 'Live settings complete. The first live call happens on a real transaction.' }
  }
  switch (row.system) {
    case 'nira': {
      const r = await createNiraAdapter(cfg).verifyIdentity({ nin: 'CM1234567890AB', surname: 'Test', givenNames: 'Sandbox', requestedBy: 'connection-test' })
      return { ok: r.ok, detail: r.ok ? `sandbox verification: ${r.data.status}` : r.message }
    }
    case 'cphl': {
      const a = createCphlAdapter(cfg)
      const sent = await a.submitReferral({ labOrderId: 'test', formNumber: 'TEST0001', test: 'HIV_VL', sampleType: 'plasma', collectedAt: new Date().toISOString(), programmeNumber: 'TEST', sex: 'F' })
      return { ok: sent.ok, detail: sent.ok ? `sandbox referral ${sent.data.referralId}` : sent.message }
    }
    case 'insurer': {
      const r = await createInsurerAdapter(cfg).checkEligibility({ memberNumber: 'TEST-1', serviceDate: new Date().toISOString(), patientRef: 'Patient/test' })
      return { ok: r.ok, detail: r.ok ? `sandbox eligibility: ${r.data.eligible ? 'eligible' : 'not eligible'}` : r.message }
    }
    case 'efris': {
      const r = await createEfrisAdapter(cfg).fiscaliseSale({
        saleId: 'connection-test', issuedAt: new Date().toISOString(), operator: 'test', payment: 'cash',
        lines: [{ itemCode: 'TEST', name: 'Test item', quantity: 1, unitOfMeasure: 'PP', unitPriceUgx: 1000, tax: 'exempt', goodsCategoryId: '51101500' }],
      })
      return { ok: r.ok, detail: r.ok ? `sandbox FDN ${r.data.fdn}` : r.message }
    }
  }
}
