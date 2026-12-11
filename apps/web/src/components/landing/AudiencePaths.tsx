import Link from 'next/link'
import type { CSSProperties } from 'react'
import { ArrowRight, Heart, Pill, Stethoscope, Building2 } from 'lucide-react'
import { SynapseLogo } from '../../components/SynapseLogo'
import { Eyebrow, LeadText } from '../typography'
import { Reveal } from './Reveal'

const PATHS = [
  {
    icon: Building2,
    eyebrow: 'Hospitals & clinics',
    title: 'Onboard your facility',
    body: 'Apply for a pilot. We provision your subdomain, admin account, departments, and staff invites.',
    cta: 'Apply for hospital pilot',
    href: '/apply',
    accent: 'var(--tone-orange)',
  },
  {
    icon: Pill,
    eyebrow: 'Pharmacies',
    title: 'Onboard your pharmacy',
    body: 'Inventory, FEFO batches, POS receipts, and refill requests, live at pharm.synapseos.tech.',
    cta: 'Apply for pharmacy',
    href: '/apply/pharmacy',
    accent: 'var(--tone-green)',
  },
  {
    icon: Heart,
    eyebrow: 'Everyday users',
    title: 'Your personal health account',
    body: 'Track visits, medications, lab results, habits, and telemedicine. Free to start.',
    cta: 'Create health account',
    href: '/signup/patient',
    accent: 'var(--tone-teal)',
  },
  {
    icon: Stethoscope,
    eyebrow: 'Health professionals',
    title: 'Join as a verified clinician',
    body: 'Offer telemedicine and consultancy, access clinical tools, and use the same personal dashboard.',
    cta: 'Join as professional',
    href: '/signup/professional',
    accent: 'var(--tone-gold)',
  },
]

export function AudiencePaths() {
  return (
    <section id="get-started" className="landing-section" aria-labelledby="get-started-title">
      <div className="landing-container">
        <div className="landing-section-head landing-reveal" data-split="true">
          <div>
            <Eyebrow variant="section">Who it&apos;s for</Eyebrow>
            <h2 id="get-started-title" className="landing-section-title font-display text-balance">
              Four ways into Synapse
            </h2>
          </div>
          <LeadText className="lg:justify-self-end">
            Facilities apply for onboarding. People self-register. One login can later link staff membership at a
            hospital or pharmacy without losing personal health features.
          </LeadText>
        </div>

        <Reveal className="grid gap-4 sm:grid-cols-2">
          {PATHS.map((path) => (
            <article
              key={path.href}
              className="landing-card landing-card-link landing-accent-top group flex h-full flex-col !p-6 sm:!p-7"
              style={{ '--accent': path.accent } as CSSProperties}
            >
              <div className="mb-6 flex items-start justify-between gap-3">
                <span className="landing-icon-tile" aria-hidden>
                  <path.icon className="h-5 w-5" />
                </span>
                <span className="type-overline pt-1 text-right" style={{ color: 'var(--text-muted)' }}>
                  {path.eyebrow}
                </span>
              </div>
              <h3 className="text-xl font-semibold tracking-tight">{path.title}</h3>
              <p className="mt-2 flex-1 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                {path.body}
              </p>
              <Link href={path.href} className="landing-link mt-6" style={{ color: path.accent }}>
                {path.cta}
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
              </Link>
            </article>
          ))}
        </Reveal>

        <div className="landing-card mt-4 flex flex-wrap items-center justify-between gap-4 !px-5 !py-4">
          <div className="flex items-center gap-3">
            <SynapseLogo size="sm" />
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              Already have an account?{' '}
              <Link href="/login" className="font-semibold" style={{ color: 'var(--brand-orange)' }}>
                Sign in
              </Link>
              {' · '}
              Consumer app at{' '}
              <a href="https://app.synapseos.tech" className="font-medium" style={{ color: 'var(--brand-teal)' }}>
                app.synapseos.tech
              </a>
            </p>
          </div>
          <a
            href="https://demo.synapseos.tech"
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-semibold"
            style={{ color: 'var(--brand-gold)' }}
          >
            Try AI diagnostic demo →
          </a>
        </div>
      </div>
    </section>
  )
}
