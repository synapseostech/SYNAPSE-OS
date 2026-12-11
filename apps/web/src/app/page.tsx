import Link from 'next/link'
import Image from 'next/image'
import { FeatureTabs } from '../components/landing/FeatureTabs'
import { DemoWidget } from '../components/landing/DemoWidget'
import { NewsletterForm } from '../components/landing/NewsletterForm'
import { LandingHero } from '../components/landing/LandingHero'
import { TrustMarquee } from '../components/landing/TrustMarquee'
import { AudiencePaths } from '../components/landing/AudiencePaths'
import { LandingNav } from '../components/landing/LandingNav'
import { LandingFooter } from '../components/landing/LandingFooter'
import { SectionShell } from '../components/landing/SectionShell'
import { Reveal } from '../components/landing/Reveal'
import { ModuleGrid } from '../components/landing/ModuleGrid'
import { ArchitectureVisual, ConnectedJourney, DeploymentModes, ProductPlatformSplit } from '../components/landing/PlatformStory'
import { COMPARISON_MATRIX } from '@synapse/config/comparison'
import type { ComparisonCell } from '@synapse/config/gates'
import { INTEGRATIONS } from '@synapse/config/manifest'
import type { CSSProperties } from 'react'
import { Check, Minus } from 'lucide-react'
import { Eyebrow, LeadText } from '../components/typography'

import { COMPANY, PUBLIC_CONTACT_EMAIL } from '@synapse/config/company'
import {
  CANONICAL_PLAN_SLUGS,
  FALLBACK_PUBLIC_PLANS,
  findPlanBySlug,
  formatUgxAnnual,
} from '@synapse/db/commercial-pricing'

const MODULES = [
  { abbr: 'OPD', name: 'OPD / Consultation', desc: 'Queue, consultation notes, fee schedules' },
  { abbr: 'A&E', name: 'Emergency A&E', desc: 'ESI triage, START, resuscitation records' },
  { abbr: 'MAT', name: 'Maternity', desc: 'ANC, partograph, delivery, PMTCT, MPDSR' },
  { abbr: 'PAE', name: 'Paediatrics', desc: 'WHO growth charts, immunisation, CMAM' },
  { abbr: 'HIV', name: 'HIV / ART', desc: 'Enrolment, regimens, viral load tracking' },
  { abbr: 'ICU', name: 'ICU', desc: 'Flowsheets, SOFA/APACHE, sepsis bundle' },
  { abbr: 'THR', name: 'Surgery / Theatre', desc: 'WHO SSC checklist, intra-op, PACU' },
  { abbr: 'CDO', name: 'Cardiology', desc: 'ECG workflow, TIMI, GRACE, CHA₂DS₂-VASc' },
  { abbr: 'ONC', name: 'Oncology', desc: 'TNM staging, chemo protocols, CTCAE' },
  { abbr: 'MHU', name: 'Mental Health', desc: 'PHQ-9, GAD-7, C-SSRS, safety planning' },
  { abbr: 'REN', name: 'Renal / Dialysis', desc: 'Session records, CKD staging' },
  { abbr: 'CHM', name: 'Care Home', desc: 'Care plans, Barthel, falls risk' },
  { abbr: 'CHW', name: 'Community Health', desc: 'CHW mobile, household surveys' },
  { abbr: 'TCH', name: 'Teaching Hospital', desc: 'Ward rounds, M&M conferences' },
  { abbr: 'LAB', name: 'Laboratory', desc: 'Orders, results, QC, instrument ingest' },
  { abbr: 'PHM', name: 'Pharmacy', desc: 'FEFO dispense, POS, interactions' },
  { abbr: 'RAD', name: 'Radiology', desc: 'Orders, PACS/DICOM integration' },
  { abbr: 'FIN', name: 'Finance', desc: 'Invoicing, mobile money, insurance claims' },
  { abbr: 'REC', name: 'Reception', desc: 'Registration, appointments, triage queue' },
  { abbr: 'TEL', name: 'Telemedicine', desc: 'Intake chatbot, video consult, SOAP notes' },
]

const DEPLOY_STEPS = [
  {
    title: 'Apply & scope',
    body: 'Tell us your facility type, departments, and current records setup. We confirm fit and assign a pilot contact.',
  },
  {
    title: 'Provision tenant',
    body: 'We create your hospital subdomain, roles, and department modules. Staff accounts are issued with activation email.',
  },
  {
    title: 'Migrate & train',
    body: 'Import patients, stock, or legacy exports where available. On-site or remote training for clinical and admin leads.',
  },
  {
    title: 'Go live & support',
    body: 'Phased rollout by ward or department. Email and priority support on paid tiers; audit logs from day one.',
  },
]

const HOME_PLANS = [
  findPlanBySlug(FALLBACK_PUBLIC_PLANS, CANONICAL_PLAN_SLUGS.pharmacy)!,
  findPlanBySlug(FALLBACK_PUBLIC_PLANS, CANONICAL_PLAN_SLUGS.lab)!,
  findPlanBySlug(FALLBACK_PUBLIC_PLANS, CANONICAL_PLAN_SLUGS.osBasic)!,
  findPlanBySlug(FALLBACK_PUBLIC_PLANS, CANONICAL_PLAN_SLUGS.enterprise)!,
]

const PHARM_FEATURES = [
  'POS with printed receipts',
  'FEFO expiry-aware batch inventory',
  'Purchasing & goods receipt',
  'Sales reporting',
  'Staff roles & cashier sessions',
]

type Cell = ComparisonCell

function CompareCell({ v }: { v: Cell }) {
  if (v === 'yes')
    return (
      <span className="landing-cell" data-v="yes">
        <Check className="h-3.5 w-3.5" strokeWidth={3} aria-hidden />
        Yes
      </span>
    )
  if (v === 'no')
    return (
      <span className="landing-cell" data-v="no">
        <Minus className="h-3.5 w-3.5" aria-hidden />
        No
      </span>
    )
  return (
    <span className="landing-cell" data-v="partial">
      <span className="h-2 w-2 rounded-full border-2 border-current" aria-hidden />
      Partial
    </span>
  )
}

const accent = (value: string) => ({ '--accent': value }) as CSSProperties

const STANDARDS = INTEGRATIONS.filter((item) =>
  ['fhir-r4', 'icd-11', 'dhis2', 'hl7-astm'].includes(item.id),
).map((item) => ({
  name: item.name,
  detail: `${item.status.toUpperCase()} — ${item.summary}`,
}))

const TRUST = [
  { title: 'Row-level security', desc: 'Tenant isolation on clinical tables via Postgres RLS' },
  { title: 'Audit trail', desc: 'Actor, timestamp, and action logged for sensitive operations' },
  { title: 'TLS in transit', desc: 'HTTPS for web, API, and admin surfaces' },
  { title: 'Offline POS: not yet', desc: 'Pharmacy checkout needs a connection; durable offline checkout is roadmap, not shipped.' },
  { title: 'Role-based access', desc: 'Doctor, nurse, pharmacist, billing, and admin roles' },
  { title: 'Session revocation', desc: 'Password reset and logout invalidate server-side sessions' },
]


export default function HomePage() {
  const pharmacyPlan = findPlanBySlug(FALLBACK_PUBLIC_PLANS, CANONICAL_PLAN_SLUGS.pharmacy)!
  return (
    <div className="landing-page" style={{ background: 'var(--bg-base)', color: 'var(--text-primary)' }}>
      <LandingNav />
      <main>
        <LandingHero />
        <TrustMarquee />
        <SectionShell id="platform" label="One system" title="From registration to follow-up without restarting the story">
          <ConnectedJourney />
        </SectionShell>
        <SectionShell label="Architecture" title="Products on a shared kernel" variant="surface">
          <ArchitectureVisual />
        </SectionShell>
        <SectionShell label="Deploy" title="Native, overlay, or network">
          <DeploymentModes />
        </SectionShell>
        <SectionShell label="Truth" title="Products versus platform capabilities" variant="surface">
          <ProductPlatformSplit />
        </SectionShell>
        <AudiencePaths />

        <SectionShell label="Context" title="Why hospitals need a single clinical record" variant="surface">
          <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-16">
            <LeadText>
              Fragmented paper files, separate billing spreadsheets, and pharmacy stock kept in isolation make
              continuity of care and revenue collection harder. SynapseOS connects encounters, orders, results,
              dispense, and claims in one audit-backed system.
              <span className="mt-5 block border-l-2 pl-4 text-xs leading-relaxed" style={{ color: 'var(--text-muted)', borderColor: 'var(--brand-gold)' }}>
                Uganda doctor-to-population ratio is well below WHO recommendations (MOH / WHO public data).
              </span>
            </LeadText>
            <div className="divide-y" style={{ borderColor: 'var(--lp-line)' }}>
              {[
                { title: 'Continuity', body: 'One person identity across OPD, laboratory, pharmacy, and follow-up — when those modules are actually connected.' },
                { title: 'Revenue', body: 'Pharmacy POS is the deepest commercial workflow. Hospital charge capture remains partial.' },
                { title: 'Reporting', body: 'Public-health and DHIS2 exports are roadmap. We do not invent national coverage numbers.' },
              ].map((item) => (
                <div key={item.title} className="grid gap-1 py-5 first:pt-0 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-6" style={{ borderColor: 'var(--lp-line)' }}>
                  <p className="text-sm font-semibold">{item.title}</p>
                  <p className="text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    {item.body}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </SectionShell>

        <SectionShell id="products" label="Products" title="Three products on one platform">
          <div className="grid gap-4 lg:grid-cols-3">
            <article className="landing-card landing-card-link landing-accent-top group flex flex-col !p-7" style={accent('var(--tone-orange)')}>
              <span className="landing-icon-tile landing-icon-tile-lg mb-6">H</span>
              <Eyebrow className="mb-2 !border-0 !bg-transparent !p-0" style={{ color: 'var(--brand-orange)' }}>
                Hospitals &amp; clinics
              </Eyebrow>
              <h3 className="mb-3 text-2xl font-semibold tracking-tight">SynapseOS</h3>
              <p className="mb-6 flex-1 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                Facility care delivery. Registration and OPD triage exist today; specialty modules are being completed through connected journeys rather than empty screens.
              </p>
              <Link href="/apply" className="landing-link" style={{ color: 'var(--brand-orange)' }}>
                Apply for deployment →
              </Link>
            </article>
            <article className="landing-card landing-card-link landing-accent-top group flex flex-col !p-7" style={accent('var(--tone-teal)')}>
              <span className="landing-icon-tile landing-icon-tile-lg mb-6">P</span>
              <Eyebrow className="mb-2 !border-0 !bg-transparent !p-0" style={{ color: 'var(--brand-teal)' }}>
                Pharmacies
              </Eyebrow>
              <h3 className="mb-3 text-2xl font-semibold tracking-tight">Synapse Pharm</h3>
              <p className="mb-6 flex-1 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                Inventory, FEFO batching, POS, supplier orders, and patient refill requests. Hosted at{' '}
                <span className="font-mono text-xs">pharm.synapseos.tech</span> or a custom domain.
              </p>
              <a href="https://pharm.synapseos.tech" className="landing-link" style={{ color: 'var(--brand-teal)' }}>
                Start free trial →
              </a>
            </article>
            <article className="landing-card landing-card-link landing-accent-top group flex flex-col !p-7" style={accent('var(--tone-gold)')}>
              <span className="landing-icon-tile landing-icon-tile-lg mb-6">A</span>
              <Eyebrow className="mb-2 !border-0 !bg-transparent !p-0" style={{ color: 'var(--brand-gold)' }}>
                Patients
              </Eyebrow>
              <h3 className="mb-3 text-2xl font-semibold tracking-tight">Synapse App</h3>
              <p className="mb-6 flex-1 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                Android app for appointments, lab results, telemedicine intake, and health bulletins when connected
                to a Synapse-network facility.
              </p>
              <Link href="/download" className="landing-link" style={{ color: 'var(--brand-gold)' }}>
                Download or join waitlist →
              </Link>
            </article>
          </div>
        </SectionShell>

        <SectionShell
          id="pharm"
          label="Synapse Pharmacy"
          title="Pharmacy operations for community pharmacies"
          description="Inventory, purchasing, dispensing, POS/billing, batch/expiry tracking, and reports — with mobile access where production-supported."
          variant="cool"
        >
          <div className="landing-card landing-accent-top grid gap-8 !p-7 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] md:items-center md:!p-9" style={accent('var(--tone-teal)')}>
            <div>
              <p className="font-bold">SYNAPSE Pharmacy</p>
              <p className="font-display my-3 text-[clamp(1.75rem,2vw+1rem,2.5rem)] font-semibold tabular-nums leading-tight tracking-tight">
                {formatUgxAnnual(pharmacyPlan.priceUgx, 'PUBLIC_FIXED')}
              </p>
              <div className="flex flex-wrap gap-2">
                <Link href="/products/pharmacy" className="landing-btn-primary">
                  Product details
                </Link>
                <a href={COMPANY.domains.pharmacy} className="landing-btn-secondary">
                  Open Pharmacy app
                </a>
              </div>
            </div>
            <ul className="grid gap-3 text-sm sm:grid-cols-2 md:border-l md:pl-8" style={{ color: 'var(--text-secondary)', borderColor: 'var(--lp-line)' }}>
              {PHARM_FEATURES.map((f) => (
                <li key={f} className="flex items-start gap-2.5">
                  <span className="landing-check mt-0.5" aria-hidden>
                    ✓
                  </span>
                  {f}
                </li>
              ))}
            </ul>
          </div>
        </SectionShell>

        <SectionShell id="deploy" label="Deployment" title="How a hospital goes live" tight>
          <ol className="landing-timeline">
            {DEPLOY_STEPS.map((step, i) => (
              <li key={step.title} className="landing-timeline-step">
                <span className="landing-timeline-badge">{i + 1}</span>
                <p className="landing-timeline-eyebrow">
                  Step {i + 1} of {DEPLOY_STEPS.length}
                </p>
                <p className="landing-timeline-title">{step.title}</p>
                <p className="landing-timeline-body">{step.body}</p>
              </li>
            ))}
          </ol>
        </SectionShell>

        <SectionShell id="lab-pathways" label="Diagnostics & pathways" title="Synapse Lab and clinician-controlled pathways" variant="cool">
          <div className="grid gap-4 lg:grid-cols-2">
            <article className="landing-card landing-accent-top !p-7" style={accent('var(--tone-teal)')}>
              <p className="type-overline" style={{ color: 'var(--brand-teal)' }}>Synapse Lab</p>
              <h3 className="mt-3 font-mono text-[0.9375rem] font-medium tracking-tight sm:text-base">Order → Specimen → Verify → Record</h3>
              <p className="mt-4 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                The first complete laboratory slice is in development. AI does not release results. SYNAPSE is designed
                to work with national LIS/LIMS efforts such as ALIS — it does not claim to replace them.
              </p>
            </article>
            <article className="landing-card landing-accent-top !p-7" style={accent('var(--tone-gold)')}>
              <p className="type-overline" style={{ color: 'var(--brand-gold)' }}>Synapse Pathways</p>
              <h3 className="mt-3 font-mono text-[0.9375rem] font-medium tracking-tight sm:text-base">Guideline → Pathway → Care plan</h3>
              <p className="mt-4 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                The first demo pathway is adult suspected sepsis. Clinicians can override every recommendation. Overrides
                are learning data only after governance — they never silently retrain clinical AI.
              </p>
            </article>
          </div>
        </SectionShell>

        <SectionShell
          id="features"
          label="Capabilities"
          title="What the platform includes"
          description="Select an area to see implemented workflows. AI features require clinician review before clinical decisions."
          variant="surface"
        >
          <FeatureTabs />
        </SectionShell>

        <SectionShell
          id="modules"
          label="Modules"
          title="Department modules"
          description="Enable only the modules your facility needs. Each module ships with role permissions and department-specific forms."
        >
          <ModuleGrid modules={MODULES} />
        </SectionShell>

        <SectionShell label="Reporting" title="National and donor reporting" variant="surface" tight>
          <div className="grid items-start gap-10 lg:grid-cols-2 lg:gap-16">
            <LeadText>
              Encounters, outcomes, and programme indicators can be mapped to SDG goals and exported for DHIS2.
              Facilities configure which indicators apply; exports run on a schedule with anonymisation rules, not
              sample dashboard percentages.
            </LeadText>
            <ul className="space-y-3 text-sm" style={{ color: 'var(--text-secondary)' }}>
              {[
                'Nightly DHIS2-compatible export pipeline (tenant-configured)',
                'SDG command centre: drill-down from aggregate goals to underlying encounters',
                'MPDSR and surveillance hooks for maternal death and outbreak signals',
              ].map((item) => (
                <li key={item} className="landing-card flex items-start gap-3 !p-4 leading-relaxed">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: 'var(--brand-orange)' }} aria-hidden />
                  {item}
                </li>
              ))}
            </ul>
          </div>
        </SectionShell>

        <SectionShell
          id="pricing"
          label="Pricing"
          title="Annual plans (UGX)"
          description="Canonical commercial pricing — edited in Platform Admin, not hard-coded across the site."
          variant="warm"
        >
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {HOME_PLANS.map((plan) => (
              <div key={plan.slug} className="landing-card flex flex-col !p-6">
                <p className="font-bold">{plan.name}</p>
                <p className="font-display mb-3 mt-4 text-heading-2 tabular-nums tracking-tight">
                  {formatUgxAnnual(plan.priceUgx, plan.pricingState)}
                </p>
                <p className="mb-6 flex-1 text-sm leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  {plan.description}
                </p>
                <Link href={plan.ctaHref || '/pricing'} className="landing-btn-secondary w-full">
                  {plan.ctaLabel || 'Learn more'}
                </Link>
              </div>
            ))}
          </div>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/pricing" className="landing-btn-primary">
              Full pricing
            </Link>
            <Link href="/book-meeting" className="landing-btn-secondary">
              Book a Meeting
            </Link>
            <a href={`mailto:${PUBLIC_CONTACT_EMAIL}`} className="landing-btn-secondary">
              {PUBLIC_CONTACT_EMAIL}
            </a>
          </div>
        </SectionShell>

        <SectionShell id="demo" label="Demo" title="Try the diagnosis assistant" variant="surface">
          <div className="grid gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-14">
            <LeadText className="max-w-md">
              Enter symptoms below. This demo calls the same API used in development; results are for illustration
              and not a substitute for clinical judgement.
            </LeadText>
            <div className="min-w-0">
              <DemoWidget />
            </div>
          </div>
        </SectionShell>

        <SectionShell id="pilot" label="Pilot programme" title="What hospitals evaluate in a pilot" tight>
          <LeadText className="mb-8 max-w-2xl">
            We do not publish anonymous quotes or unaudited performance percentages on this page. During pilot,
            facilities measure outcomes that matter to them, typically documentation time, claim turnaround, stock
            accuracy, and staff adoption.
          </LeadText>
          <ol className="grid gap-px overflow-hidden rounded-[var(--lp-radius-lg)] border text-sm md:grid-cols-3" style={{ borderColor: 'var(--lp-line)', background: 'var(--lp-line)' }}>
            {[
              'Workflow fit per department (OPD, ward, lab, pharmacy)',
              'Data migration from spreadsheets or legacy exports',
              'Staff training and role assignment',
              'Insurance claim submission and rejection handling',
              'Offline behaviour on your network',
              'Export to DHIS2 / internal dashboards',
            ].map((item) => (
              <li key={item} className="p-5 leading-relaxed" style={{ background: 'var(--bg-base)' }}>
                {item}
              </li>
            ))}
          </ol>
          <Link href="/apply" className="landing-link mt-8" style={{ color: 'var(--brand-orange)' }}>
            Submit a pilot application →
          </Link>
        </SectionShell>

        <SectionShell label="Team" title="People building SynapseOS" variant="surface" tight>
          <div className="grid max-w-4xl gap-4 md:grid-cols-2">
            <div className="landing-card flex gap-5 !p-6">
              <Image src="/team/founder-avatar.jpg" alt="Ebrine Tushabe" width={72} height={72} unoptimized className="h-[72px] w-[72px] shrink-0 rounded-2xl object-cover" />
              <div>
                <p className="font-semibold tracking-tight">Ebrine Tushabe</p>
                <p className="mb-2 text-xs font-medium" style={{ color: 'var(--brand-orange)' }}>
                  Founder & CEO
                </p>
                <p className="text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  Product engineering and hospital deployments.
                </p>
                <Link href="/contact" className="mt-2 inline-block text-xs font-semibold" style={{ color: 'var(--brand-orange)' }}>
                  Get in touch →
                </Link>
              </div>
            </div>
            <div className="landing-card flex gap-5 !p-6">
              <Image src="/team/cofounder-avatar.jpg" alt="Nathan David" width={72} height={72} unoptimized className="h-[72px] w-[72px] shrink-0 rounded-2xl object-cover" />
              <div>
                <p className="font-semibold tracking-tight">Nathan David</p>
                <p className="mb-2 text-xs font-medium" style={{ color: 'var(--brand-gold)' }}>
                  Co-founder & clinical lead
                </p>
                <p className="text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  Clinical workflows, scoring tools, and guideline alignment.
                </p>
              </div>
            </div>
          </div>
        </SectionShell>

        <SectionShell id="compare" label="Comparison" title="SynapseOS vs common alternatives">
          <LeadText className="mb-8 max-w-2xl">
            Synapse cells are computed from capability gates. A cell cannot become Yes because someone edited this page.
            Live evidence is still required before GREEN.
          </LeadText>
          <div className="landing-table-wrap">
            <table className="landing-table">
              <thead>
                <tr>
                  <th scope="col" className="text-left" style={{ color: 'var(--text-muted)' }}>
                    Feature
                  </th>
                  <th scope="col" className="text-center" style={{ color: 'var(--brand-orange)' }}>
                    SynapseOS
                  </th>
                  <th scope="col" className="text-center" style={{ color: 'var(--text-muted)' }}>
                    OpenMRS
                  </th>
                  <th scope="col" className="text-center" style={{ color: 'var(--text-muted)' }}>
                    Slade360
                  </th>
                  <th scope="col" className="text-center" style={{ color: 'var(--text-muted)' }}>
                    Paper
                  </th>
                </tr>
              </thead>
              <tbody>
                {COMPARISON_MATRIX.map((row) => (
                  <tr key={row.id}>
                    <td>{row.feature}</td>
                    <td className="text-center">
                      <CompareCell v={row.synapse} />
                    </td>
                    <td className="text-center">
                      <CompareCell v={row.openmrs} />
                    </td>
                    <td className="text-center">
                      <CompareCell v={row.slade} />
                    </td>
                    <td className="text-center">
                      <CompareCell v={row.paper} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionShell>

        <SectionShell label="Standards" title="Standards & integrations" variant="surface" tight>
          <div className="landing-plain-list">
            {STANDARDS.map((s) => (
              <div key={s.name} className="landing-plain-item">
                <span className="landing-plain-dot" style={{ background: 'var(--brand-orange)' }} aria-hidden />
                <div>
                  <p>{s.name}</p>
                  <p>{s.detail}</p>
                </div>
              </div>
            ))}
          </div>
        </SectionShell>

        <SectionShell label="Security" title="How patient data is protected" variant="cool" tight>
          <div className="landing-plain-list">
            {TRUST.map((t) => (
              <div key={t.title} className="landing-plain-item">
                <span className="landing-plain-dot" style={{ background: 'var(--brand-teal)' }} aria-hidden />
                <div>
                  <p>{t.title}</p>
                  <p>{t.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </SectionShell>

        <section className="landing-section landing-section-surface">
          <Reveal className="landing-container grid gap-4 md:grid-cols-2">
            <div className="landing-card landing-accent-top flex flex-col items-center !p-8 text-center sm:!p-10" style={accent('var(--tone-orange)')}>
              <span className="landing-icon-tile landing-icon-tile-lg mb-5">H</span>
              <h3 className="mb-3 text-2xl font-semibold tracking-tight">Hospital or clinic</h3>
              <p className="mb-7 max-w-sm text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                Request pilot access. We respond with scope, timeline, and pricing for your facility.
              </p>
              <Link href="/apply" className="landing-btn-primary landing-btn-lg">
                Apply for pilot
              </Link>
            </div>
            <div className="landing-card landing-accent-top flex flex-col items-center !p-8 text-center sm:!p-10" style={accent('var(--tone-gold)')}>
              <span className="landing-icon-tile landing-icon-tile-lg mb-5">A</span>
              <h3 className="mb-3 text-2xl font-semibold tracking-tight">Patient app</h3>
              <p className="mb-7 max-w-sm text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                Android APK and waitlist for facilities not yet on the network.
              </p>
              <Link href="/download" className="landing-btn-secondary landing-btn-lg">
                Download page
              </Link>
            </div>
          </Reveal>
        </section>

        <section className="landing-section" aria-labelledby="updates-title">
          <Reveal className="landing-container max-w-lg text-center">
            <Eyebrow variant="section" className="mx-auto justify-center">
              Updates
            </Eyebrow>
            <h2 id="updates-title" className="landing-section-title mx-auto mb-3 font-display">
              Product updates
            </h2>
            <LeadText className="mx-auto mb-8">Release notes and pilot openings. Unsubscribe any time.</LeadText>
            <NewsletterForm />
          </Reveal>
        </section>
      </main>

      <LandingFooter />
    </div>
  )
}
