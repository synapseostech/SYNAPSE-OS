'use client'

import { useCallback, useEffect, useState } from 'react'
import { PatientSearch } from '@/components/hospital-dept/PatientSearch'
import type { SelectedPatient } from '@/hooks/usePatientContext'

type Screening = {
  id: string
  tb_score: number | null
  threshold: number | null
  above_threshold: boolean | null
  status: 'scored' | 'failed'
  failure: string | null
  vendor: string
  model_version: string | null
  findings: Array<{ label: string; score: number }>
  heatmap_url: string | null
  symptoms: string[]
  review_status: 'pending' | 'presumptive_tb' | 'not_presumptive'
  next_step: string | null
  created_at: string
  patients: { full_name: string | null; mrn: string | null } | null
}

type Worklist = { configured: boolean; switchedOff?: boolean; threshold: number; canReview: boolean; label: string; screenings: Screening[] }

const SYMPTOMS: Array<[string, string]> = [
  ['cough_2_weeks', 'Cough ≥ 2 weeks'],
  ['fever', 'Fever'],
  ['night_sweats', 'Night sweats'],
  ['weight_loss', 'Weight loss'],
  ['haemoptysis', 'Coughing blood'],
  ['contact', 'TB contact'],
]

const card = { background: 'var(--bg-elevated)', border: '1px solid var(--border-edge)' }
const pct = (n: number | null) => (n === null ? '—' : `${Math.round(n * 100)}`)

export default function TbScreeningPage() {
  const [list, setList] = useState<Worklist | null>(null)
  const [status, setStatus] = useState('pending')
  const [patient, setPatient] = useState<SelectedPatient | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [symptoms, setSymptoms] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string } | null>(null)

  const load = useCallback(async () => {
    const res = await fetch(`/api/hospital/tb-screening?status=${status}`, { credentials: 'include' })
    const data = await res.json().catch(() => null)
    if (res.ok && data) setList(data as Worklist)
  }, [status])

  useEffect(() => {
    void load()
  }, [load])

  async function submit() {
    if (!patient || !file) return
    setBusy(true)
    setMessage(null)
    const form = new FormData()
    form.append('image', file)
    form.append('patientId', patient.id)
    symptoms.forEach((s) => form.append('symptoms', s))
    const res = await fetch('/api/hospital/tb-screening', { method: 'POST', body: form, credentials: 'include' })
    const data = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) {
      setMessage({ tone: 'error', text: data.error ?? 'Screening failed.' })
    } else {
      setMessage({
        tone: data.aboveThreshold ? 'warn' : 'ok',
        text: `TB score ${pct(data.tbScore)} (threshold ${pct(data.threshold)}). ${data.nextStep}`,
      })
      setFile(null)
      setSymptoms([])
    }
    void load()
  }

  async function review(id: string, decision: 'presumptive_tb' | 'not_presumptive') {
    const res = await fetch(`/api/hospital/tb-screening/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision }),
      credentials: 'include',
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      setMessage({ tone: 'error', text: data.error ?? 'Could not save the decision.' })
    }
    void load()
  }

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-6" style={{ color: 'var(--text-primary)' }}>
      <header>
        <h1 className="font-display text-2xl">Chest X-ray TB screening</h1>
        <p className="mt-1 text-sm" style={{ color: 'var(--text-muted)' }}>
          Computer-aided detection for people aged 15 and over. A score above the facility threshold means presumptive TB: send sputum for GeneXpert. It never diagnoses or rules out TB.
        </p>
      </header>

      {list && !list.configured ? (
        <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-100">
          {list.switchedOff
            ? 'Chest X-ray screening has been switched off by the Synapse administrator. The worklist still shows past screenings.'
            : 'No CAD service is connected yet. The worklist still shows past screenings; new X-rays cannot be scored until the administrator adds one.'}
        </p>
      ) : null}

      <section className="space-y-3 rounded-xl p-4" style={card} aria-label="Screen an X-ray">
        <h2 className="text-sm font-semibold">Screen an X-ray</h2>
        {patient ? (
          <p className="text-sm">
            {patient.fullName} {patient.mrn ? <span style={{ color: 'var(--text-muted)' }}>· {patient.mrn}</span> : null}{' '}
            <button type="button" className="ml-2 text-xs underline" onClick={() => setPatient(null)}>change</button>
          </p>
        ) : (
          <PatientSearch onSelect={setPatient} />
        )}
        <input
          type="file"
          accept="image/jpeg,image/png,application/dicom,.dcm"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          className="block text-sm"
          aria-label="Chest X-ray image"
        />
        <fieldset className="flex flex-wrap gap-3 text-xs">
          <legend className="mb-1 text-xs" style={{ color: 'var(--text-muted)' }}>Symptoms (optional)</legend>
          {SYMPTOMS.map(([key, label]) => (
            <label key={key} className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={symptoms.includes(key)}
                onChange={(e) => setSymptoms((prev) => (e.target.checked ? [...prev, key] : prev.filter((s) => s !== key)))}
              />
              {label}
            </label>
          ))}
        </fieldset>
        <button
          type="button"
          disabled={!patient || !file || busy || list?.configured === false}
          onClick={submit}
          className="rounded-lg border border-violet-400/40 px-3 py-1.5 text-sm font-medium disabled:opacity-50"
        >
          {busy ? 'Screening…' : 'Screen'}
        </button>
        {message ? (
          <p className={`text-sm ${message.tone === 'error' ? 'text-rose-300' : message.tone === 'warn' ? 'text-amber-200' : 'text-emerald-200'}`}>{message.text}</p>
        ) : null}
      </section>

      <section className="space-y-3" aria-label="Worklist">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">Worklist</h2>
          <select value={status} onChange={(e) => setStatus(e.target.value)} className="rounded-md px-2 py-1 text-xs" style={card} aria-label="Filter">
            <option value="pending">Awaiting decision</option>
            <option value="presumptive_tb">Presumptive TB</option>
            <option value="not_presumptive">Not presumptive</option>
            <option value="all">All</option>
          </select>
        </div>
        {list?.screenings.length ? (
          <ul className="space-y-2">
            {list.screenings.map((s) => (
              <li key={s.id} className="rounded-xl p-3 text-sm" style={card}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-medium">
                      {s.patients?.full_name ?? 'Patient'} {s.patients?.mrn ? <span style={{ color: 'var(--text-muted)' }}>· {s.patients.mrn}</span> : null}
                    </p>
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {new Date(s.created_at).toLocaleString()} · {s.vendor}{s.model_version ? ` ${s.model_version}` : ''}
                      {s.symptoms.length ? ` · ${s.symptoms.length} symptom${s.symptoms.length === 1 ? '' : 's'}` : ''}
                    </p>
                  </div>
                  {s.status === 'failed' ? (
                    <span className="rounded-md bg-zinc-500/20 px-2 py-0.5 text-xs">Not scored ({s.failure})</span>
                  ) : (
                    <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${s.above_threshold ? 'bg-amber-500/20 text-amber-100' : 'bg-emerald-500/15 text-emerald-100'}`}>
                      TB score {pct(s.tb_score)} / threshold {pct(s.threshold)}
                    </span>
                  )}
                </div>
                {s.findings.length ? (
                  <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                    {s.findings.slice(0, 5).map((f) => `${f.label} ${pct(f.score)}`).join(' · ')}
                  </p>
                ) : null}
                {s.heatmap_url ? (
                  <a href={s.heatmap_url} target="_blank" rel="noreferrer noopener" className="mt-1 inline-block text-xs underline">Open heatmap</a>
                ) : null}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {s.review_status === 'pending' ? (
                    list.canReview ? (
                      <>
                        <button type="button" onClick={() => review(s.id, 'presumptive_tb')} className="rounded-md border border-amber-400/40 px-2 py-1 text-xs">Presumptive TB → GeneXpert</button>
                        <button type="button" onClick={() => review(s.id, 'not_presumptive')} className="rounded-md border border-zinc-400/40 px-2 py-1 text-xs">Not presumptive</button>
                      </>
                    ) : (
                      <span className="text-xs" style={{ color: 'var(--text-muted)' }}>Awaiting a clinician&apos;s decision</span>
                    )
                  ) : (
                    <span className="text-xs">
                      {s.review_status === 'presumptive_tb' ? 'Presumptive TB' : 'Not presumptive'}
                      {s.next_step ? ` · ${s.next_step}` : ''}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm" style={{ color: 'var(--text-muted)' }}>{list ? 'Nothing here.' : 'Loading…'}</p>
        )}
        {list?.label ? <p className="text-[11px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>{list.label}</p> : null}
      </section>
    </main>
  )
}
