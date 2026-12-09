export const dynamic = "force-dynamic"

import { supabaseAdmin } from "@synapse/db/admin"
import { requirePlatformPage } from "../../../lib/platform/auth"
import { roleHasCapability } from "../../../lib/platform/rbac"
import { PlatformPageHeader } from "../_components/platform-page-header"
import { formatDateTime } from "../_lib/platform-data"
import { openIncident, updateIncident } from "./actions"
import { OpenIncidentForm, UpdateIncidentForm } from "./incident-forms"
import { incidentDuration, type IncidentUpdate } from "./incident-model"

type IncidentRow = {
  id: string
  title: string | null
  service: string | null
  severity: string
  status: string
  impact: string | null
  started_at: string | null
  resolved_at: string | null
  root_cause: string | null
  updates: IncidentUpdate[] | null
}

const SEVERITY_TONE: Record<string, string> = {
  SEV1: "bg-red-500/20 text-red-200",
  SEV2: "bg-orange-500/20 text-orange-200",
  SEV3: "bg-amber-500/15 text-amber-200",
  SEV4: "bg-slate-700 text-slate-300",
}

function Incident({ incident, canManage }: { incident: IncidentRow; canManage: boolean }) {
  const timeline = (Array.isArray(incident.updates) ? incident.updates : []).slice().reverse()
  const open = incident.status !== "RESOLVED"
  return (
    <li className="rounded-xl border border-subtle bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-primary-color">{incident.title ?? incident.service}</p>
          <p className="mt-1 text-xs text-muted-color">
            {incident.service} · started {formatDateTime(incident.started_at)} · {incidentDuration(incident.started_at, incident.resolved_at)}
            {incident.resolved_at ? ` · resolved ${formatDateTime(incident.resolved_at)}` : ""}
          </p>
        </div>
        <div className="flex gap-2">
          <span className={`rounded px-2 py-0.5 text-xs font-semibold ${SEVERITY_TONE[incident.severity] ?? ""}`}>{incident.severity}</span>
          <span className={`rounded px-2 py-0.5 text-xs font-semibold ${open ? "bg-red-500/10 text-red-200" : "bg-emerald-500/15 text-emerald-300"}`}>{incident.status}</span>
        </div>
      </div>
      {incident.impact ? <p className="mt-2 text-sm text-slate-300">{incident.impact}</p> : null}
      {incident.root_cause ? <p className="mt-2 text-sm text-emerald-200">Root cause: {incident.root_cause}</p> : null}
      {timeline.length ? (
        <ol className="mt-3 space-y-1 border-l border-slate-700 pl-3">
          {timeline.slice(0, 8).map((u, i) => (
            <li key={`${u.at}-${i}`} className="text-xs text-slate-400">
              <span className="font-mono text-slate-300">{u.status}</span> · {formatDateTime(u.at)}
              {u.by ? ` · ${u.by}` : ""} — {u.note}
            </li>
          ))}
        </ol>
      ) : null}
      {open && canManage ? <UpdateIncidentForm id={incident.id} current={incident.status} action={updateIncident} /> : null}
    </li>
  )
}

export default async function IncidentsPage() {
  const actor = await requirePlatformPage("/platform/incidents")
  const canManage = roleHasCapability(actor.platformRole, "incident.manage")
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabaseAdmin as any)
    .from("platform_incidents")
    .select("id, title, service, severity, status, impact, started_at, resolved_at, root_cause, updates")
    .order("started_at", { ascending: false })
    .limit(60)
  const incidents = (data ?? []) as IncidentRow[]
  const open = incidents.filter((i) => i.status !== "RESOLVED")
  const resolved = incidents.filter((i) => i.status === "RESOLVED")

  return (
    <div className="space-y-6">
      <PlatformPageHeader
        eyebrow="Incidents"
        title={open.length ? `${open.length} open incident${open.length === 1 ? "" : "s"}` : "No open incidents"}
        description="Open an incident when something is broken for facilities, post updates as you work, and resolve it with the root cause. Every step is in the audit log."
      />

      {error ? <p className="text-sm text-red-300">Incidents could not be loaded: {String(error.message ?? "")}</p> : null}

      {canManage ? (
        <section className="rounded-xl border border-subtle bg-surface p-4">
          <h2 className="mb-3 text-sm font-semibold text-primary-color">Open an incident</h2>
          <OpenIncidentForm action={openIncident} />
        </section>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-primary-color">Open</h2>
        {open.length === 0 ? (
          <p className="rounded-xl border border-subtle bg-surface p-4 text-sm text-muted-color">Nothing open.</p>
        ) : (
          <ul className="space-y-3">{open.map((i) => <Incident key={i.id} incident={i} canManage={canManage} />)}</ul>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-primary-color">Resolved</h2>
        {resolved.length === 0 ? (
          <p className="text-sm text-muted-color">No resolved incidents yet.</p>
        ) : (
          <ul className="space-y-3">{resolved.slice(0, 30).map((i) => <Incident key={i.id} incident={i} canManage={false} />)}</ul>
        )}
      </section>
    </div>
  )
}
