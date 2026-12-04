'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'

type Field = { key: string; label: string; secret: boolean; required: boolean; help?: string }
type Descriptor = { name: string; authority: string; standard: string; direction: string; liveTransport: string; configFields: Field[]; secretFields: Field[] }
type Connection = {
  id: string; system: string; instanceKey: string; displayName: string; mode: 'disabled' | 'sandbox' | 'live'; state: string
  config: Record<string, string>; secretFieldsSet: string[]; lastTestAt: string | null; lastTestStatus: string | null; lastTestDetail: string | null
}
type Client = { id: string; name: string; partner_kind: string; client_id: string; secret_hint: string; scopes: string[]; share_national_id: boolean; is_active: boolean; expires_at: string | null; last_used_at: string | null; created_at: string; revoked_at: string | null }
type LogRow = { id: string; direction: string; system: string; operation: string; resource_type: string | null; record_count: number; outcome: string; http_status: number | null; error_code: string | null; created_at: string; duration_ms: number | null }
type Review = { id: string; resource_type: string; candidate_count: number; reason: string | null; created_at: string }
type Overview = {
  descriptors: Record<string, Descriptor>
  connections: Connection[]
  clients: Client[]
  log: LogRow[]
  reviews: Review[]
  server: { secretsKeyConfigured: boolean; tokenSigningConfigured: boolean }
}

const SYSTEM_ORDER = ['dhis2', 'nira', 'cphl', 'efris'] as const
const RESOURCES = ['Patient', 'Encounter', 'Observation', 'Condition', 'MedicationRequest', 'DiagnosticReport', 'Practitioner', 'Organization', 'Specimen']
const WRITABLE = new Set(['Patient', 'Encounter'])

const STATE_LABEL: Record<string, { text: string; color: string }> = {
  disabled: { text: 'Off', color: 'var(--text-muted)' },
  sandbox: { text: 'Sandbox (mock data)', color: '#2563eb' },
  needs_credentials: { text: 'Needs credentials', color: '#d97706' },
  live_spec_pending: { text: 'Waiting for authority spec', color: '#d97706' },
  ready: { text: 'Live', color: '#16a34a' },
}

const card = 'rounded-2xl p-5 space-y-4'
const cardStyle = { background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }
const inp = 'w-full rounded-xl px-3 py-2 text-sm outline-none'
const inpStyle = { background: 'var(--bg-elevated)', border: '1px solid var(--border-edge)', color: 'var(--text-primary)' }
const btn = 'rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50'
const primary = { background: 'var(--brand-orange)', color: '#fff' }
const secondary = { background: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-edge)' }

function Badge({ state }: { state: string }) {
  const s = STATE_LABEL[state] ?? { text: state, color: 'var(--text-muted)' }
  return <span className="rounded-full px-2.5 py-0.5 text-xs font-semibold" style={{ color: s.color, border: `1px solid ${s.color}` }}>{s.text}</span>
}

async function call(url: string, init?: RequestInit) {
  const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } })
  const data = await res.json().catch(() => ({}))
  const err = typeof data.error === 'string' ? data.error : data.error ? 'Please check the form' : null
  return { ok: res.ok, data, error: res.ok ? null : err ?? `Request failed (${res.status})` }
}

function ConnectionCard({ system, instanceKey, descriptor, existing, onSaved }: {
  system: string; instanceKey: string; descriptor: Descriptor; existing?: Connection; onSaved: () => void
}) {
  const [mode, setMode] = useState<Connection['mode']>(existing?.mode ?? 'disabled')
  const [config, setConfig] = useState<Record<string, string>>(existing?.config ?? {})
  const [secrets, setSecrets] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  async function save() {
    setBusy(true); setMsg(null)
    const r = await call('/api/hospital/admin/integrations/connections', {
      method: 'PUT',
      body: JSON.stringify({ system, instanceKey, mode, config, secrets, displayName: system === 'insurer' ? config.insurer_code : undefined }),
    })
    setBusy(false)
    setMsg(r.ok ? 'Saved.' : r.error)
    if (r.ok) { setSecrets({}); onSaved() }
  }
  async function test() {
    setBusy(true); setMsg(null)
    const r = await call('/api/hospital/admin/integrations/connections/test', { method: 'POST', body: JSON.stringify({ system, instanceKey }) })
    setBusy(false)
    setMsg(r.ok ? `${r.data.ok ? '✓' : '✗'} ${r.data.detail}` : r.error)
    onSaved()
  }

  return (
    <section className={card} style={cardStyle} aria-labelledby={`h-${system}-${instanceKey}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 id={`h-${system}-${instanceKey}`} className="font-semibold">{system === 'insurer' ? `Insurer: ${existing?.displayName ?? instanceKey}` : descriptor.name}</h3>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{descriptor.authority} · {descriptor.standard}</p>
        </div>
        <Badge state={existing?.state ?? 'disabled'} />
      </div>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Mode">
        {(['disabled', 'sandbox', 'live'] as const).map((m) => (
          <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className="rounded-xl px-3 py-1.5 text-xs font-semibold"
            style={mode === m ? primary : secondary}>{m === 'disabled' ? 'Off' : m === 'sandbox' ? 'Sandbox' : 'Live'}</button>
        ))}
      </div>
      {mode === 'live' && descriptor.liveTransport === 'spec_pending' && (
        <p className="text-xs" style={{ color: '#d97706' }}>Live needs the interface specification that comes with the agreement. You can store credentials now; nothing is sent until the integration is completed.</p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {descriptor.configFields.map((f) => (
          <label key={f.key} className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
            <span>{f.label}{f.required ? ' *' : ''}</span>
            <input className={inp} style={inpStyle} value={config[f.key] ?? ''} onChange={(e) => setConfig({ ...config, [f.key]: e.target.value })}
              disabled={system === 'insurer' && f.key === 'insurer_code' && !!existing} />
            {f.help && <span className="block" style={{ color: 'var(--text-muted)' }}>{f.help}</span>}
          </label>
        ))}
        {descriptor.secretFields.map((f) => (
          <label key={f.key} className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
            <span>{f.label}{f.required ? ' *' : ''} <span style={{ color: 'var(--text-muted)' }}>(encrypted)</span></span>
            <input type="password" autoComplete="new-password" className={inp} style={inpStyle} value={secrets[f.key] ?? ''}
              placeholder={existing?.secretFieldsSet.includes(f.key) ? 'Stored — leave blank to keep' : ''}
              onChange={(e) => setSecrets({ ...secrets, [f.key]: e.target.value })} />
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btn} style={primary} disabled={busy} onClick={save}>Save</button>
        <button type="button" className={btn} style={secondary} disabled={busy || !existing} onClick={test}>Test connection</button>
        {existing?.lastTestAt && (
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Last test {new Date(existing.lastTestAt).toLocaleString()}: {existing.lastTestStatus} — {existing.lastTestDetail}
          </span>
        )}
      </div>
      {msg && <p role="status" className="text-sm" style={{ color: 'var(--text-secondary)' }}>{msg}</p>}
    </section>
  )
}

function Dhis2Panel({ onDone }: { onDone: () => void }) {
  const now = new Date()
  const last = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  const [period, setPeriod] = useState(`${last.getFullYear()}${String(last.getMonth() + 1).padStart(2, '0')}`)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Record<string, unknown> | null>(null)
  const [mapText, setMapText] = useState('')
  const [mapMsg, setMapMsg] = useState<string | null>(null)

  useEffect(() => {
    call('/api/hospital/admin/integrations/dhis2/mappings').then((r) => {
      if (!r.ok) return
      const own = (r.data.mappings as Array<Record<string, string | null>>).filter((m) => m.tenant_id)
      setMapText(own.map((m) => [m.category_key, m.age_band, m.sex, m.data_element, m.category_option_combo ?? '', m.attribute_option_combo ?? ''].join(',')).join('\n'))
    })
  }, [])

  async function push(dryRun: boolean) {
    if (!dryRun && !confirm(`Send HMIS 105 for ${period} to DHIS2?`)) return
    setBusy(true)
    const r = await call('/api/hospital/admin/integrations/dhis2/push', { method: 'POST', body: JSON.stringify({ period, dryRun }) })
    setBusy(false)
    setResult(r.ok || r.data?.result || r.data?.unmapped ? r.data : { error: r.error })
    onDone()
  }

  async function saveMappings() {
    setMapMsg(null)
    const mappings = mapText.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const [categoryKey, ageBand, sex, dataElement, coc, aoc] = l.split(',').map((x) => x.trim())
      return { categoryKey, ageBand, sex, dataElement, categoryOptionCombo: coc || null, attributeOptionCombo: aoc || null }
    })
    const r = await call('/api/hospital/admin/integrations/dhis2/mappings', { method: 'PUT', body: JSON.stringify({ mappings }) })
    setMapMsg(r.ok ? `Saved ${r.data.saved} mapping(s).` : r.error)
  }

  return (
    <section className={card} style={cardStyle} aria-labelledby="h-hmis">
      <h3 id="h-hmis" className="font-semibold">HMIS 105 → DHIS2</h3>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
          <span>Period (YYYYMM)</span>
          <input className={inp} style={{ ...inpStyle, width: 120 }} value={period} onChange={(e) => setPeriod(e.target.value)} inputMode="numeric" />
        </label>
        <button type="button" className={btn} style={secondary} disabled={busy} onClick={() => push(true)}>Validate (dry run)</button>
        <button type="button" className={btn} style={primary} disabled={busy} onClick={() => push(false)}>Send</button>
      </div>
      {result && (
        <pre className="text-xs overflow-auto rounded-xl p-3 max-h-64" style={{ background: 'var(--bg-elevated)' }}>{JSON.stringify(result, null, 2)}</pre>
      )}
      <details>
        <summary className="text-sm cursor-pointer">Mappings (one per line: line_key,age_band,sex,dataElement,categoryOptionCombo,attributeOptionCombo)</summary>
        <p className="text-xs mt-2" style={{ color: 'var(--text-muted)' }}>
          Age band: 0_28d, 29d_4y, 5_59y, 60y or * ; sex: M, F or *. Use *,* for a line DHIS2 only takes as a total. The uids come from your eHMIS HMIS 105 data set.
        </p>
        <textarea className={`${inp} mt-2 font-mono`} style={{ ...inpStyle, minHeight: 160 }} value={mapText} onChange={(e) => setMapText(e.target.value)}
          aria-label="HMIS 105 mappings" placeholder="malaria_confirmed,5_59y,M,AbCdEfGhIjK,LmNoPqRsTuV" />
        <div className="flex items-center gap-2 mt-2">
          <button type="button" className={btn} style={secondary} onClick={saveMappings}>Save mappings</button>
          {mapMsg && <span role="status" className="text-sm">{mapMsg}</span>}
        </div>
      </details>
    </section>
  )
}

function ClientsPanel({ clients, tokenSigningConfigured, onChange }: { clients: Client[]; tokenSigningConfigured: boolean; onChange: () => void }) {
  const [name, setName] = useState('')
  const [kind, setKind] = useState('ugandaemr')
  const [read, setRead] = useState<Set<string>>(new Set(['Patient', 'Encounter', 'Observation', 'Condition']))
  const [write, setWrite] = useState<Set<string>>(new Set())
  const [shareNin, setShareNin] = useState(false)
  const [issued, setIssued] = useState<{ clientId: string; secret: string } | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  function toggle(set: Set<string>, setter: (s: Set<string>) => void, v: string) {
    const next = new Set(set)
    if (next.has(v)) next.delete(v)
    else next.add(v)
    setter(next)
  }

  async function create(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    const scopes = [...[...read].map((r) => `system/${r}.read`), ...[...write].map((r) => `system/${r}.write`)]
    const r = await call('/api/hospital/admin/integrations/clients', { method: 'POST', body: JSON.stringify({ name, partnerKind: kind, scopes, shareNationalId: shareNin }) })
    if (!r.ok) { setMsg(r.error); return }
    setIssued({ clientId: r.data.client.client_id, secret: r.data.clientSecret })
    setName('')
    onChange()
  }

  async function revoke(id: string) {
    if (!confirm('Revoke this client? The partner system stops working at once.')) return
    const r = await call(`/api/hospital/admin/integrations/clients/${id}`, { method: 'DELETE' })
    setMsg(r.ok ? 'Revoked.' : r.error)
    onChange()
  }

  return (
    <section className={card} style={cardStyle} aria-labelledby="h-clients">
      <div>
        <h3 id="h-clients" className="font-semibold">FHIR partner access (UgandaEMR, OpenMRS, insurers)</h3>
        <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
          Base URL <code>https://synapseos.tech/fhir</code> · token endpoint <code>/fhir/auth/token</code> (client_credentials) or HTTP Basic with the client id and secret.
        </p>
        {!tokenSigningConfigured && <p className="text-xs mt-1" style={{ color: '#d97706' }}>Bearer tokens are off until INTEROP_TOKEN_SECRET is set on the server; HTTP Basic still works.</p>}
      </div>
      {issued && (
        <div role="alert" className="rounded-xl p-3 text-sm space-y-1" style={{ background: 'rgba(22,163,74,0.08)', border: '1px solid #16a34a' }}>
          <p className="font-semibold">Copy the secret now — it is not shown again.</p>
          <p>Client id: <code>{issued.clientId}</code></p>
          <p>Secret: <code className="break-all">{issued.secret}</code></p>
          <button type="button" className="text-xs underline" onClick={() => setIssued(null)}>I have saved it</button>
        </div>
      )}
      <form onSubmit={create} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
            <span>Name</span>
            <input className={inp} style={inpStyle} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} placeholder="UgandaEMR at ART clinic" />
          </label>
          <label className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
            <span>Partner system</span>
            <select className={inp} style={inpStyle} value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="ugandaemr">UgandaEMR</option><option value="openmrs">OpenMRS</option><option value="insurer">Insurer</option>
              <option value="lab">Laboratory</option><option value="dhis2">DHIS2 tracker</option><option value="other">Other</option>
            </select>
          </label>
        </div>
        <fieldset className="text-xs">
          <legend className="mb-1" style={{ color: 'var(--text-secondary)' }}>Access</legend>
          <div className="grid gap-1 sm:grid-cols-3">
            {RESOURCES.map((r) => (
              <div key={r} className="flex items-center gap-3">
                <label className="flex items-center gap-1"><input type="checkbox" checked={read.has(r)} onChange={() => toggle(read, setRead, r)} /> Read {r}</label>
                {WRITABLE.has(r) && <label className="flex items-center gap-1"><input type="checkbox" checked={write.has(r)} onChange={() => toggle(write, setWrite, r)} /> Import</label>}
              </div>
            ))}
          </div>
          <label className="flex items-center gap-1 mt-2"><input type="checkbox" checked={shareNin} onChange={(e) => setShareNin(e.target.checked)} /> Share and search by National ID (NIN)</label>
        </fieldset>
        <button type="submit" className={btn} style={primary}>Issue credentials</button>
        {msg && <span role="status" className="ml-2 text-sm">{msg}</span>}
      </form>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead><tr className="text-left" style={{ color: 'var(--text-muted)' }}><th className="py-1">Name</th><th>Client id</th><th>Scopes</th><th>Last used</th><th>Status</th><th /></tr></thead>
          <tbody>
            {clients.map((c) => (
              <tr key={c.id} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <td className="py-1.5">{c.name}<br /><span style={{ color: 'var(--text-muted)' }}>{c.partner_kind}</span></td>
                <td><code>{c.client_id}</code><br /><span style={{ color: 'var(--text-muted)' }}>secret …{c.secret_hint}</span></td>
                <td>{c.scopes.join(' ')}{c.share_national_id ? ' · NIN' : ''}</td>
                <td>{c.last_used_at ? new Date(c.last_used_at).toLocaleString() : '—'}</td>
                <td>{c.revoked_at ? 'Revoked' : c.is_active ? 'Active' : 'Off'}</td>
                <td>{!c.revoked_at && <button type="button" className="underline" onClick={() => revoke(c.id)}>Revoke</button>}</td>
              </tr>
            ))}
            {!clients.length && <tr><td colSpan={6} className="py-2" style={{ color: 'var(--text-muted)' }}>No partner clients yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  )
}

export default function IntegrationsPage() {
  const [data, setData] = useState<Overview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [newInsurer, setNewInsurer] = useState('')

  const load = useCallback(() => {
    call('/api/hospital/admin/integrations').then((r) => (r.ok ? setData(r.data as Overview) : setError(r.error)))
  }, [])
  useEffect(load, [load])

  const insurers = useMemo(() => (data?.connections ?? []).filter((c) => c.system === 'insurer'), [data])
  const find = (system: string, key = 'default') => data?.connections.find((c) => c.system === system && c.instanceKey === key)

  if (error) return <p role="alert" className="text-sm">{error}</p>
  if (!data) return <p className="text-sm" style={{ color: 'var(--text-muted)' }}>Loading…</p>

  async function resolveReview(id: string, decision: 'reject' | 'dismiss') {
    await call(`/api/hospital/admin/integrations/reviews/${id}`, { method: 'POST', body: JSON.stringify({ decision }) })
    load()
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold">Integrations</h1>
        <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>
          Connect this facility to UgandaEMR/OpenMRS (FHIR), DHIS2 eHMIS, CPHL, NIRA, insurers and URA EFRIS. Sandbox mode uses mock answers and sends nothing.
        </p>
        {!data.server.secretsKeyConfigured && (
          <p role="alert" className="text-xs mt-2" style={{ color: '#d97706' }}>The server has no INTEROP_SECRETS_KEY, so passwords and tokens cannot be stored yet. Sandbox mode still works.</p>
        )}
      </div>

      <ClientsPanel clients={data.clients} tokenSigningConfigured={data.server.tokenSigningConfigured} onChange={load} />

      {SYSTEM_ORDER.map((s) => (
        <div key={s} className="space-y-3">
          <ConnectionCard key={`${s}-${find(s)?.id ?? 'new'}`} system={s} instanceKey="default" descriptor={data.descriptors[s]!} existing={find(s)} onSaved={load} />
          {s === 'dhis2' && <Dhis2Panel onDone={load} />}
        </div>
      ))}

      <section className="space-y-3" aria-labelledby="h-insurers">
        <h2 id="h-insurers" className="text-lg font-semibold">Insurers</h2>
        {insurers.map((c) => (
          <ConnectionCard key={c.id} system="insurer" instanceKey={c.instanceKey} descriptor={data.descriptors.insurer!} existing={c} onSaved={load} />
        ))}
        <div className="flex items-end gap-2">
          <label className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
            <span>Add insurer (short code)</span>
            <input className={inp} style={{ ...inpStyle, width: 200 }} value={newInsurer} onChange={(e) => setNewInsurer(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))} placeholder="e.g. jubilee" />
          </label>
        </div>
        {newInsurer && !insurers.some((c) => c.instanceKey === newInsurer) && (
          <ConnectionCard key={`new-${newInsurer}`} system="insurer" instanceKey={newInsurer} descriptor={data.descriptors.insurer!} onSaved={() => { setNewInsurer(''); load() }} />
        )}
      </section>

      <section className={card} style={cardStyle} aria-labelledby="h-reviews">
        <h3 id="h-reviews" className="font-semibold">Imports waiting for duplicate review ({data.reviews.length})</h3>
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>A partner sent a patient who may already be registered here. Check the register; reject to keep it out, or dismiss once you have fixed the local record so the next resend is matched again.</p>
        {data.reviews.map((r) => (
          <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 text-sm border-t pt-2" style={{ borderColor: 'var(--border-subtle)' }}>
            <span>{r.resource_type} · {r.candidate_count} possible match(es) · {new Date(r.created_at).toLocaleString()}</span>
            <span className="flex gap-2">
              <button type="button" className="underline text-xs" onClick={() => resolveReview(r.id, 'reject')}>Reject</button>
              <button type="button" className="underline text-xs" onClick={() => resolveReview(r.id, 'dismiss')}>Dismiss</button>
            </span>
          </div>
        ))}
      </section>

      <section className={card} style={cardStyle} aria-labelledby="h-log">
        <h3 id="h-log" className="font-semibold">Exchange log</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead><tr className="text-left" style={{ color: 'var(--text-muted)' }}><th className="py-1">When</th><th>Direction</th><th>System</th><th>Operation</th><th>Records</th><th>Outcome</th></tr></thead>
            <tbody>
              {data.log.map((l) => (
                <tr key={l.id} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  <td className="py-1">{new Date(l.created_at).toLocaleString()}</td>
                  <td>{l.direction}</td><td>{l.system}</td><td>{l.operation}</td><td>{l.record_count}</td>
                  <td>{l.outcome}{l.http_status ? ` ${l.http_status}` : ''}{l.error_code ? ` · ${l.error_code}` : ''}</td>
                </tr>
              ))}
              {!data.log.length && <tr><td colSpan={6} className="py-2" style={{ color: 'var(--text-muted)' }}>Nothing exchanged yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
