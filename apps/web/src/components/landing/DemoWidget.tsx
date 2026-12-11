'use client'

import { useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, ArrowRight, Sparkles } from 'lucide-react'

const CHIPS = [
  'Fever', 'Headache', 'Cough', 'Chest Pain',
  'Diarrhoea', 'Vomiting', 'Fatigue', 'Shortness of Breath',
  'Abdominal Pain', 'Sore Throat', 'Rash', 'Neck Stiffness',
]

type Differential = {
  condition: string
  confidence: 'high' | 'medium' | 'low'
  rationale: string
}

type DemoResult = {
  differentials: Differential[]
  red_flags: string[]
  suggested_workup: string[]
  clinical_note: string
  follow_up_questions?: string[]
  ai_provider?: string
  ai_model?: string
}

const CONF_COLOR = {
  high: 'var(--tone-green)',
  medium: 'var(--tone-gold)',
  low: 'var(--text-muted)',
}

export function DemoWidget() {
  const [symptoms, setSymptoms] = useState('')
  const [chips, setChips] = useState<string[]>([])
  const [age, setAge] = useState('')
  const [sex, setSex] = useState('unknown')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<DemoResult | null>(null)
  const [followUpAnswers, setFollowUpAnswers] = useState<Record<string, string>>({})
  const [round, setRound] = useState(0)

  function toggleChip(c: string) {
    setChips((prev) => (prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]))
  }

  const allSymptoms = [symptoms.trim(), ...chips].filter(Boolean).join(', ')
  const hasInput = allSymptoms.length > 0

  async function runDiagnosis(extraContext?: string) {
    if (!hasInput) return
    const isRefine = Boolean(extraContext)
    if (!isRefine) {
      setRound(0)
      setFollowUpAnswers({})
      setResult(null)
    }
    setLoading(true)
    setError('')
    try {
      const complaint = extraContext
        ? `${allSymptoms}. Additional context: ${extraContext}`
        : allSymptoms

      const res = await fetch('/api/demo/differential', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chiefComplaint: complaint,
          age: age ? Number(age) : undefined,
          sex,
          vitals: undefined,
          requestFollowUp: !isRefine,
        }),
      })
      const data = await res.json() as DemoResult & { error?: string }
      if (!res.ok) throw new Error(data.error ?? 'Demo unavailable')
      setResult(data)
      if (!isRefine && data.follow_up_questions?.length) {
        setRound(1)
      } else {
        setRound(2)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not run demo')
    } finally {
      setLoading(false)
    }
  }

  function refineWithAnswers() {
    const answers = Object.entries(followUpAnswers)
      .filter(([, v]) => v.trim())
      .map(([q, a]) => `${q}: ${a}`)
      .join('; ')
    void runDiagnosis(answers)
  }

  return (
    <div
      className="landing-preview mx-auto max-w-3xl"
    >
      <div
        className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-6"
        style={{ borderBottom: '1px solid var(--lp-line)', background: 'color-mix(in srgb, var(--bg-elevated) 70%, transparent)' }}
      >
        <div>
          <p className="font-display text-base font-bold">AI clinical decision support</p>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
            Uganda Clinical Guidelines · East Africa endemic disease priors
          </p>
        </div>
        <div
          className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold"
          style={{ background: 'color-mix(in srgb, var(--brand-teal) 12%, transparent)', color: 'var(--brand-teal)', border: '1px solid color-mix(in srgb, var(--brand-teal) 30%, transparent)' }}
        >
          <Sparkles className="h-3.5 w-3.5" aria-hidden />
          Live demo
        </div>
      </div>

      <div className="space-y-5 p-5 sm:p-6">
        <textarea
          value={symptoms}
          onChange={(e) => setSymptoms(e.target.value)}
          placeholder='Chief complaint, e.g. "Fever 3 days, headache, neck stiffness"'
          rows={2}
          aria-label="Chief complaint"
          className="landing-input resize-none !p-4"
        />

        <div className="flex flex-wrap gap-2">
          {CHIPS.map((chip) => {
            const on = chips.includes(chip)
            return (
              <button
                key={chip}
                type="button"
                onClick={() => toggleChip(chip)}
                aria-pressed={on}
                className="landing-chip"
              >
                {chip}
              </button>
            )
          })}
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <input
            type="number"
            min={0}
            max={120}
            value={age}
            onChange={(e) => setAge(e.target.value)}
            placeholder="Age"
            aria-label="Age"
            className="landing-input"
          />
          <select
            value={sex}
            onChange={(e) => setSex(e.target.value)}
            aria-label="Sex"
            className="landing-input"
          >
            <option value="unknown">Sex</option>
            <option value="male">Male</option>
            <option value="female">Female</option>
          </select>
          <button
            type="button"
            onClick={() => void runDiagnosis()}
            disabled={!hasInput || loading}
            className="landing-btn-primary col-span-2 min-h-[2.75rem] disabled:opacity-50 sm:col-span-1"
          >
            {loading ? 'Analysing…' : 'Analyse'}
          </button>
        </div>

        {result?.follow_up_questions && round === 1 ? (
          <div className="space-y-3 rounded-xl p-4" style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-gold)' }}>
            <p className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--brand-gold)' }}>
              Precision questions to sharpen the differential
            </p>
            {result.follow_up_questions.map((q) => (
              <div key={q}>
                <p className="mb-1 text-xs" style={{ color: 'var(--text-secondary)' }}>{q}</p>
                <input
                  value={followUpAnswers[q] ?? ''}
                  onChange={(e) => setFollowUpAnswers((prev) => ({ ...prev, [q]: e.target.value }))}
                  aria-label={q}
                  className="landing-input"
                />
              </div>
            ))}
            <button
              type="button"
              onClick={refineWithAnswers}
              disabled={loading}
              className="landing-btn-primary w-full"
              style={{ background: 'var(--brand-teal)' }}
            >
              Refine diagnosis with answers
            </button>
          </div>
        ) : null}

        {error ? <p className="text-sm" role="alert" style={{ color: 'var(--tone-red)' }}>{error}</p> : null}

        {result && round >= 1 ? (
          <div className="space-y-4">
            {result.ai_provider ? (
              <p className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                Powered by {result.ai_provider}
                {result.ai_model ? ` · ${result.ai_model}` : ''}
              </p>
            ) : null}
            {result.clinical_note ? (
              <p className="text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>{result.clinical_note}</p>
            ) : null}
            <div className="space-y-2">
              {result.differentials?.slice(0, 5).map((d) => (
                <div
                  key={d.condition}
                  className="flex items-start justify-between gap-3 rounded-lg px-3 py-2.5"
                  style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)' }}
                >
                  <div>
                    <p className="text-sm font-semibold">{d.condition}</p>
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{d.rationale}</p>
                  </div>
                  <span className="text-[10px] font-bold uppercase" style={{ color: CONF_COLOR[d.confidence] }}>
                    {d.confidence}
                  </span>
                </div>
              ))}
            </div>
            {result.red_flags?.length ? (
              <div className="flex gap-2 rounded-lg p-3 text-xs" style={{ background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)' }}>
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" />
                <span style={{ color: 'var(--text-secondary)' }}>{result.red_flags.join(' · ')}</span>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-3 pt-2">
              <a
                href="https://demo.synapseos.tech"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-sm font-semibold"
                style={{ color: 'var(--brand-orange)' }}
              >
                Full demo workspace <ArrowRight className="h-4 w-4" />
              </a>
              <Link href="/signup/patient" className="text-sm font-semibold" style={{ color: 'var(--brand-teal)' }}>
                Create account to save results →
              </Link>
            </div>
          </div>
        ) : null}

        <p className="text-center text-xs" style={{ color: 'var(--text-muted)' }}>
          Decision support only, not a diagnosis. A qualified clinician must confirm all clinical decisions.
        </p>
      </div>
    </div>
  )
}
