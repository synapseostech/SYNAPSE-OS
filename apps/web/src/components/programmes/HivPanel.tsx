'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { PatientSearch } from '../hospital-dept/PatientSearch'
import type { SelectedPatient } from '../../hooks/usePatientContext'
import { BAND_LABEL, ENTRY_POINTS, REGIMENS, STATUS_LABEL, type ViralLoadBand } from '../../lib/programmes/hiv'
import { addDays, api, Badge, buttonClass, compact, Field, inputClass, Notice, quietButtonClass, Stat, today } from './ui'

type Summary = { enrolled: number; onArt: number; preArt: number; vlCoverage: number | null; vlSuppression: number | null; vlDue: number; late: number; interrupted: number; ltfu: number }
type Client = {
  id: string
  patientId: string
  name: string | null
  mrn: string | null
  artNumber: string | null
  status: keyof typeof STATUS_LABEL
  regimen: string | null
  nextAppointment: string | null
  appointment: 'on_time' | 'late' | 'interrupted' | 'ltfu' | 'none'
  daysLate: number
  lastVl: { sampleDate: string; band: ViralLoadBand; copies: number | null } | null
  vlPending: boolean
  vlDue: string | null
}
type Detail = {
  enrolment: Record<string, unknown> & { id: string; status: string; regimen: string | null; patients: { full_name: string | null; phone: string | null } | null }
  visits: Array<{ id: string; visit_date: string; regimen: string; days_dispensed: number; next_appointment: string; tb_screen: string; adherence_percent: number | null; weight_kg: number | null }>
  viralLoads: Array<{ id: string; sample_date: string; result_date: string | null; copies: number | null; below_detection: boolean; band: ViralLoadBand }>
  vlDue: string | null
}

const FILTERS = [
  ['all', 'All'],
  ['vl_due', 'Viral load due'],
  ['late', 'Missed appointment'],
  ['interrupted', 'Interrupted (28+ days)'],
  ['ltfu', 'Lost to follow-up'],
  ['unsuppressed', 'Not suppressed'],
  ['pre_art', 'Not on ART'],
] as const

const ENTRY_LABEL: Record<(typeof ENTRY_POINTS)[number], string> = {
  hiv_testing: 'HIV testing (HTS)', pmtct: 'Antenatal / PMTCT', tb: 'TB clinic', opd: 'Outpatients', inpatient: 'Inpatient ward',
  transfer_in: 'Transfer in', community: 'Community testing', other: 'Other',
}

const bandTone = (b: ViralLoadBand) => (b === 'suppressed' ? 'good' : b === 'low_level' ? 'warn' : b === 'unsuppressed' ? 'bad' : 'muted')

export function HivPanel() {
  const [summary, setSummary] = useState<Summary | null>(null)
  const [clients, setClients] = useState<Client[]>([])
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>('all')
  const [search, setSearch] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [enrolling, setEnrolling] = useState(false)
  const [todayIso, setTodayIso] = useState(today())

  const load = useCallback(async () => {
    const r = await api<{ summary: Summary; clients: Client[]; today: string }>('/api/programmes/hiv')
    if (!r.ok) return setError(r.error)
    setError(null)
    setSummary(r.data.summary)
    setClients(r.data.clients)
    setTodayIso(r.data.today)
  }, [])
  useEffect(() => { void load() }, [load])

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    return clients.filter((c) => {
      if (q && !`${c.name ?? ''} ${c.mrn ?? ''} ${c.artNumber ?? ''}`.toLowerCase().includes(q)) return false
      if (filter === 'all') return true
      if (filter === 'vl_due') return c.status === 'on_art' && !c.vlPending && c.vlDue !== null && c.vlDue <= todayIso
      if (filter === 'unsuppressed') return c.lastVl?.band === 'unsuppressed' || c.lastVl?.band === 'low_level'
      if (filter === 'pre_art') return c.status === 'pre_art'
      if (filter === 'ltfu') return c.appointment === 'ltfu' || c.status === 'ltfu'
      return c.appointment === filter
    })
  }, [clients, filter, search, todayIso])

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl">HIV care and ART</h1>
          <p className="mt-1 text-sm text-muted-color">Enrolment, ART visits, viral loads and the clients who need follow-up.</p>
        </div>
        <button type="button" className={buttonClass} onClick={() => setEnrolling((v) => !v)}>{enrolling ? 'Close' : 'Enrol a client'}</button>
      </div>
      <Notice text={error} error />

      {summary ? (
        <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
          <Stat label="On ART" value={summary.onArt} />
          <Stat label="Not yet on ART" value={summary.preArt} />
          <Stat label="VL coverage (12 mo)" value={summary.vlCoverage === null ? '—' : `${summary.vlCoverage}%`} tone={summary.vlCoverage !== null && summary.vlCoverage < 90 ? 'warn' : 'good'} />
          <Stat label="VL suppressed" value={summary.vlSuppression === null ? '—' : `${summary.vlSuppression}%`} tone={summary.vlSuppression !== null && summary.vlSuppression < 95 ? 'warn' : 'good'} />
          <Stat label="VL due now" value={summary.vlDue} tone={summary.vlDue ? 'warn' : undefined} />
          <Stat label="Missed appointment" value={summary.late} tone={summary.late ? 'warn' : undefined} />
          <Stat label="Interrupted 28+ d" value={summary.interrupted} tone={summary.interrupted ? 'bad' : undefined} />
          <Stat label="Lost to follow-up" value={summary.ltfu} tone={summary.ltfu ? 'bad' : undefined} />
        </div>
      ) : null}

      {enrolling ? <EnrolForm onDone={async (id) => { setEnrolling(false); await load(); setOpenId(id) }} /> : null}

      <div className="mt-6 flex flex-wrap items-center gap-2">
        {FILTERS.map(([key, label]) => (
          <button key={key} type="button" onClick={() => setFilter(key)}
            className={`rounded-full border px-3 py-1 text-xs ${filter === key ? 'border-teal-700 bg-teal-700 text-white' : 'border-subtle'}`}>
            {label}
          </button>
        ))}
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, file or ART number" aria-label="Search the cohort"
          className="ml-auto w-56 rounded-lg border border-subtle bg-surface px-2 py-1.5 text-sm" />
      </div>

      <ul className="mt-3 divide-y divide-subtle rounded-xl border border-subtle">
        {shown.map((c) => (
          <li key={c.id} className="px-4 py-3 text-sm">
            <button type="button" className="flex w-full flex-wrap items-center justify-between gap-2 text-left" onClick={() => setOpenId(openId === c.id ? null : c.id)} aria-expanded={openId === c.id}>
              <span>
                <span className="font-medium">{c.name ?? 'Client'}</span>{' '}
                <span className="text-xs text-muted-color">{c.artNumber ? `ART ${c.artNumber}` : c.mrn ?? ''}</span>
                <span className="block text-xs text-muted-color">
                  {STATUS_LABEL[c.status]}{c.regimen ? ` · ${c.regimen}` : ''}{c.nextAppointment ? ` · next ${c.nextAppointment}` : ''}
                </span>
              </span>
              <span className="flex flex-wrap gap-1">
                {c.appointment === 'late' ? <Badge tone="warn">{c.daysLate} d late</Badge> : null}
                {c.appointment === 'interrupted' ? <Badge tone="bad">Interrupted · {c.daysLate} d</Badge> : null}
                {c.appointment === 'ltfu' ? <Badge tone="bad">LTFU · {c.daysLate} d</Badge> : null}
                {c.lastVl ? <Badge tone={bandTone(c.lastVl.band)}>{c.lastVl.band === 'suppressed' ? 'VL <50' : `VL ${c.lastVl.copies?.toLocaleString()}`}</Badge> : null}
                {c.vlPending ? <Badge>VL result awaited</Badge> : null}
                {!c.vlPending && c.vlDue && c.vlDue <= todayIso ? <Badge tone="warn">VL due</Badge> : null}
              </span>
            </button>
            {openId === c.id ? <ClientDetail id={c.id} onChanged={load} /> : null}
          </li>
        ))}
        {shown.length === 0 && !error ? (
          <li className="px-4 py-8 text-center text-sm text-muted-color">
            {clients.length === 0 ? 'No clients enrolled yet. Enrol the first client, or bring the paper register across with Import.' : 'No client matches this filter.'}
          </li>
        ) : null}
      </ul>
    </div>
  )
}

function EnrolForm({ onDone }: { onDone: (id: string) => void }) {
  const [patient, setPatient] = useState<SelectedPatient | null>(null)
  const [f, setF] = useState({ artNumber: '', enrolledOn: today(), hivConfirmedOn: '', entryPoint: 'hiv_testing', transferInFrom: '', whoStage: '', baselineCd4: '', onArt: false, artStartedOn: today(), regimen: 'TDF/3TC/DTG', notes: '' })
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!patient) return
    setBusy(true)
    const r = await api<{ id: string }>('/api/programmes/hiv', {
      method: 'POST',
      body: compact({
        patientId: patient.id, artNumber: f.artNumber.trim(), enrolledOn: f.enrolledOn, hivConfirmedOn: f.hivConfirmedOn, entryPoint: f.entryPoint,
        transferInFrom: f.entryPoint === 'transfer_in' ? f.transferInFrom.trim() : '', whoStage: f.whoStage ? Number(f.whoStage) : undefined,
        baselineCd4: f.baselineCd4 ? Number(f.baselineCd4) : undefined, artStartedOn: f.onArt ? f.artStartedOn : '', regimen: f.onArt ? f.regimen : '', notes: f.notes.trim(),
      }),
    })
    setBusy(false)
    if (!r.ok) return setMsg(r.error)
    onDone(r.data.id)
  }

  return (
    <form onSubmit={submit} className="clinical-card mt-5 grid gap-3 p-5 text-sm md:grid-cols-3">
      <div className="md:col-span-3">
        {patient ? (
          <p className="flex items-center justify-between rounded-lg border border-subtle px-3 py-2">
            <span>{patient.fullName} <span className="text-xs text-muted-color">{patient.mrn ?? ''}</span></span>
            <button type="button" onClick={() => setPatient(null)} className="text-xs text-muted-color hover:underline">Change</button>
          </p>
        ) : <PatientSearch onSelect={setPatient} />}
      </div>
      <Field label="ART / unique number"><input className={inputClass} value={f.artNumber} onChange={set('artNumber')} maxLength={40} /></Field>
      <Field label="Enrolled on"><input type="date" className={inputClass} value={f.enrolledOn} onChange={set('enrolledOn')} required /></Field>
      <Field label="HIV confirmed on"><input type="date" className={inputClass} value={f.hivConfirmedOn} onChange={set('hivConfirmedOn')} /></Field>
      <Field label="Entry point">
        <select className={inputClass} value={f.entryPoint} onChange={set('entryPoint')}>
          {ENTRY_POINTS.map((p) => <option key={p} value={p}>{ENTRY_LABEL[p]}</option>)}
        </select>
      </Field>
      {f.entryPoint === 'transfer_in' ? <Field label="Transferred from"><input className={inputClass} value={f.transferInFrom} onChange={set('transferInFrom')} required maxLength={200} /></Field> : null}
      <Field label="WHO clinical stage">
        <select className={inputClass} value={f.whoStage} onChange={set('whoStage')}>
          <option value="">Not recorded</option>{[1, 2, 3, 4].map((s) => <option key={s} value={s}>Stage {s}</option>)}
        </select>
      </Field>
      <Field label="Baseline CD4 (cells/µL)"><input type="number" min={0} max={5000} className={inputClass} value={f.baselineCd4} onChange={set('baselineCd4')} /></Field>
      <label className="flex items-center gap-2 text-xs md:col-span-3">
        <input type="checkbox" checked={f.onArt} onChange={(e) => setF({ ...f, onArt: e.target.checked })} /> Already on ART (transfer-in or existing paper record)
      </label>
      {f.onArt ? (
        <>
          <Field label="ART started on"><input type="date" className={inputClass} value={f.artStartedOn} onChange={set('artStartedOn')} required /></Field>
          <Field label="Current regimen">
            <select className={inputClass} value={f.regimen} onChange={set('regimen')}>{REGIMENS.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}</select>
          </Field>
        </>
      ) : null}
      <div className="md:col-span-3"><Field label="Notes"><textarea className={inputClass} rows={2} value={f.notes} onChange={set('notes')} maxLength={2000} /></Field></div>
      <div className="md:col-span-3 flex items-center gap-3">
        <button type="submit" className={buttonClass} disabled={busy || !patient}>{busy ? 'Saving…' : 'Enrol'}</button>
        <span className="text-xs text-muted-color">New clients start ART at their first ART visit.</span>
      </div>
      <div className="md:col-span-3"><Notice text={msg} error /></div>
    </form>
  )
}

function ClientDetail({ id, onChanged }: { id: string; onChanged: () => Promise<void> }) {
  const [d, setD] = useState<Detail | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [tab, setTab] = useState<'visit' | 'vl' | 'outcome' | null>(null)

  const load = useCallback(async () => {
    const r = await api<Detail>(`/api/programmes/hiv/${id}`)
    if (!r.ok) return setErr(r.error)
    setD(r.data)
  }, [id])
  useEffect(() => { void load() }, [load])

  const refresh = async () => { setTab(null); await load(); await onChanged() }
  if (err) return <Notice text={err} error />
  if (!d) return <p className="mt-3 text-xs text-muted-color">Loading…</p>
  const closed = d.enrolment.status === 'died' || d.enrolment.status === 'transferred_out'
  const pending = d.viralLoads.filter((v) => v.band === 'pending')

  return (
    <div className="mt-3 rounded-lg bg-overlay/40 p-3">
      <div className="flex flex-wrap gap-2">
        {!closed ? <button type="button" className={quietButtonClass} onClick={() => setTab(tab === 'visit' ? null : 'visit')}>Record ART visit</button> : null}
        <button type="button" className={quietButtonClass} onClick={() => setTab(tab === 'vl' ? null : 'vl')}>Viral load</button>
        <button type="button" className={quietButtonClass} onClick={() => setTab(tab === 'outcome' ? null : 'outcome')}>Outcome / details</button>
        {d.enrolment.patients?.phone ? <span className="ml-auto text-xs text-muted-color">Phone {d.enrolment.patients.phone}</span> : null}
      </div>
      {d.vlDue ? <p className="mt-2 text-xs text-muted-color">Next viral load due {d.vlDue}</p> : null}

      {tab === 'visit' ? <VisitForm enrolmentId={id} currentRegimen={d.enrolment.regimen} onDone={refresh} /> : null}
      {tab === 'vl' ? <ViralLoadForms enrolmentId={id} pending={pending} onDone={refresh} /> : null}
      {tab === 'outcome' ? <OutcomeForm enrolmentId={id} onDone={refresh} /> : null}

      <div className="mt-3 grid gap-4 md:grid-cols-2">
        <div>
          <h3 className="text-xs font-semibold uppercase text-muted-color">ART visits</h3>
          <ul className="mt-1 space-y-1 text-xs">
            {d.visits.slice(0, 12).map((v) => (
              <li key={v.id}>{v.visit_date} · {v.regimen} · {v.days_dispensed} d · next {v.next_appointment}{v.adherence_percent !== null ? ` · adherence ${v.adherence_percent}%` : ''}{v.tb_screen === 'symptomatic' ? ' · TB symptoms' : ''}</li>
            ))}
            {d.visits.length === 0 ? <li className="text-muted-color">No visits yet.</li> : null}
          </ul>
        </div>
        <div>
          <h3 className="text-xs font-semibold uppercase text-muted-color">Viral loads</h3>
          <ul className="mt-1 space-y-1 text-xs">
            {d.viralLoads.slice(0, 12).map((v) => (
              <li key={v.id} className="flex items-center gap-2">
                {v.sample_date} <Badge tone={bandTone(v.band)}>{v.band === 'pending' ? 'Awaiting result' : v.below_detection ? 'Lower than detectable' : `${v.copies?.toLocaleString()} copies/mL`}</Badge>
              </li>
            ))}
            {d.viralLoads.length === 0 ? <li className="text-muted-color">No viral loads yet.</li> : null}
          </ul>
        </div>
      </div>
    </div>
  )
}

function VisitForm({ enrolmentId, currentRegimen, onDone }: { enrolmentId: string; currentRegimen: string | null; onDone: () => Promise<void> }) {
  const t = today()
  const [f, setF] = useState({ visitDate: t, weightKg: '', whoStage: '', tbScreen: 'no_symptoms', adherencePercent: '', regimen: currentRegimen ?? 'TDF/3TC/DTG', regimenChangeReason: '', daysDispensed: '30', nextAppointment: addDays(t, 30), sideEffects: '', notes: '' })
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const changed = currentRegimen !== null && f.regimen !== currentRegimen

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    const r = await api(`/api/programmes/hiv/${enrolmentId}/visits`, {
      method: 'POST',
      body: compact({
        visitDate: f.visitDate, weightKg: f.weightKg ? Number(f.weightKg) : undefined, whoStage: f.whoStage ? Number(f.whoStage) : undefined, tbScreen: f.tbScreen,
        adherencePercent: f.adherencePercent ? Number(f.adherencePercent) : undefined, regimen: f.regimen, regimenChangeReason: changed ? f.regimenChangeReason.trim() : '',
        daysDispensed: Number(f.daysDispensed), nextAppointment: f.nextAppointment, sideEffects: f.sideEffects.trim(), notes: f.notes.trim(),
      }),
    })
    setBusy(false)
    if (!r.ok) return setMsg(r.error)
    await onDone()
  }

  return (
    <form onSubmit={submit} className="mt-3 grid gap-2 text-sm md:grid-cols-4">
      <Field label="Visit date"><input type="date" className={inputClass} value={f.visitDate} onChange={set('visitDate')} required /></Field>
      <Field label="Weight (kg)"><input type="number" step="0.1" min={0.5} max={300} className={inputClass} value={f.weightKg} onChange={set('weightKg')} /></Field>
      <Field label="TB symptom screen">
        <select className={inputClass} value={f.tbScreen} onChange={set('tbScreen')}>
          <option value="no_symptoms">No symptoms</option><option value="symptomatic">Symptoms: investigate</option>
          <option value="on_tb_treatment">On TB treatment</option><option value="on_tpt">On TB preventive therapy</option>
        </select>
      </Field>
      <Field label="Adherence (%)"><input type="number" min={0} max={100} className={inputClass} value={f.adherencePercent} onChange={set('adherencePercent')} /></Field>
      <Field label="Regimen dispensed">
        <select className={inputClass} value={f.regimen} onChange={set('regimen')}>{REGIMENS.map((r) => <option key={r.code} value={r.code}>{r.code}</option>)}</select>
      </Field>
      {changed ? <Field label="Reason for change"><input className={inputClass} value={f.regimenChangeReason} onChange={set('regimenChangeReason')} required maxLength={500} /></Field> : null}
      <Field label="Days dispensed">
        <select className={inputClass} value={f.daysDispensed} onChange={(e) => setF({ ...f, daysDispensed: e.target.value, nextAppointment: addDays(f.visitDate, Number(e.target.value) || 30) })}>
          {[14, 30, 60, 90, 180].map((n) => <option key={n} value={n}>{n} days</option>)}
        </select>
      </Field>
      <Field label="Next appointment"><input type="date" className={inputClass} value={f.nextAppointment} onChange={set('nextAppointment')} required /></Field>
      <Field label="WHO stage">
        <select className={inputClass} value={f.whoStage} onChange={set('whoStage')}><option value="">Unchanged</option>{[1, 2, 3, 4].map((s) => <option key={s} value={s}>Stage {s}</option>)}</select>
      </Field>
      <div className="md:col-span-2"><Field label="Side effects"><input className={inputClass} value={f.sideEffects} onChange={set('sideEffects')} maxLength={500} /></Field></div>
      <div className="md:col-span-2"><Field label="Notes"><input className={inputClass} value={f.notes} onChange={set('notes')} maxLength={2000} /></Field></div>
      <div className="md:col-span-4"><button type="submit" className={buttonClass} disabled={busy}>{busy ? 'Saving…' : 'Save visit'}</button><Notice text={msg} error /></div>
    </form>
  )
}

function ViralLoadForms({ enrolmentId, pending, onDone }: { enrolmentId: string; pending: Detail['viralLoads']; onDone: () => Promise<void> }) {
  const [f, setF] = useState({ sampleDate: today(), hasResult: false, resultDate: today(), copies: '', below: false, labReference: '' })
  const [res, setRes] = useState({ resultDate: today(), copies: '', below: false })
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function addSample(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    const r = await api<{ band: ViralLoadBand }>(`/api/programmes/hiv/${enrolmentId}/viral-loads`, {
      method: 'POST',
      body: compact({
        sampleDate: f.sampleDate, labReference: f.labReference.trim(),
        resultDate: f.hasResult ? f.resultDate : '', copies: f.hasResult && !f.below && f.copies !== '' ? Number(f.copies) : undefined, belowDetection: f.hasResult && f.below ? true : undefined,
      }),
    })
    setBusy(false)
    if (!r.ok) return setMsg(r.error)
    if (r.data.band === 'unsuppressed') window.alert('Not suppressed (1000 or more). A tracing task was opened so the client comes in for enhanced adherence counselling.')
    await onDone()
  }

  async function enterResult(vlId: string) {
    setBusy(true)
    const r = await api<{ band: ViralLoadBand }>(`/api/programmes/hiv/${enrolmentId}/viral-loads/${vlId}`, {
      method: 'PATCH',
      body: compact({ resultDate: res.resultDate, copies: !res.below && res.copies !== '' ? Number(res.copies) : undefined, belowDetection: res.below ? true : undefined }),
    })
    setBusy(false)
    if (!r.ok) return setMsg(r.error)
    await onDone()
  }

  return (
    <div className="mt-3 space-y-3 text-sm">
      {pending.map((p) => (
        <div key={p.id} className="grid gap-2 rounded-lg border border-subtle p-2 md:grid-cols-4 md:items-end">
          <p className="text-xs md:col-span-4">Result for the sample taken {p.sample_date}</p>
          <Field label="Result date"><input type="date" className={inputClass} value={res.resultDate} onChange={(e) => setRes({ ...res, resultDate: e.target.value })} /></Field>
          <Field label="Copies/mL"><input type="number" min={0} className={inputClass} value={res.copies} disabled={res.below} onChange={(e) => setRes({ ...res, copies: e.target.value })} /></Field>
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={res.below} onChange={(e) => setRes({ ...res, below: e.target.checked })} /> Lower than detectable</label>
          <button type="button" className={buttonClass} disabled={busy || (!res.below && res.copies === '')} onClick={() => enterResult(p.id)}>Save result</button>
        </div>
      ))}
      <form onSubmit={addSample} className="grid gap-2 md:grid-cols-4 md:items-end">
        <Field label="Sample taken on"><input type="date" className={inputClass} value={f.sampleDate} onChange={(e) => setF({ ...f, sampleDate: e.target.value })} required /></Field>
        <Field label="Lab reference"><input className={inputClass} value={f.labReference} onChange={(e) => setF({ ...f, labReference: e.target.value })} maxLength={80} /></Field>
        <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={f.hasResult} onChange={(e) => setF({ ...f, hasResult: e.target.checked })} /> Result already back</label>
        {f.hasResult ? (
          <>
            <Field label="Result date"><input type="date" className={inputClass} value={f.resultDate} onChange={(e) => setF({ ...f, resultDate: e.target.value })} /></Field>
            <Field label="Copies/mL"><input type="number" min={0} className={inputClass} value={f.copies} disabled={f.below} onChange={(e) => setF({ ...f, copies: e.target.value })} /></Field>
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={f.below} onChange={(e) => setF({ ...f, below: e.target.checked })} /> Lower than detectable</label>
          </>
        ) : null}
        <button type="submit" className={buttonClass} disabled={busy}>{f.hasResult ? 'Save viral load' : 'Record sample sent'}</button>
      </form>
      <p className="text-[11px] text-muted-color">{BAND_LABEL.suppressed} · {BAND_LABEL.low_level} · {BAND_LABEL.unsuppressed}</p>
      <Notice text={msg} error />
    </div>
  )
}

function OutcomeForm({ enrolmentId, onDone }: { enrolmentId: string; onDone: () => Promise<void> }) {
  const [f, setF] = useState({ status: '', statusDate: today(), statusReason: '', transferOutTo: '', artNumber: '', notes: '' })
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (f.status === 'died' && !window.confirm('Record that this client has died?')) return
    setBusy(true)
    const r = await api(`/api/programmes/hiv/${enrolmentId}`, {
      method: 'PATCH',
      body: compact({
        status: f.status, statusDate: f.status ? f.statusDate : '', statusReason: f.statusReason.trim(),
        transferOutTo: f.status === 'transferred_out' ? f.transferOutTo.trim() : '', artNumber: f.artNumber.trim(), notes: f.notes.trim(),
      }),
    })
    setBusy(false)
    if (!r.ok) return setMsg(r.error)
    await onDone()
  }

  return (
    <form onSubmit={submit} className="mt-3 grid gap-2 text-sm md:grid-cols-4 md:items-end">
      <Field label="Outcome">
        <select className={inputClass} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
          <option value="">No change</option>
          <option value="stopped">Stopped ART</option><option value="transferred_out">Transferred out</option>
          <option value="ltfu">Lost to follow-up</option><option value="died">Died</option>
        </select>
      </Field>
      {f.status ? <Field label="Date"><input type="date" className={inputClass} value={f.statusDate} onChange={(e) => setF({ ...f, statusDate: e.target.value })} required /></Field> : null}
      {f.status === 'transferred_out' ? <Field label="Receiving facility"><input className={inputClass} value={f.transferOutTo} onChange={(e) => setF({ ...f, transferOutTo: e.target.value })} required maxLength={200} /></Field> : null}
      {f.status ? <Field label="Reason"><input className={inputClass} value={f.statusReason} onChange={(e) => setF({ ...f, statusReason: e.target.value })} maxLength={500} /></Field> : null}
      <Field label="Change ART number"><input className={inputClass} value={f.artNumber} onChange={(e) => setF({ ...f, artNumber: e.target.value })} maxLength={40} /></Field>
      <div className="md:col-span-2"><Field label="Notes"><input className={inputClass} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} maxLength={2000} /></Field></div>
      <button type="submit" className={buttonClass} disabled={busy || (!f.status && !f.artNumber.trim() && !f.notes.trim())}>Save</button>
      <div className="md:col-span-4"><Notice text={msg} error /></div>
    </form>
  )
}
