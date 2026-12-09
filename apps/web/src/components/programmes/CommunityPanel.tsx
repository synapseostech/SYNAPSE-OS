'use client'

import { useCallback, useEffect, useState } from 'react'
import { PatientSearch } from '../hospital-dept/PatientSearch'
import type { SelectedPatient } from '../../hooks/usePatientContext'
import { OUTCOME_LABEL, REASON_LABEL, TRACING_OUTCOMES, TRACING_REASONS, VISIT_TYPES } from '../../lib/programmes/community'
import { api, Badge, buttonClass, compact, Field, inputClass, Notice, quietButtonClass, today } from './ui'

type Chw = { id: string; chw_code: string; full_name: string; phone: string; coverage_area: string | null; is_active: boolean }
type Task = {
  id: string
  patient_id: string
  reason: keyof typeof REASON_LABEL
  chw_id: string | null
  status: string
  due_on: string | null
  note: string | null
  attempts: number
  last_attempt_on: string | null
  outcome: keyof typeof OUTCOME_LABEL | null
  created_at: string
  patients: { full_name: string | null; mrn: string | null; phone: string | null; village: string | null; district: string | null } | null
}
type Visit = { id: string; chw_id: string; visit_date: string; visit_type: string; outcome: string; findings: string | null; patients: { full_name: string | null } | null }
type Suggestion = { patientId: string; name: string | null; mrn: string | null; artNumber: string | null; missedOn: string; daysLate: number; reason: 'missed_art_appointment' | 'art_interruption' }

const VISIT_LABEL: Record<(typeof VISIT_TYPES)[number], string> = {
  household: 'Household visit', art_tracing: 'ART tracing', tb_contact: 'TB contact', mental_health: 'Mental-health check',
  follow_up: 'Follow-up', anc: 'Antenatal', immunization: 'Immunisation', screening: 'Screening', referral_follow_up: 'Referral follow-up', other: 'Other',
}

export function CommunityPanel() {
  const [chws, setChws] = useState<Chw[]>([])
  const [tasks, setTasks] = useState<Task[]>([])
  const [visits, setVisits] = useState<Visit[]>([])
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [open, setOpen] = useState<{ id: string; mode: 'visit' | 'outcome' } | null>(null)
  const [adding, setAdding] = useState<'task' | 'chw' | null>(null)

  const load = useCallback(async () => {
    const r = await api<{ chws: Chw[]; tasks: Task[]; visits: Visit[]; suggestions: Suggestion[] }>('/api/programmes/community')
    if (!r.ok) return setError(r.error)
    setError(null)
    setChws(r.data.chws)
    setTasks(r.data.tasks)
    setVisits(r.data.visits)
    setSuggestions(r.data.suggestions)
  }, [])
  useEffect(() => { void load() }, [load])

  const active = chws.filter((c) => c.is_active)
  const chwName = (id: string | null) => chws.find((c) => c.id === id)?.full_name ?? null

  async function trace(s: Suggestion) {
    const r = await api('/api/programmes/community/tracing', {
      method: 'POST',
      body: { patientId: s.patientId, reason: s.reason, note: `Missed ART appointment of ${s.missedOn} (${s.daysLate} days late).` },
    })
    setNotice(r.ok ? `Tracing opened for ${s.name ?? 'the client'}.` : r.error)
    await load()
  }

  async function assign(taskId: string, chwId: string) {
    const r = await api(`/api/programmes/community/tracing/${taskId}`, { method: 'PATCH', body: { kind: 'assign', chwId } })
    if (!r.ok) setNotice(r.error)
    await load()
  }

  async function toggleChw(c: Chw) {
    if (c.is_active && !window.confirm(`Deactivate ${c.full_name}? Their visits stay on record.`)) return
    const r = await api(`/api/programmes/community/chws/${c.id}`, { method: 'PATCH', body: { isActive: !c.is_active } })
    if (!r.ok) setNotice(r.error)
    await load()
  }

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl">Community health</h1>
          <p className="mt-1 text-sm text-muted-color">Community health workers, household visits, and tracing clients back to care.</p>
        </div>
        <div className="flex gap-2">
          <button type="button" className={quietButtonClass} onClick={() => setAdding(adding === 'chw' ? null : 'chw')}>Add CHW</button>
          <button type="button" className={buttonClass} onClick={() => setAdding(adding === 'task' ? null : 'task')}>New tracing task</button>
        </div>
      </div>
      <Notice text={error} error />
      <Notice text={notice} />

      {adding === 'chw' ? <ChwForm onDone={async () => { setAdding(null); await load() }} /> : null}
      {adding === 'task' ? <TaskForm chws={active} onDone={async () => { setAdding(null); await load() }} /> : null}

      {suggestions.length > 0 ? (
        <section aria-labelledby="missed" className="mt-6">
          <h2 id="missed" className="text-sm font-semibold uppercase text-muted-color">Missed ART appointments without tracing <Badge tone="warn">{suggestions.length}</Badge></h2>
          <ul className="mt-2 divide-y divide-subtle rounded-xl border border-subtle">
            {suggestions.map((s) => (
              <li key={s.patientId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
                <span>
                  {s.name ?? 'Client'} <span className="text-xs text-muted-color">{s.artNumber ? `ART ${s.artNumber}` : s.mrn ?? ''}</span>
                  <span className="block text-xs text-muted-color">Due {s.missedOn} · {s.daysLate} days late</span>
                </span>
                <button type="button" className={quietButtonClass} onClick={() => trace(s)}>Start tracing</button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="tasks" className="mt-6">
        <h2 id="tasks" className="text-sm font-semibold uppercase text-muted-color">Tracing in progress ({tasks.length})</h2>
        <ul className="mt-2 divide-y divide-subtle rounded-xl border border-subtle">
          {tasks.map((t) => (
            <li key={t.id} className="px-4 py-3 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-medium">{t.patients?.full_name ?? 'Client'} <span className="text-xs text-muted-color">{t.patients?.mrn ?? ''}</span></p>
                  <p className="text-xs text-muted-color">
                    {REASON_LABEL[t.reason]} · {t.attempts} attempt{t.attempts === 1 ? '' : 's'}{t.last_attempt_on ? ` (last ${t.last_attempt_on})` : ''}
                    {t.outcome ? ` · ${OUTCOME_LABEL[t.outcome]}` : ''}
                  </p>
                  <p className="text-xs text-muted-color">
                    {[t.patients?.phone ? `Phone ${t.patients.phone}` : null, t.patients?.village, t.patients?.district].filter(Boolean).join(' · ') || 'No phone or address on file'}
                  </p>
                  {t.note ? <p className="mt-1 text-xs">{t.note}</p> : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select aria-label="Assign to CHW" className="rounded-lg border border-subtle bg-surface px-2 py-1 text-xs" value={t.chw_id ?? ''} onChange={(e) => e.target.value && assign(t.id, e.target.value)}>
                    <option value="">{t.chw_id ? chwName(t.chw_id) ?? 'Assigned' : 'Assign to…'}</option>
                    {active.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}
                  </select>
                  <button type="button" className={quietButtonClass} onClick={() => setOpen(open?.id === t.id && open.mode === 'visit' ? null : { id: t.id, mode: 'visit' })}>Log visit</button>
                  <button type="button" className={quietButtonClass} onClick={() => setOpen(open?.id === t.id && open.mode === 'outcome' ? null : { id: t.id, mode: 'outcome' })}>Outcome</button>
                </div>
              </div>
              {open?.id === t.id && open.mode === 'visit' ? (
                <VisitForm chws={active} task={t} onDone={async () => { setOpen(null); await load() }} />
              ) : null}
              {open?.id === t.id && open.mode === 'outcome' ? <OutcomeForm task={t} onDone={async () => { setOpen(null); await load() }} /> : null}
            </li>
          ))}
          {tasks.length === 0 && !error ? <li className="px-4 py-6 text-center text-sm text-muted-color">Nobody is being traced.</li> : null}
        </ul>
      </section>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <section aria-labelledby="team">
          <h2 id="team" className="text-sm font-semibold uppercase text-muted-color">Community health workers</h2>
          <ul className="mt-2 divide-y divide-subtle rounded-xl border border-subtle">
            {chws.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-2 px-4 py-2 text-sm">
                <span className={c.is_active ? '' : 'opacity-60'}>
                  {c.full_name} <span className="text-xs text-muted-color">{c.chw_code}</span>
                  <span className="block text-xs text-muted-color">{c.phone}{c.coverage_area ? ` · ${c.coverage_area}` : ''}</span>
                </span>
                <button type="button" className={quietButtonClass} onClick={() => toggleChw(c)}>{c.is_active ? 'Deactivate' : 'Reactivate'}</button>
              </li>
            ))}
            {chws.length === 0 && !error ? <li className="px-4 py-6 text-center text-sm text-muted-color">Add your first CHW to assign tracing.</li> : null}
          </ul>
        </section>
        <section aria-labelledby="visits">
          <h2 id="visits" className="text-sm font-semibold uppercase text-muted-color">Recent visits</h2>
          <ul className="mt-2 divide-y divide-subtle rounded-xl border border-subtle">
            {visits.map((v) => (
              <li key={v.id} className="px-4 py-2 text-sm">
                {v.visit_date} · {VISIT_LABEL[v.visit_type as keyof typeof VISIT_LABEL] ?? v.visit_type} · {v.outcome.replace('_', ' ')}
                <span className="block text-xs text-muted-color">{v.patients?.full_name ?? 'Household'} · by {chwName(v.chw_id) ?? 'CHW'}{v.findings ? ` · ${v.findings}` : ''}</span>
              </li>
            ))}
            {visits.length === 0 && !error ? <li className="px-4 py-6 text-center text-sm text-muted-color">No visits recorded.</li> : null}
          </ul>
          <VisitForm chws={active} onDone={load} />
        </section>
      </div>
    </div>
  )
}

function ChwForm({ onDone }: { onDone: () => Promise<void> }) {
  const [f, setF] = useState({ fullName: '', phone: '', chwCode: '', area: '', trainingLevel: 'basic' })
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    const r = await api('/api/programmes/community/chws', { method: 'POST', body: compact({ ...f, fullName: f.fullName.trim(), phone: f.phone.trim(), chwCode: f.chwCode.trim(), area: f.area.trim() }) })
    setBusy(false)
    if (!r.ok) return setMsg(r.error)
    await onDone()
  }
  return (
    <form onSubmit={submit} className="clinical-card mt-5 grid gap-2 p-5 text-sm md:grid-cols-5 md:items-end">
      <Field label="Full name"><input className={inputClass} value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} required maxLength={120} /></Field>
      <Field label="Phone"><input className={inputClass} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} required maxLength={20} placeholder="+27…" /></Field>
      <Field label="Area / ward"><input className={inputClass} value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })} maxLength={200} /></Field>
      <Field label="Code (optional)"><input className={inputClass} value={f.chwCode} onChange={(e) => setF({ ...f, chwCode: e.target.value })} maxLength={30} /></Field>
      <button type="submit" className={buttonClass} disabled={busy}>Add CHW</button>
      <div className="md:col-span-5"><Notice text={msg} error /></div>
    </form>
  )
}

function TaskForm({ chws, onDone }: { chws: Chw[]; onDone: () => Promise<void> }) {
  const [patient, setPatient] = useState<SelectedPatient | null>(null)
  const [f, setF] = useState({ reason: 'missed_art_appointment', chwId: '', dueOn: '', note: '' })
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!patient) return
    setBusy(true)
    const r = await api('/api/programmes/community/tracing', { method: 'POST', body: compact({ patientId: patient.id, ...f, note: f.note.trim() }) })
    setBusy(false)
    if (!r.ok) return setMsg(r.error)
    await onDone()
  }
  return (
    <form onSubmit={submit} className="clinical-card mt-5 grid gap-2 p-5 text-sm md:grid-cols-4 md:items-end">
      <div className="md:col-span-4">{patient ? <p className="rounded-lg border border-subtle px-3 py-2">{patient.fullName} <button type="button" className="ml-2 text-xs text-muted-color hover:underline" onClick={() => setPatient(null)}>Change</button></p> : <PatientSearch onSelect={setPatient} />}</div>
      <Field label="Reason">
        <select className={inputClass} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })}>{TRACING_REASONS.map((r) => <option key={r} value={r}>{REASON_LABEL[r]}</option>)}</select>
      </Field>
      <Field label="Assign to">
        <select className={inputClass} value={f.chwId} onChange={(e) => setF({ ...f, chwId: e.target.value })}><option value="">Later</option>{chws.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}</select>
      </Field>
      <Field label="Trace by"><input type="date" className={inputClass} value={f.dueOn} onChange={(e) => setF({ ...f, dueOn: e.target.value })} /></Field>
      <Field label="Note"><input className={inputClass} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={1000} /></Field>
      <button type="submit" className={buttonClass} disabled={busy || !patient}>Open task</button>
      <div className="md:col-span-4"><Notice text={msg} error /></div>
    </form>
  )
}

function VisitForm({ chws, task, onDone }: { chws: Chw[]; task?: Task; onDone: () => Promise<void> }) {
  const [patient, setPatient] = useState<SelectedPatient | null>(null)
  const [f, setF] = useState({ chwId: task?.chw_id ?? '', visitDate: today(), visitType: task ? (task.reason.startsWith('mental') ? 'mental_health' : task.reason === 'tb_contact' ? 'tb_contact' : 'art_tracing') : 'household', outcome: 'completed', area: '', findings: '', referralReason: '' })
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    const r = await api('/api/programmes/community/visits', {
      method: 'POST',
      body: compact({
        chwId: f.chwId, patientId: task?.patient_id ?? patient?.id, tracingTaskId: task?.id, visitDate: f.visitDate, visitType: f.visitType, outcome: f.outcome,
        area: f.area.trim(), findings: f.findings.trim(), referralReason: f.outcome === 'referred' ? f.referralReason.trim() : '',
      }),
    })
    setBusy(false)
    if (!r.ok) return setMsg(r.error)
    setMsg(null)
    setF({ ...f, findings: '', referralReason: '' })
    setPatient(null)
    await onDone()
  }
  return (
    <form onSubmit={submit} className={`grid gap-2 text-sm md:grid-cols-3 md:items-end ${task ? 'mt-3' : 'mt-3 rounded-xl border border-subtle p-3'}`}>
      {!task ? <p className="text-xs font-semibold uppercase text-muted-color md:col-span-3">Log a visit</p> : null}
      {!task ? <div className="md:col-span-3">{patient ? <p className="rounded-lg border border-subtle px-3 py-2 text-xs">{patient.fullName} <button type="button" className="ml-2 text-muted-color hover:underline" onClick={() => setPatient(null)}>Change</button></p> : <PatientSearch onSelect={setPatient} />}</div> : null}
      <Field label="CHW">
        <select className={inputClass} value={f.chwId} onChange={(e) => setF({ ...f, chwId: e.target.value })} required><option value="">Choose…</option>{chws.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}</select>
      </Field>
      <Field label="Date"><input type="date" className={inputClass} value={f.visitDate} onChange={(e) => setF({ ...f, visitDate: e.target.value })} required /></Field>
      <Field label="Type">
        <select className={inputClass} value={f.visitType} onChange={(e) => setF({ ...f, visitType: e.target.value })}>{VISIT_TYPES.map((v) => <option key={v} value={v}>{VISIT_LABEL[v]}</option>)}</select>
      </Field>
      <Field label="Result">
        <select className={inputClass} value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })}>
          <option value="completed">Seen</option><option value="no_show">Not at home</option><option value="refused">Refused</option><option value="referred">Referred to clinic</option><option value="deceased">Deceased</option>
        </select>
      </Field>
      {f.outcome === 'referred' ? <Field label="Referral reason"><input className={inputClass} value={f.referralReason} onChange={(e) => setF({ ...f, referralReason: e.target.value })} required maxLength={500} /></Field> : null}
      <Field label="Findings"><input className={inputClass} value={f.findings} onChange={(e) => setF({ ...f, findings: e.target.value })} maxLength={2000} /></Field>
      <button type="submit" className={buttonClass} disabled={busy || !f.chwId}>Save visit</button>
      {task && f.outcome === 'deceased' ? <p className="text-xs text-muted-color md:col-span-3">Then record the outcome "Died" on the task so the HIV record is updated.</p> : null}
      <div className="md:col-span-3"><Notice text={msg} error /></div>
    </form>
  )
}

function OutcomeForm({ task, onDone }: { task: Task; onDone: () => Promise<void> }) {
  const [f, setF] = useState({ outcome: 'returned_to_care', outcomeOn: today(), note: '', transferredTo: '' })
  const [cancelNote, setCancelNote] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (f.outcome === 'died' && !window.confirm('Record that this client has died? Their HIV record will be updated.')) return
    setBusy(true)
    const r = await api(`/api/programmes/community/tracing/${task.id}`, {
      method: 'PATCH',
      body: compact({ kind: 'outcome', outcome: f.outcome, outcomeOn: f.outcomeOn, note: f.note.trim(), transferredTo: f.outcome === 'transferred_out' ? f.transferredTo.trim() : '' }),
    })
    setBusy(false)
    if (!r.ok) return setMsg(r.error)
    await onDone()
  }
  async function cancel() {
    setBusy(true)
    const r = await api(`/api/programmes/community/tracing/${task.id}`, { method: 'PATCH', body: { kind: 'cancel', note: cancelNote.trim() } })
    setBusy(false)
    if (!r.ok) return setMsg(r.error)
    await onDone()
  }
  return (
    <div className="mt-3 space-y-2">
      <form onSubmit={submit} className="grid gap-2 text-sm md:grid-cols-4 md:items-end">
        <Field label="Outcome">
          <select className={inputClass} value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })}>{TRACING_OUTCOMES.map((o) => <option key={o} value={o}>{OUTCOME_LABEL[o]}</option>)}</select>
        </Field>
        <Field label="Date"><input type="date" className={inputClass} value={f.outcomeOn} onChange={(e) => setF({ ...f, outcomeOn: e.target.value })} required /></Field>
        {f.outcome === 'transferred_out' ? <Field label="Facility"><input className={inputClass} value={f.transferredTo} onChange={(e) => setF({ ...f, transferredTo: e.target.value })} required maxLength={200} /></Field> : null}
        <Field label="Note"><input className={inputClass} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={1000} /></Field>
        <button type="submit" className={buttonClass} disabled={busy}>Save outcome</button>
      </form>
      <p className="text-[11px] text-muted-color">"Promised to return", "Not found" and "Wrong address" keep the task open for another attempt.</p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Or cancel the task (reason)"><input className={inputClass} value={cancelNote} onChange={(e) => setCancelNote(e.target.value)} maxLength={1000} /></Field>
        <button type="button" className={quietButtonClass} disabled={busy || cancelNote.trim().length < 3} onClick={cancel}>Cancel task</button>
      </div>
      <Notice text={msg} error />
    </div>
  )
}
