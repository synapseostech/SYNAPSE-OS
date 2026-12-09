'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { PatientSearch } from '../hospital-dept/PatientSearch'
import type { SelectedPatient } from '../../hooks/usePatientContext'
import { ANSWER_LABELS, INSTRUMENTS, RISK_ACTION_LABEL, scoreAssessment, suggestedAction, type Instrument } from '../../lib/programmes/mental-health'
import { api, Badge, buttonClass, compact, Field, inputClass, Notice, quietButtonClass, today } from './ui'

type Alert = {
  id: string
  patient_id: string
  created_at: string
  patients: { full_name: string | null; mrn: string | null; phone: string | null } | null
  mental_health_assessments: { total: number; band: string; assessed_on: string } | null
}
type Recent = { id: string; patient_id: string; instrument: Instrument; total: number; band: string; self_harm_risk: boolean; assessed_on: string; patients: { full_name: string | null; mrn: string | null } | null }
type Saved = { total: number; bandLabel: string; selfHarmRisk: boolean; suggestedAction: string }

const bandTone = (band: string) => (band === 'severe' || band === 'moderately_severe' ? 'bad' : band === 'moderate' ? 'warn' : band === 'mild' ? 'muted' : 'good')

export function MentalHealthPanel() {
  const [alerts, setAlerts] = useState<Alert[]>([])
  const [recent, setRecent] = useState<Recent[]>([])
  const [error, setError] = useState<string | null>(null)
  const [reviewing, setReviewing] = useState<string | null>(null)

  const load = useCallback(async () => {
    const r = await api<{ openAlerts: Alert[]; recent: Recent[] }>('/api/programmes/mental-health')
    if (!r.ok) return setError(r.error)
    setError(null)
    setAlerts(r.data.openAlerts)
    setRecent(r.data.recent)
  }, [])
  useEffect(() => { void load() }, [load])

  return (
    <div>
      <h1 className="font-display text-2xl">Mental health</h1>
      <p className="mt-1 text-sm text-muted-color">PHQ-9 and GAD-7 screening, with same-day follow-up of any self-harm answer.</p>
      <Notice text={error} error />

      <section aria-labelledby="risk" className="mt-6">
        <h2 id="risk" className="text-sm font-semibold uppercase text-muted-color">Risk alerts to review {alerts.length ? <Badge tone="bad">{alerts.length}</Badge> : null}</h2>
        <ul className="mt-2 divide-y divide-subtle rounded-xl border border-subtle">
          {alerts.map((a) => (
            <li key={a.id} className="px-4 py-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium">{a.patients?.full_name ?? 'Client'}</span> <span className="text-xs text-muted-color">{a.patients?.mrn ?? ''}</span>
                  <span className="block text-xs text-muted-color">
                    PHQ-9 {a.mental_health_assessments?.total ?? '—'} on {a.mental_health_assessments?.assessed_on ?? '—'} · answered item 9 (self-harm){a.patients?.phone ? ` · phone ${a.patients.phone}` : ''}
                  </span>
                </span>
                <button type="button" className={quietButtonClass} onClick={() => setReviewing(reviewing === a.id ? null : a.id)}>Record review</button>
              </div>
              {reviewing === a.id ? <ReviewForm alertId={a.id} onDone={async () => { setReviewing(null); await load() }} /> : null}
            </li>
          ))}
          {alerts.length === 0 && !error ? <li className="px-4 py-6 text-center text-sm text-muted-color">No open risk alerts.</li> : null}
        </ul>
      </section>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <ScreenForm onSaved={load} />
        <section aria-labelledby="recent">
          <h2 id="recent" className="text-sm font-semibold uppercase text-muted-color">Recent screens</h2>
          <ul className="mt-2 divide-y divide-subtle rounded-xl border border-subtle">
            {recent.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-2 px-4 py-2 text-sm">
                <span>
                  {s.patients?.full_name ?? 'Client'} <span className="text-xs text-muted-color">{s.assessed_on}</span>
                  <span className="block text-xs text-muted-color">{INSTRUMENTS[s.instrument].label}</span>
                </span>
                <span className="flex gap-1">
                  <Badge tone={bandTone(s.band)}>{s.total} · {s.band.replace('_', ' ')}</Badge>
                  {s.self_harm_risk ? <Badge tone="bad">Self-harm</Badge> : null}
                </span>
              </li>
            ))}
            {recent.length === 0 && !error ? <li className="px-4 py-6 text-center text-sm text-muted-color">No screens yet.</li> : null}
          </ul>
        </section>
      </div>
    </div>
  )
}

function ScreenForm({ onSaved }: { onSaved: () => Promise<void> }) {
  const [patient, setPatient] = useState<SelectedPatient | null>(null)
  const [instrument, setInstrument] = useState<Instrument>('phq9')
  const [answers, setAnswers] = useState<Array<number | null>>(Array(9).fill(null))
  const [assessedOn, setAssessedOn] = useState(today())
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [saved, setSaved] = useState<Saved | null>(null)

  const items = INSTRUMENTS[instrument].items
  const complete = answers.length === items.length && answers.every((a) => a !== null)
  const preview = useMemo(() => (complete ? scoreAssessment(instrument, answers as number[]) : null), [complete, instrument, answers])

  function choose(i: Instrument) {
    setInstrument(i)
    setAnswers(Array(INSTRUMENTS[i].items.length).fill(null))
    setSaved(null)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!patient || !complete) return
    setBusy(true)
    const r = await api<Saved>('/api/programmes/mental-health', {
      method: 'POST',
      body: compact({ patientId: patient.id, instrument, answers, assessedOn, notes: notes.trim() }),
    })
    setBusy(false)
    if (!r.ok) return setMsg(r.error)
    setMsg(null)
    setSaved(r.data)
    setAnswers(Array(items.length).fill(null))
    setNotes('')
    await onSaved()
  }

  return (
    <section aria-labelledby="screen" className="clinical-card p-5">
      <h2 id="screen" className="text-sm font-semibold uppercase text-muted-color">New screen</h2>
      <form onSubmit={submit} className="mt-3 flex flex-col gap-3 text-sm">
        {patient ? (
          <p className="flex items-center justify-between rounded-lg border border-subtle px-3 py-2">
            <span>{patient.fullName} <span className="text-xs text-muted-color">{patient.mrn ?? ''}</span></span>
            <button type="button" onClick={() => { setPatient(null); setSaved(null) }} className="text-xs text-muted-color hover:underline">Change</button>
          </p>
        ) : <PatientSearch onSelect={(p) => { setPatient(p); setSaved(null) }} />}
        <div className="flex gap-2">
          {(Object.keys(INSTRUMENTS) as Instrument[]).map((i) => (
            <button key={i} type="button" onClick={() => choose(i)} className={`rounded-full border px-3 py-1 text-xs ${instrument === i ? 'border-teal-700 bg-teal-700 text-white' : 'border-subtle'}`}>
              {INSTRUMENTS[i].label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-color">Over the last 2 weeks, how often has the client been bothered by…</p>
        <ol className="space-y-2">
          {items.map((q, i) => (
            <li key={`${instrument}-${i}`} className={`rounded-lg border px-3 py-2 ${instrument === 'phq9' && i === 8 ? 'border-red-400/60' : 'border-subtle'}`}>
              <p className="text-xs">{i + 1}. {q}</p>
              <div className="mt-1 flex flex-wrap gap-1" role="radiogroup" aria-label={`Question ${i + 1}`}>
                {ANSWER_LABELS.map((label, score) => (
                  <button key={score} type="button" role="radio" aria-checked={answers[i] === score}
                    onClick={() => setAnswers(answers.map((a, j) => (j === i ? score : a)))}
                    className={`rounded border px-2 py-0.5 text-[11px] ${answers[i] === score ? 'border-teal-700 bg-teal-700 text-white' : 'border-subtle'}`}>
                    {label} ({score})
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ol>
        {preview ? (
          <p className="text-xs">
            Score <strong>{preview.total}</strong> · {preview.bandLabel}
            {preview.selfHarmRisk ? <strong className="ml-1 text-red-700 dark:text-red-300">· Self-harm answer: assess suicide risk before the client leaves.</strong> : null}
          </p>
        ) : null}
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="Screened on"><input type="date" className={inputClass} value={assessedOn} onChange={(e) => setAssessedOn(e.target.value)} required /></Field>
          <Field label="Notes"><input className={inputClass} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} /></Field>
        </div>
        <button type="submit" className={`${buttonClass} self-start`} disabled={busy || !patient || !complete}>{busy ? 'Saving…' : 'Save screen'}</button>
        <Notice text={msg} error />
        {saved ? (
          <div className={`rounded-lg px-3 py-2 text-xs ${saved.selfHarmRisk ? 'bg-red-500/10' : 'bg-overlay/60'}`} role="status">
            <p>Saved: {saved.total} · {saved.bandLabel}.</p>
            <p className="mt-1 font-medium">{saved.suggestedAction}</p>
            {saved.selfHarmRisk ? <p className="mt-1">A risk alert is open at the top of this page until a clinician records the review.</p> : null}
          </div>
        ) : null}
      </form>
    </section>
  )
}

function ReviewForm({ alertId, onDone }: { alertId: string; onDone: () => Promise<void> }) {
  const [action, setAction] = useState<keyof typeof RISK_ACTION_LABEL>('safety_plan')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    const r = await api(`/api/programmes/mental-health/alerts/${alertId}`, { method: 'POST', body: { action, note: note.trim() } })
    setBusy(false)
    if (!r.ok) return setMsg(r.error)
    await onDone()
  }

  return (
    <form onSubmit={submit} className="mt-3 grid gap-2 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
      <Field label="What was done">
        <select className={inputClass} value={action} onChange={(e) => setAction(e.target.value as keyof typeof RISK_ACTION_LABEL)}>
          {Object.entries(RISK_ACTION_LABEL).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
      </Field>
      <Field label="Clinical note" hint={action === 'community_follow_up' ? 'A tracing task is opened for the community team.' : undefined}>
        <input className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} required minLength={3} maxLength={2000} />
      </Field>
      <button type="submit" className={buttonClass} disabled={busy || note.trim().length < 3}>Save review</button>
      <div className="sm:col-span-3"><Notice text={msg} error /></div>
    </form>
  )
}
