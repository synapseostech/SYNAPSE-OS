'use client'

import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Loader2, Mic, Sparkles, Square, Trash2 } from 'lucide-react'

export type ScribeFieldKey =
  | 'hpi'
  | 'ros'
  | 'pmh'
  | 'medications'
  | 'allergies'
  | 'familySocial'
  | 'examination'
  | 'assessment'
  | 'plan'

const LABELS: Record<ScribeFieldKey, string> = {
  hpi: 'History of presenting complaint',
  ros: 'Review of systems',
  pmh: 'Past medical history',
  medications: 'Current medicines',
  allergies: 'Allergies',
  familySocial: 'Family & social',
  examination: 'Examination',
  assessment: 'Assessment',
  plan: 'Plan',
}

// Vercel refuses request bodies over 4.5 MB. At 32 kbps, 15 minutes is about
// 3.6 MB, which leaves room for browsers that overshoot the bitrate.
const MAX_SECONDS = 15 * 60
const MAX_UPLOAD_BYTES = 4_300_000

type Draft = Partial<Record<ScribeFieldKey, string>>
type Result = { sessionId: string | null; transcript: string; draft: Draft; model: string }

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined
  for (const type of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']) {
    if (MediaRecorder.isTypeSupported(type)) return type
  }
  return undefined
}

function clock(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/**
 * Ambient scribe for the consultation screen. Records with the patient's
 * agreement, sends the audio for transcription and an AI draft, then lets the
 * clinician copy each drafted section into the write-up. Nothing is saved
 * until a section is used; the write-up's own autosave then takes over.
 */
export function ScribePanel({
  encounterId,
  disabled,
  onUse,
}: {
  encounterId: string
  disabled?: boolean
  onUse: (field: ScribeFieldKey, text: string) => void
}) {
  const [consent, setConsent] = useState(false)
  const [recording, setRecording] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [used, setUsed] = useState<Set<ScribeFieldKey>>(new Set())
  const [mode, setMode] = useState<'record' | 'paste'>('record')
  const [pasted, setPasted] = useState('')
  const [showTranscript, setShowTranscript] = useState(false)
  const recorder = useRef<MediaRecorder | null>(null)
  const chunks = useRef<Blob[]>([])
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(
    () => () => {
      if (timer.current) clearInterval(timer.current)
      recorder.current?.stream.getTracks().forEach((t) => t.stop())
    },
    [],
  )

  const receive = async (res: Response | null) => {
    const body = (await res?.json().catch(() => null)) as (Result & { error?: string }) | null
    if (!res?.ok || !body || body.error) {
      setError(body?.error ?? 'The scribe could not reach the server. Try again.')
      return
    }
    setResult(body)
    setUsed(new Set())
  }

  const send = async (audio: Blob) => {
    if (audio.size > MAX_UPLOAD_BYTES) {
      setError('The recording is too large to upload. Record shorter parts, or paste a transcript.')
      return
    }
    setBusy(true)
    setError(null)
    const form = new FormData()
    const ext = audio.type.includes('mp4') ? 'mp4' : audio.type.includes('ogg') ? 'ogg' : 'webm'
    form.append('audio', audio, `consultation.${ext}`)
    form.append('consent', 'true')
    const res = await fetch(`/api/opd/encounters/${encounterId}/scribe`, { method: 'POST', credentials: 'include', body: form }).catch(() => null)
    await receive(res)
    setBusy(false)
  }

  const start = async () => {
    setError(null)
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('This browser cannot record audio. Use Paste transcript instead.')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      const mimeType = pickMimeType()
      const rec = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 32_000 } : { audioBitsPerSecond: 32_000 })
      chunks.current = []
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.current.push(e.data)
      }
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop())
        const blob = new Blob(chunks.current, { type: rec.mimeType || 'audio/webm' })
        void send(blob)
      }
      rec.start(1000)
      recorder.current = rec
      setSeconds(0)
      setRecording(true)
      timer.current = setInterval(() => {
        setSeconds((s) => {
          if (s + 1 >= MAX_SECONDS) stop()
          return s + 1
        })
      }, 1000)
    } catch {
      setError('Microphone access was refused. Allow it in the browser, or paste a transcript.')
    }
  }

  function stop() {
    if (timer.current) clearInterval(timer.current)
    timer.current = null
    setRecording(false)
    if (recorder.current?.state === 'recording') recorder.current.stop()
  }

  const submitPasted = async () => {
    setBusy(true)
    setError(null)
    const res = await fetch(`/api/opd/encounters/${encounterId}/scribe`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transcript: pasted, consent: true }),
    }).catch(() => null)
    await receive(res)
    setBusy(false)
  }

  const mark = (status: 'applied' | 'discarded') => {
    if (!result?.sessionId) return
    void fetch(`/api/opd/encounters/${encounterId}/scribe`, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: result.sessionId, status }),
    }).catch(() => null)
  }

  const use = (field: ScribeFieldKey) => {
    const text = result?.draft[field]
    if (!text) return
    onUse(field, text)
    const next = new Set(used).add(field)
    setUsed(next)
    if (used.size === 0) mark('applied')
  }

  const useAll = () => {
    if (!result) return
    for (const [field, text] of Object.entries(result.draft) as [ScribeFieldKey, string][]) {
      if (text && !used.has(field)) onUse(field, text)
    }
    setUsed(new Set(Object.keys(result.draft) as ScribeFieldKey[]))
    if (used.size === 0) mark('applied')
  }

  const discard = () => {
    if (used.size === 0) mark('discarded')
    setResult(null)
    setUsed(new Set())
  }

  const drafted = result ? (Object.entries(result.draft) as [ScribeFieldKey, string][]).filter(([, t]) => t) : []

  return (
    <div className="clinical-card p-4" aria-label="AI scribe">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-primary-color">
          <Sparkles className="h-4 w-4 text-orange" aria-hidden /> AI scribe
        </h2>
        {!result && !recording && (
          <div className="flex gap-1 text-xs" role="tablist">
            {(['record', 'paste'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => setMode(m)}
                className={`rounded-lg px-2 py-1 ${mode === m ? 'bg-orange-500/10 font-semibold text-orange' : 'text-muted-color'}`}
              >
                {m === 'record' ? 'Record' : 'Paste transcript'}
              </button>
            ))}
          </div>
        )}
      </div>

      {!result && (
        <>
          <label className="mb-3 flex items-start gap-2 text-xs text-secondary-color">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} disabled={recording || busy || disabled} className="mt-0.5" />
            <span>The patient agreed to this consultation being recorded and drafted by AI. The audio is not kept.</span>
          </label>

          {mode === 'record' ? (
            <div className="flex items-center gap-3">
              {recording ? (
                <button type="button" onClick={stop} className="btn-primary inline-flex min-h-11 items-center gap-2 !bg-red-600 !px-4">
                  <Square className="h-4 w-4" aria-hidden /> Stop and draft
                </button>
              ) : (
                <button
                  type="button"
                  onClick={start}
                  disabled={!consent || busy || disabled}
                  className="btn-primary inline-flex min-h-11 items-center gap-2 !px-4 disabled:opacity-50"
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Mic className="h-4 w-4" aria-hidden />}
                  {busy ? 'Drafting…' : 'Start recording'}
                </button>
              )}
              {recording && (
                <span className="flex items-center gap-2 font-mono text-sm text-primary-color" aria-live="polite">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-red-600" aria-hidden /> {clock(seconds)}
                </span>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <textarea
                value={pasted}
                onChange={(e) => setPasted(e.target.value)}
                rows={5}
                placeholder="Paste or type what was said in the consultation…"
                className="w-full rounded-xl border border-subtle bg-transparent p-2 text-sm text-primary-color"
                disabled={busy || disabled}
              />
              <button
                type="button"
                onClick={submitPasted}
                disabled={!consent || busy || disabled || pasted.trim().length < 20}
                className="btn-primary inline-flex min-h-11 items-center gap-2 !px-4 disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Sparkles className="h-4 w-4" aria-hidden />}
                {busy ? 'Drafting…' : 'Draft the write-up'}
              </button>
            </div>
          )}
        </>
      )}

      {error && (
        <p role="alert" className="mt-2 text-xs text-red-600">
          {error}
        </p>
      )}

      {result && (
        <div className="space-y-3">
          <p className="text-xs text-muted-color">AI draft. Check every line before you use it. Nothing is in the note until you press Use.</p>
          {drafted.length === 0 && <p className="text-sm text-secondary-color">Nothing clinical was found in the recording.</p>}
          {drafted.map(([field, text]) => (
            <div key={field} className="rounded-xl border border-subtle p-2">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-secondary-color">{LABELS[field]}</span>
                <button
                  type="button"
                  onClick={() => use(field)}
                  disabled={used.has(field) || disabled}
                  className="inline-flex min-h-9 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-orange disabled:text-muted-color"
                >
                  {used.has(field) ? <Check className="h-3.5 w-3.5" aria-hidden /> : null}
                  {used.has(field) ? 'Used' : 'Use'}
                </button>
              </div>
              <p className="whitespace-pre-wrap text-sm text-primary-color">{text}</p>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            {drafted.length > 0 && (
              <button type="button" onClick={useAll} disabled={disabled || used.size === drafted.length} className="btn-primary inline-flex min-h-11 items-center gap-2 !px-4 disabled:opacity-50">
                <Check className="h-4 w-4" aria-hidden /> Use all
              </button>
            )}
            <button type="button" onClick={discard} className="inline-flex min-h-11 items-center gap-2 rounded-xl px-3 text-sm text-secondary-color">
              <Trash2 className="h-4 w-4" aria-hidden /> {used.size ? 'Close' : 'Discard'}
            </button>
            <button type="button" onClick={() => setShowTranscript((v) => !v)} className="ml-auto inline-flex min-h-11 items-center gap-1 text-xs text-muted-color">
              Transcript <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showTranscript ? 'rotate-180' : ''}`} aria-hidden />
            </button>
          </div>
          {showTranscript && <p className="max-h-48 overflow-auto whitespace-pre-wrap rounded-xl bg-orange-500/5 p-2 text-xs text-secondary-color">{result.transcript}</p>}
          <p className="text-[10px] text-muted-color">Drafted by {result.model}</p>
        </div>
      )}
    </div>
  )
}
