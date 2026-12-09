"use client"

import { useRef, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { INCIDENT_SEVERITIES, INCIDENT_STATUSES, SEVERITY_HELP } from "./incident-model"

type Result = { ok: boolean; error?: string; message?: string }
const field = "mt-1 block w-full rounded-lg border border-slate-700 bg-[#07070A] px-3 py-2 text-sm text-slate-200"

function useSubmit(action: (fd: FormData) => Promise<Result>) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [note, setNote] = useState<Result | null>(null)
  const ref = useRef<HTMLFormElement>(null)
  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fd = new FormData(event.currentTarget)
    start(async () => {
      const result = await action(fd)
      setNote(result)
      if (result.ok) {
        ref.current?.reset()
        router.refresh()
      }
    })
  }
  const status = note ? (
    <p role="status" className={`text-xs ${note.ok ? "text-emerald-300" : "text-red-300"}`}>{note.ok ? note.message : note.error}</p>
  ) : null
  return { ref, pending, onSubmit, status }
}

export function OpenIncidentForm({ action }: { action: (fd: FormData) => Promise<Result> }) {
  const { ref, pending, onSubmit, status } = useSubmit(action)
  return (
    <form ref={ref} onSubmit={onSubmit} className="grid gap-3 md:grid-cols-2">
      <label className="text-xs text-slate-400 md:col-span-2">
        Title
        <input name="title" required maxLength={160} placeholder="Lab results not saving at hospitals" className={field} />
      </label>
      <label className="text-xs text-slate-400">
        Service
        <input name="service" maxLength={80} placeholder="web, pharmacy, lab, AI, database…" className={field} />
      </label>
      <label className="text-xs text-slate-400">
        Severity
        <select name="severity" defaultValue="SEV3" className={field}>
          {INCIDENT_SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {s}: {SEVERITY_HELP[s]}
            </option>
          ))}
        </select>
      </label>
      <label className="text-xs text-slate-400 md:col-span-2">
        Impact: who is affected and how
        <textarea name="impact" rows={2} maxLength={1000} className={field} />
      </label>
      <div className="flex items-center gap-3 md:col-span-2">
        <button type="submit" disabled={pending} className="rounded-lg bg-[#F97316] px-4 py-2 text-sm font-semibold text-black disabled:opacity-50">
          {pending ? "Opening…" : "Open incident"}
        </button>
        {status}
      </div>
    </form>
  )
}

export function UpdateIncidentForm({ id, current, action }: { id: string; current: string; action: (fd: FormData) => Promise<Result> }) {
  const { ref, pending, onSubmit, status } = useSubmit(action)
  const [next, setNext] = useState(current)
  return (
    <form ref={ref} onSubmit={onSubmit} className="mt-3 grid gap-2 border-t border-slate-800 pt-3 md:grid-cols-[12rem_1fr_auto]">
      <input type="hidden" name="id" value={id} />
      <select name="status" value={next} onChange={(e) => setNext(e.target.value)} className={field} aria-label="New status">
        {INCIDENT_STATUSES.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </select>
      <input name="note" required maxLength={1000} placeholder="What changed?" className={field} aria-label="Update note" />
      <button type="submit" disabled={pending} className="mt-1 rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-200 disabled:opacity-50">
        {pending ? "Posting…" : next === "RESOLVED" ? "Resolve" : "Post update"}
      </button>
      {next === "RESOLVED" ? (
        <textarea name="root_cause" required rows={2} maxLength={2000} placeholder="Root cause and fix" className={`${field} md:col-span-3`} aria-label="Root cause" />
      ) : null}
      <div className="md:col-span-3">{status}</div>
    </form>
  )
}
