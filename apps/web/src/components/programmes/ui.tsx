'use client'

import type { ReactNode } from 'react'

export const inputClass = 'mt-1 block w-full rounded-lg border border-subtle bg-surface px-2 py-1.5 text-sm'
export const buttonClass = 'rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white disabled:opacity-50'
export const quietButtonClass = 'rounded-lg border border-subtle px-3 py-1 text-xs disabled:opacity-50'

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="text-xs text-muted-color">
      {label}
      {children}
      {hint ? <span className="mt-0.5 block text-[11px]">{hint}</span> : null}
    </label>
  )
}

export function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: 'warn' | 'bad' | 'good' }) {
  const colour = tone === 'bad' ? 'text-red-700 dark:text-red-300' : tone === 'warn' ? 'text-amber-700 dark:text-amber-300' : tone === 'good' ? 'text-emerald-700 dark:text-emerald-300' : ''
  return (
    <div className="rounded-xl border border-subtle px-4 py-3">
      <p className="text-xs text-muted-color">{label}</p>
      <p className={`mt-1 text-xl font-semibold ${colour}`}>{value}</p>
    </div>
  )
}

export function Badge({ children, tone }: { children: ReactNode; tone?: 'warn' | 'bad' | 'good' | 'muted' }) {
  const colour =
    tone === 'bad'
      ? 'bg-red-500/15 text-red-700 dark:text-red-300'
      : tone === 'warn'
        ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
        : tone === 'good'
          ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
          : 'bg-overlay text-muted-color'
  return <span className={`inline-block rounded px-2 py-0.5 text-[11px] font-medium ${colour}`}>{children}</span>
}

export function Notice({ text, error }: { text: string | null; error?: boolean }) {
  if (!text) return null
  return (
    <p role={error ? 'alert' : 'status'} className={`mt-3 rounded-lg px-3 py-2 text-xs ${error ? 'bg-red-500/10 text-red-800 dark:text-red-200' : 'bg-overlay/60'}`}>
      {text}
    </p>
  )
}

export function today(): string {
  return new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export async function api<T = Record<string, unknown>>(url: string, init?: { method?: string; body?: unknown }): Promise<{ ok: true; data: T } | { ok: false; error: string; status: number }> {
  try {
    const res = await fetch(url, {
      method: init?.method ?? 'GET',
      credentials: 'include',
      headers: init?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    })
    const data = await res.json().catch(() => ({}))
    if (res.ok) return { ok: true, data: data as T }
    const message =
      res.status === 403 && data?.error === 'module_disabled'
        ? 'This programme is not switched on for your facility. Ask Synapse to enable it.'
        : res.status === 403
          ? 'Your role cannot do this.'
          : typeof data?.error === 'string'
            ? data.error
            : 'Something went wrong. Try again.'
    return { ok: false, error: message, status: res.status }
  } catch {
    return { ok: false, error: 'No connection. Try again.', status: 0 }
  }
}

/** Drops empty strings so optional fields are left out of the request. */
export function compact<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v !== undefined && v !== null && !(typeof v === 'number' && Number.isNaN(v)))) as Partial<T>
}
