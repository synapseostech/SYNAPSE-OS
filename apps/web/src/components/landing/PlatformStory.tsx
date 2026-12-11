import type { CSSProperties } from 'react'
import { CLINICAL_JOURNEY_STEPS, PLATFORM_CAPABILITIES, PRODUCTS } from '@synapse/config/manifest'
import { DEPLOYMENT_MODES, POSITIONING } from '@synapse/config/deployment-modes'
import { StatusBadge } from '../StatusBadge'
import { Eyebrow } from '../typography'

export function ConnectedJourney() {
  return (
    <div>
      <div className="mb-10 grid gap-4 lg:grid-cols-2 lg:items-end lg:gap-16">
        <div>
          <Eyebrow className="mb-4">Connected journey</Eyebrow>
          <h3 className="landing-subhead font-display text-balance">One patient. One identity. One record.</h3>
        </div>
        <p className="max-w-xl text-[0.9375rem] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          Registration, pathway, laboratory, prescription, pharmacy and follow-up share Synapse Core identity and
          Synapse Exchange events. This is the journey we are making real — not a list of two hundred features.
        </p>
      </div>
      <ol className="landing-journey">
        {CLINICAL_JOURNEY_STEPS.map((step, index) => (
          <li key={step.id}>
            <span className="landing-journey-num">{String(index + 1).padStart(2, '0')}</span>
            <p className="landing-journey-label">{step.label}</p>
          </li>
        ))}
      </ol>
    </div>
  )
}

const LAYERS = [
  { label: 'Patients / Professionals / Facilities', tone: 'var(--text-secondary)' },
  { label: 'MODE 1 Native — OS · Lab · Pharm · App', tone: 'var(--brand-orange)' },
  { label: 'MODE 2 Overlay — eAFYA · UgandaEMR · ALIS · other EMRs', tone: 'var(--brand-gold)' },
  { label: 'MODE 3 Network — HIE / labs / pharmacies / national systems', tone: 'var(--brand-teal)' },
  { label: 'SYNAPSE EXCHANGE — adapters, never undocumented production APIs', tone: 'var(--brand-teal)' },
  { label: 'SYNAPSE INTELLIGENCE — reasoning, ICD-11, pathways, claims', tone: 'var(--text-primary)' },
  { label: 'SYNAPSE CORE — identity, consent, audit, timeline', tone: 'var(--text-primary)' },
  { label: 'Longitudinal patient record · FHIR representation', tone: 'var(--text-secondary)' },
] as const

function Layer({ label, tone, kind }: { label: string; tone: string; kind?: 'edge' | 'mode' }) {
  return (
    <div className="landing-stack-row" data-kind={kind} style={{ color: tone, '--accent': tone } as CSSProperties}>
      {label}
    </div>
  )
}

/** Layered architecture: audience edge, three deployment modes, the shared kernel, the record. */
export function ArchitectureVisual() {
  const [audience, m1, m2, m3, exchange, intelligence, core, record] = LAYERS
  return (
    <div className="landing-stack">
      <Layer {...audience} kind="edge" />
      <Layer {...m1} kind="mode" />
      <Layer {...m2} kind="mode" />
      <Layer {...m3} kind="mode" />
      <div className="landing-stack-kernel">
        <Layer {...exchange} />
        <Layer {...intelligence} />
        <Layer {...core} />
      </div>
      <Layer {...record} kind="edge" />
    </div>
  )
}

export function DeploymentModes() {
  return (
    <div>
      <p className="mb-8 max-w-2xl text-[0.9375rem] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
        {POSITIONING.differentiator} {POSITIONING.notAClaim}
      </p>
      <div className="grid gap-4 md:grid-cols-3">
        {DEPLOYMENT_MODES.map((mode) => (
          <article key={mode.id} className="landing-card flex flex-col !p-6">
            <p className="font-mono text-[11px] uppercase tracking-[0.12em]" style={{ color: 'var(--brand-gold)' }}>
              Mode {mode.id}
            </p>
            <h3 className="mt-3 text-xl font-semibold tracking-tight">{mode.name}</h3>
            <p className="mt-1 text-sm font-semibold" style={{ color: 'var(--brand-orange)' }}>
              {mode.headline}
            </p>
            <p className="mt-3 flex-1 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {mode.summary}
            </p>
            <p
              className="mt-5 border-t pt-4 text-xs leading-relaxed"
              style={{ color: 'var(--text-muted)', borderColor: 'var(--lp-line)' }}
            >
              {mode.examples.join(' · ')}
            </p>
          </article>
        ))}
      </div>
    </div>
  )
}

export function ProductPlatformSplit() {
  return (
    <div className="grid gap-10 lg:grid-cols-2 lg:gap-12">
      <div>
        <Eyebrow className="mb-4">Products</Eyebrow>
        <h3 className="landing-subhead mb-6 font-display">What customers use</h3>
        <ul className="space-y-3">
          {PRODUCTS.map((item) => (
            <li key={item.id} className="landing-card !p-5">
              <div className="flex items-center justify-between gap-3">
                <p className="font-semibold tracking-tight">{item.name}</p>
                <StatusBadge status={item.status} />
              </div>
              <p className="mt-2 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                {item.publicClaim}
              </p>
              <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                {item.limitation}
              </p>
            </li>
          ))}
        </ul>
      </div>
      <div>
        <Eyebrow className="mb-4">Platform capabilities</Eyebrow>
        <h3 className="landing-subhead mb-6 font-display">What powers the products</h3>
        <ul className="space-y-3">
          {PLATFORM_CAPABILITIES.map((item) => (
            <li key={item.id} className="landing-card !p-5">
              <div className="flex items-center justify-between gap-3">
                <p className="font-semibold tracking-tight">{item.name}</p>
                <StatusBadge status={item.status} />
              </div>
              <p className="mt-2 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                {item.publicClaim}
              </p>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
