import Link from 'next/link'
import { supabaseAdmin } from '@synapse/db/admin'
import { AI_SWITCHES, AI_SWITCH_PREFIX } from '@/lib/ai/gateway/switches'
import { ControlButton } from '../../_components/control-button'
import { formatDateTime } from '../../_lib/platform-data'
import { setAiSwitch } from '../../ai/actions'
import { setHospitalModule, signOutFacilityStaff } from './control-actions'

const DAYS = 30

type Usage = { label: string; value: number | null }

async function count(table: string, tenantId: string, since?: string, extra?: (q: any) => any): Promise<number | null> { // eslint-disable-line @typescript-eslint/no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let q = (supabaseAdmin as any).from(table).select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId)
  if (since) q = q.gte('created_at', since)
  if (extra) q = extra(q)
  const { count: n, error } = await q
  return error ? null : (n ?? 0)
}

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
      <h2 className="text-sm font-semibold text-white">{title}</h2>
      {note ? <p className="mt-1 text-xs text-slate-500">{note}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  )
}

/**
 * Everything the platform can do to one facility that changes what its staff
 * experience: usage, signing everyone out, AI switches and hospital modules.
 * Suspend/archive/delete stay in the lifecycle panel above.
 */
export async function FacilityControl({
  tenantId,
  isHospital,
  canManage,
  canRevokeSessions,
  canSwitchAi,
}: {
  tenantId: string
  isHospital: boolean
  canManage: boolean
  canRevokeSessions: boolean
  canSwitchAi: boolean
}) {
  const since = new Date(Date.now() - DAYS * 86_400_000).toISOString()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const [patients, encounters, labOrders, aiCalls, aiFailed, staff, switches, modules, registry] = await Promise.all([
    count('patients', tenantId, since),
    count('encounters', tenantId, since),
    count('lab_orders', tenantId, since),
    count('ai_call_logs', tenantId, since),
    count('ai_call_logs', tenantId, since, (q) => q.eq('success', false)),
    count('profiles', tenantId),
    db.from('feature_flags').select('feature_key, notes, enabled_at').eq('tenant_id', tenantId).like('feature_key', `${AI_SWITCH_PREFIX}%`).eq('is_enabled', false),
    isHospital ? db.from('hospital_modules').select('module_key, is_active, activated_at').eq('hospital_id', tenantId) : Promise.resolve({ data: [] }),
    isHospital ? db.from('platform_billing_config').select('value').eq('key', 'hospital_module_registry').maybeSingle() : Promise.resolve({ data: null }),
  ])

  const usage: Usage[] = [
    { label: `New patients (${DAYS} days)`, value: patients },
    { label: `Encounters (${DAYS} days)`, value: encounters },
    { label: `Lab orders (${DAYS} days)`, value: labOrders },
    { label: `AI calls (${DAYS} days)`, value: aiCalls },
    { label: 'Failed AI calls', value: aiFailed },
    { label: 'Staff accounts', value: staff },
  ]
  const offRows = new Map(((switches.data ?? []) as Array<{ feature_key: string; notes: string | null; enabled_at: string | null }>).map((r) => [r.feature_key.slice(AI_SWITCH_PREFIX.length), r]))
  const moduleState = new Map(((modules.data ?? []) as Array<{ module_key: string; is_active: boolean }>).map((m) => [m.module_key, m.is_active]))
  const registryList = (Array.isArray(registry.data?.value) ? (registry.data.value as Array<{ key: string; label?: string }>) : []).filter(
    (m) => m.key !== 'platform' && m.key !== 'core',
  )

  return (
    <div className="space-y-5">
      <Section title="Usage" note="Counted live from this facility's records.">
        <dl className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
          {usage.map((u) => (
            <div key={u.label}>
              <dt className="text-xs text-slate-500">{u.label}</dt>
              <dd className="mt-1 text-lg font-semibold text-white">{u.value === null ? '—' : u.value.toLocaleString()}</dd>
            </div>
          ))}
        </dl>
      </Section>

      {canRevokeSessions ? (
        <Section title="Staff access" note="Ends every staff session at this facility on every device. They sign in again with their own password and authenticator.">
          <ControlButton
            action={signOutFacilityStaff}
            fields={{ tenant_id: tenantId }}
            label="Sign out all staff"
            tone="danger"
            confirmText="Sign every staff member of this facility out now?"
            reasonPrompt="Why sign everyone out? (recorded in the audit log)"
          />
          <p className="mt-2 text-xs text-slate-500">
            To reset one person, open them under <Link href="/platform/users" className="text-[#F97316] hover:underline">Users</Link>.
          </p>
        </Section>
      ) : null}

      <Section title="AI for this facility" note="Platform-wide switches on AI control override these.">
        <ul className="divide-y divide-slate-800">
          {AI_SWITCHES.map((s) => {
            const off = offRows.get(s.key)
            return (
              <li key={s.key} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <div>
                  <p className="text-sm text-slate-200">{s.label}</p>
                  {off ? (
                    <p className="text-xs text-slate-500">
                      Off since {formatDateTime(off.enabled_at)}
                      {off.notes ? ` · “${off.notes}”` : ''}
                    </p>
                  ) : null}
                </div>
                <div className="flex items-center gap-3">
                  <span className={`rounded px-2 py-0.5 text-xs font-semibold ${off ? 'bg-red-500/15 text-red-300' : 'bg-emerald-500/15 text-emerald-300'}`}>{off ? 'OFF' : 'ON'}</span>
                  {canSwitchAi ? (
                    off ? (
                      <ControlButton action={setAiSwitch} fields={{ switch: s.key, state: 'on', tenant_id: tenantId }} label="Turn on" tone="good" />
                    ) : (
                      <ControlButton
                        action={setAiSwitch}
                        fields={{ switch: s.key, state: 'off', tenant_id: tenantId }}
                        label="Switch off"
                        tone="danger"
                        reasonPrompt={`Why switch off “${s.label}” for this facility?`}
                      />
                    )
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
      </Section>

      {isHospital ? (
        <Section title="Hospital modules" note="What the hospital's staff can open. Turning a module off takes effect within a minute; on is immediate.">
          {registryList.length === 0 ? (
            <p className="text-sm text-slate-500">The module registry is not configured.</p>
          ) : (
            <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
              {registryList.map((m) => {
                const active = moduleState.get(m.key) === true
                return (
                  <li key={m.key} className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 px-3 py-2">
                    <span className="text-sm text-slate-200">{m.label ?? m.key}</span>
                    {canManage ? (
                      active ? (
                        <ControlButton
                          action={setHospitalModule}
                          fields={{ tenant_id: tenantId, module_key: m.key, active: 'false' }}
                          label="On · turn off"
                          tone="good"
                          reasonPrompt={`Why turn off ${m.label ?? m.key} for this hospital?`}
                        />
                      ) : (
                        <ControlButton action={setHospitalModule} fields={{ tenant_id: tenantId, module_key: m.key, active: 'true' }} label="Off · turn on" />
                      )
                    ) : (
                      <span className={active ? 'text-xs text-emerald-300' : 'text-xs text-slate-500'}>{active ? 'On' : 'Off'}</span>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </Section>
      ) : null}
    </div>
  )
}
