import Link from 'next/link'
import type { CSSProperties } from 'react'
import { ArrowRight, Building2, Check, FlaskConical, Pill, Shield, Stethoscope } from 'lucide-react'
import { PUBLIC_STORY, HEADLINE_METRICS } from '@synapse/config/manifest'
import { AvatarCluster } from './AvatarCluster'
import { DisplayHeading, Eyebrow } from '../typography'

const COMPLIANCE = [
  'ICD-11 2026 (development)',
  'DPPA 2019 aligned',
  'Postgres RLS',
  'Clinician-in-the-loop AI',
  'Audit logging',
  'FHIR flagship (development)',
]

const PREVIEW_CARDS = [
  {
    icon: Stethoscope,
    title: 'OPD & encounters',
    metric: 'Queue → consult → bill',
    detail: 'Signed notes, ICD-11, fee schedules',
    accent: 'var(--tone-orange)',
    bars: [40, 65, 52, 80, 72],
  },
  {
    icon: FlaskConical,
    title: 'Lab',
    metric: 'Order → result → verify',
    detail: 'Orders, results, and verification workflows',
    accent: 'var(--tone-gold)',
    bars: [55, 38, 70, 60, 85],
  },
  {
    icon: Pill,
    title: 'Pharmacy & revenue',
    metric: 'FEFO · dispense · receipts',
    detail: 'Batch stock, dispense bridge, and receipts',
    accent: 'var(--tone-green)',
    bars: [62, 74, 58, 88, 79],
  },
]

const LIVE_SURFACES = [
  { label: 'AI diagnostic demo', href: 'https://demo.synapseos.tech', status: 'Demo' },
  { label: 'Pharmacy POS', href: 'https://pharm.synapseos.tech', status: 'Candidate' },
  { label: 'Android APK', href: '/download/android', status: 'Download' },
  { label: 'Personal health app', href: 'https://app.synapseos.tech', status: 'Sign up' },
]

const enter = (delay: number) => ({ '--enter-delay': `${delay}s` }) as CSSProperties

/**
 * Server-rendered hero: the headline paints with the HTML, with no
 * hydration gate on LCP. Entrance motion is CSS-only and skipped for
 * reduced motion; the headline itself never animates.
 */
export function LandingHero() {
  return (
    <section className="landing-hero" aria-labelledby="landing-hero-title">
      <div className="landing-hero-bg" aria-hidden />
      <div className="landing-hero-grid" aria-hidden />
      <div className="landing-container landing-hero-layout">
        <div>
          <Eyebrow className="mb-6">
            <span className="landing-live-dot" aria-hidden />
            Health management platform · Kampala, Uganda
          </Eyebrow>

          <DisplayHeading id="landing-hero-title" size="xl" className="landing-hero-title mb-6">
            {PUBLIC_STORY.heroTitle}
          </DisplayHeading>

          <p className="landing-hero-lead mb-8">{PUBLIC_STORY.heroSupport}</p>

          <div className="landing-hero-ctas landing-enter mb-4" style={enter(0.05)}>
            <a
              href="https://demo.synapseos.tech"
              target="_blank"
              rel="noopener noreferrer"
              className="landing-btn-primary landing-btn-lg"
            >
              Open live demo
              <ArrowRight className="h-4 w-4" aria-hidden />
            </a>
            <Link href="/apply" className="landing-btn-secondary landing-btn-lg">
              <Building2 className="h-4 w-4" style={{ color: 'var(--brand-gold)' }} aria-hidden />
              Apply for pilot
            </Link>
            <a href="#pharm" className="landing-btn-secondary landing-btn-lg">
              <Pill className="h-4 w-4" style={{ color: 'var(--brand-teal)' }} aria-hidden />
              Get Synapse Pharm
            </a>
            <Link href="#platform" className="landing-btn-secondary landing-btn-lg">
              Explore the platform
            </Link>
          </div>
          <p className="mb-10 text-caption" style={{ color: 'var(--text-muted)' }}>
            Preview APK for staff &amp; pharmacy roles · sideload on Android · updates via Expo builds
          </p>

          <div className="landing-enter mb-8" style={enter(0.12)}>
            <AvatarCluster />
          </div>

          <ul className="landing-compliance landing-enter mb-10" style={enter(0.16)}>
            {COMPLIANCE.map((item) => (
              <li key={item}>
                <span className="landing-check" aria-hidden>
                  <Check className="h-3 w-3" strokeWidth={3} />
                </span>
                <span>{item}</span>
              </li>
            ))}
          </ul>

          <div className="landing-stat-row landing-enter" style={enter(0.2)}>
            {HEADLINE_METRICS.map((stat) => (
              <div key={stat.id} className="landing-stat-cell">
                <p className="landing-stat-value font-display">{stat.value}</p>
                <p className="mt-1 text-caption leading-snug" style={{ color: 'var(--text-muted)' }}>
                  {stat.label}
                </p>
              </div>
            ))}
          </div>
        </div>

        <div className="landing-preview-wrap landing-enter mx-auto w-full max-w-xl lg:max-w-none" style={enter(0.1)}>
          <div className="landing-preview">
            <div className="landing-preview-chrome" aria-hidden>
              <span />
              <span />
              <span />
              <i />
            </div>
            <div className="landing-preview-body">
              <div className="landing-preview-header">
                <div>
                  <p className="type-overline" style={{ color: 'var(--text-muted)' }}>
                    Clinical operating layer
                  </p>
                  <p className="mt-1 text-[0.9375rem] font-semibold tracking-tight">Mulago General · Tenant dashboard</p>
                </div>
                <span className="landing-status-pill">
                  <span className="landing-status-dot" aria-hidden />
                  Synced
                </span>
              </div>

              <div className="landing-preview-flow">
                {PREVIEW_CARDS.map((card) => (
                  <div key={card.title} className="landing-preview-card" style={{ '--accent': card.accent } as CSSProperties}>
                    <span className="landing-icon-tile" aria-hidden>
                      <card.icon className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold">{card.title}</p>
                      <p className="text-xs font-semibold" style={{ color: card.accent }}>
                        {card.metric}
                      </p>
                      <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                        {card.detail}
                      </p>
                    </div>
                    <span className="landing-preview-meter" aria-hidden>
                      {card.bars.map((h, i) => (
                        <span key={i} style={{ height: `${h}%` }} />
                      ))}
                    </span>
                  </div>
                ))}
              </div>

              <div className="landing-preview-note">
                <Shield className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--brand-gold)' }} aria-hidden />
                <span>AI suggestions require clinician review. They are never auto-submitted to the chart.</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="landing-container">
        <div className="landing-try">
          <span className="mr-1 text-xs font-semibold uppercase tracking-[0.14em]" style={{ color: 'var(--text-muted)' }}>
            Try now
          </span>
          {LIVE_SURFACES.map((s) => (
            <a
              key={s.label}
              href={s.href}
              target={s.href.startsWith('http') ? '_blank' : undefined}
              rel={s.href.startsWith('http') ? 'noopener noreferrer' : undefined}
              className="landing-chip-link"
            >
              {s.label}
              <span className="landing-chip-badge">{s.status}</span>
            </a>
          ))}
        </div>
      </div>
    </section>
  )
}
