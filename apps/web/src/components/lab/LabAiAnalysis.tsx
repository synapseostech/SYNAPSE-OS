"use client"

import { useState } from "react"

type Analysis = {
  summary?: string
  abnormal_findings?: string[]
  critical_findings?: string[]
  possible_relevance?: string
  suggested_follow_up?: string
  caveats?: string[]
  trend?: string
  confidence?: number
}

type Finding = { id: string; severity: "critical" | "significant" | "info"; text: string; followUp?: string }

type Reply = {
  analysis?: Analysis
  findings?: Finding[]
  label?: string
  unavailable?: boolean
  error?: string
  interpretationId?: string | null
  provider?: string
  model?: string | null
  fallback?: boolean
}

const SEVERITY_STYLE: Record<Finding["severity"], string> = {
  critical: "border-red-500/40 bg-red-500/10 text-red-200",
  significant: "border-amber-500/40 bg-amber-500/10 text-amber-100",
  info: "border-sky-500/30 bg-sky-500/5 text-sky-100",
}

/**
 * Rule findings plus an AI explanation for a result and the rest of its panel.
 * A scientist can accept or reject the explanation; that judges the text only
 * and never verifies or releases a result.
 */
export function LabAiAnalysis({ resultId, stagingId }: { resultId?: string; stagingId?: string }) {
  const [reply, setReply] = useState<Reply | null>(null)
  const [unavailable, setUnavailable] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState<{ status?: "accepted" | "rejected"; error?: string; busy?: boolean }>({})

  async function run() {
    setBusy(true)
    setUnavailable(null)
    setReview({})
    try {
      const response = await fetch("/api/lab/interpretation", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ resultId, stagingId }),
      })
      const data = (await response.json().catch(() => ({}))) as Reply
      if (data.unavailable || !response.ok) {
        setUnavailable(data.error ?? data.label ?? "AI assistance unavailable")
        setReply(null)
        return
      }
      setReply(data)
    } catch {
      setUnavailable("AI assistance unavailable")
    } finally {
      setBusy(false)
    }
  }

  async function decide(decision: "accepted" | "rejected") {
    if (!reply?.interpretationId) return
    setReview({ busy: true })
    const response = await fetch("/api/lab/interpretation", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ interpretationId: reply.interpretationId, decision }),
    }).catch(() => null)
    const data = (await response?.json().catch(() => ({}))) as { error?: string } | undefined
    if (!response?.ok) setReview({ error: data?.error ?? "Could not save the review" })
    else setReview({ status: decision })
  }

  const analysis = reply?.analysis
  const findings = reply?.findings ?? []

  return (
    <section className="mt-4 rounded-xl border border-violet-500/30 bg-violet-500/5 p-4" aria-label="Synapse AI — Result Analysis">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-violet-200">Synapse AI — Result Analysis</h2>
          <p className="mt-1 text-xs text-muted-color">AI decision support only. Does not verify or release results.</p>
        </div>
        <button type="button" disabled={busy} onClick={run} className="rounded-lg border border-violet-400/40 px-3 py-1.5 text-xs font-medium text-violet-100 disabled:opacity-50">
          {busy ? "Analysing…" : reply ? "Analyse again" : "Analyse"}
        </button>
      </div>
      {unavailable ? <p className="mt-3 text-sm text-amber-300">{unavailable}</p> : null}
      {reply && analysis ? (
        <div className="mt-3 space-y-3 text-sm">
          {findings.length ? (
            <ul className="space-y-1.5" aria-label="Rule findings">
              {findings.map((f) => (
                <li key={f.id} className={`rounded-lg border px-3 py-2 ${SEVERITY_STYLE[f.severity]}`}>
                  <span className="mr-2 text-[10px] font-semibold uppercase tracking-wide">{f.severity}</span>
                  {f.text}
                  {f.followUp ? <span className="block text-xs opacity-80">{f.followUp}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-color">No rule-based abnormality found.</p>
          )}
          <div>
            <p>{analysis.summary}</p>
            {analysis.possible_relevance ? <p className="mt-1 text-muted-color">{analysis.possible_relevance}</p> : null}
            {analysis.suggested_follow_up ? <p className="mt-1 text-xs text-muted-color">Follow-up: {analysis.suggested_follow_up}</p> : null}
            {analysis.caveats?.length ? <p className="mt-1 text-xs text-muted-color">Caveats: {analysis.caveats.join("; ")}</p> : null}
            {analysis.trend ? <p className="mt-1 text-xs text-muted-color">{analysis.trend}</p> : null}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-violet-500/20 pt-2">
            <p className="text-[11px] text-violet-300">
              {reply.fallback ? "Rules only (AI unavailable)" : `Explained by ${reply.provider}${reply.model ? ` · ${reply.model}` : ""}`}
            </p>
            {reply.interpretationId ? (
              review.status ? (
                <p className="text-xs text-violet-200">Scientist review: {review.status}</p>
              ) : (
                <div className="flex gap-2">
                  <button type="button" disabled={review.busy} onClick={() => decide("accepted")} className="rounded-lg border border-emerald-400/40 px-2.5 py-1 text-xs text-emerald-100 disabled:opacity-50">
                    Accept explanation
                  </button>
                  <button type="button" disabled={review.busy} onClick={() => decide("rejected")} className="rounded-lg border border-rose-400/40 px-2.5 py-1 text-xs text-rose-100 disabled:opacity-50">
                    Reject
                  </button>
                </div>
              )
            ) : null}
          </div>
          {review.error ? <p className="text-xs text-amber-300">{review.error}</p> : null}
          {reply.label ? <p className="text-[11px] uppercase tracking-wide text-violet-300">{reply.label}</p> : null}
        </div>
      ) : null}
    </section>
  )
}
