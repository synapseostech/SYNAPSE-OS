'use client'
import { useState } from 'react'

export function NewsletterForm() {
  const [email, setEmail] = useState('')
  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle')

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!email.includes('@')) return
    setStatus('loading')
    try {
      const res = await fetch('/api/newsletter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim().toLowerCase() }),
      })
      if (!res.ok) throw new Error()
      setStatus('success')
      setEmail('')
    } catch {
      setStatus('error')
    }
  }

  if (status === 'success') {
    return (
      <div className="py-2 text-center" role="status" style={{ animation: 'fadeInUp 0.4s ease forwards' }}>
        <div
          className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-full text-xl"
          style={{
            background: 'color-mix(in srgb, var(--tone-green) 14%, transparent)',
            border: '1px solid color-mix(in srgb, var(--tone-green) 32%, transparent)',
            color: 'var(--tone-green)',
          }}
        >
          ✓
        </div>
        <p className="font-display text-base font-semibold" style={{ color: 'var(--tone-green)' }}>
          You&apos;re on the list.
        </p>
        <p className="mt-1 text-sm" style={{ color: 'var(--text-muted)' }}>
          We&apos;ll notify you about new features, pilots, and releases.
        </p>
      </div>
    )
  }

  return (
    <form onSubmit={handleSubmit} className="mx-auto w-full max-w-md">
      <div className="flex flex-col gap-2 min-[420px]:flex-row">
        <input
          type="email"
          aria-label="Email address"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="your@email.com"
          required
          className="landing-input flex-1"
        />
        <button type="submit" disabled={status === 'loading'} className="landing-btn-primary min-h-[2.75rem] px-5 disabled:opacity-70">
          {status === 'loading' ? '…' : 'Subscribe'}
        </button>
      </div>
      {status === 'error' && (
        <p className="mt-2 text-center text-xs" role="alert" style={{ color: 'var(--tone-red)' }}>
          Something went wrong. Please try again.
        </p>
      )}
    </form>
  )
}
