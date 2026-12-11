'use client'
import { useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { Eyebrow } from '../typography'

const TABS = [
  {
    id: 'clinical-ai',
    label: 'Clinical AI',
    heading: 'Advisory support — clinician remains in control',
    description:
      'Experimental differential-diagnosis assistance can cite guidelines. Suggestions never become signed notes, never release laboratory results, and never dispense medication.',
    stats: [
      { val: 'Advisory', label: 'AI does not diagnose or treat autonomously' },
      { val: 'Override', label: 'Clinician confirmation is required' },
      { val: 'Prototype', label: 'Safety, provenance, and evaluation are incomplete' },
      { val: 'Audit', label: 'Sensitive actions belong in the audit trail' },
    ],
    features: [
      'Guideline-aware suggestions where the copilot is enabled',
      'No silent write-back into signed clinical documentation',
      'Uncertainty must remain visible',
      'Not a substitute for qualified clinical judgement',
    ],
    tone: 'var(--tone-orange)',
  },
  {
    id: 'insurance',
    label: 'Insurance Copilot',
    heading: 'Claims assistance is still a prototype',
    description:
      'Internal invoices and an insurance copilot exist. Live payer auto-submit is not operational. Status is development / partial, not a national claims gateway.',
    stats: [
      { val: 'Partial', label: 'Invoice and claim concepts exist internally' },
      { val: 'Dev', label: 'No live insurer gateway' },
      { val: 'Human', label: 'Appeals and coding remain clinician/admin owned' },
      { val: 'Audit', label: 'Financial posts must stay server-authoritative' },
    ],
    features: [
      'Internal charge and invoice records',
      'Copilot drafts are advisory',
      'No fabricated first-pass acceptance rates',
      'Payer adapters are on the interoperability roadmap',
    ],
    tone: 'var(--tone-gold)',
  },
  {
    id: 'lab',
    label: 'Synapse Lab',
    heading: 'Order → specimen → verify → record',
    description:
      'The first laboratory vertical slice is in development: clinician order, accession, result entry, verification, critical acknowledgement, and timeline. It is not a full LIMS and does not replace ALIS.',
    stats: [
      { val: 'Dev', label: 'Order-to-result slice, not a complete LIMS' },
      { val: 'Human', label: 'Verification is a laboratory professional action' },
      { val: 'Critical', label: 'Critical values require acknowledgement' },
      { val: 'ALIS', label: 'Future compatibility — not a replacement claim' },
    ],
    features: [
      'STAT / urgent / routine orders',
      'Specimen accession and rejection reasons',
      'Reference ranges and abnormal flags',
      'Amendments instead of silent overwrites',
      'Instrument parsers exist; live analyzer ingest is not connected',
    ],
    tone: 'var(--tone-green)',
  },
  {
    id: 'pharmacy',
    label: 'Pharmacy POS',
    heading: 'FEFO inventory and online checkout',
    description:
      'Synapse Pharm is the deepest product: POS, batches, purchasing, receipts, and staff. Offline web checkout is disabled until durable encrypted persistence is proven.',
    stats: [
      { val: 'Candidate', label: 'Online POS is the operational-candidate workflow' },
      { val: 'FEFO', label: 'Batch selection is server-authoritative' },
      { val: 'Offline', label: 'Web checkout is disabled (not a silent queue)' },
      { val: 'Rx', label: 'Prescribing and dispensing stay separate permissions' },
    ],
    features: [
      'Printed receipts after a durable server sale',
      'FEFO batch enforcement',
      'Stock ledger via RPCs — not client-trusted quantities',
      'Clinical prescription intake as a separate permission from POS retail',
    ],
    tone: 'var(--tone-violet)',
  },
  {
    id: 'public-health',
    label: 'Public Health',
    heading: 'Reporting is a roadmap, not a live national feed',
    description:
      'Surveillance concepts exist. DHIS2 currently records a pending export row. SYNAPSE does not claim live national reporting.',
    stats: [
      { val: 'Roadmap', label: 'DHIS2 export is not a live national pipeline' },
      { val: 'Lineage', label: 'Indicators must come from source clinical events' },
      { val: 'No fake', label: 'Outbreak dashboards are not operational' },
      { val: 'Pilot', label: 'Public-health modules will ship as versioned packs' },
    ],
    features: [
      'Honest status badges from the capability manifest',
      'No fabricated SDG completion percentages',
      'Event lineage is the path to reproducible reporting',
    ],
    tone: 'var(--tone-sky)',
  },
]

export function FeatureTabs() {
  const [active, setActive] = useState(0)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const tab = TABS[active] ?? TABS[0]!

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const last = TABS.length - 1
    let next = -1
    if (e.key === 'ArrowRight') next = active === last ? 0 : active + 1
    else if (e.key === 'ArrowLeft') next = active === 0 ? last : active - 1
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = last
    if (next < 0) return
    e.preventDefault()
    setActive(next)
    tabRefs.current[next]?.focus()
  }

  return (
    <div style={{ '--accent': tab.tone } as CSSProperties}>
      <div role="tablist" aria-label="Platform capability areas" className="landing-tabs" onKeyDown={onKeyDown}>
        {TABS.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              tabRefs.current[i] = el
            }}
            type="button"
            role="tab"
            id={`cap-tab-${t.id}`}
            aria-selected={active === i}
            aria-controls={`cap-panel-${t.id}`}
            tabIndex={active === i ? 0 : -1}
            onClick={() => setActive(i)}
            className="landing-tab"
            style={{ '--accent': t.tone } as CSSProperties}
          >
            <span className="landing-tab-dot" aria-hidden />
            {t.label}
          </button>
        ))}
      </div>

      <div
        key={tab.id}
        role="tabpanel"
        id={`cap-panel-${tab.id}`}
        aria-labelledby={`cap-tab-${tab.id}`}
        className="landing-tab-panel grid grid-cols-1 items-start gap-10 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:gap-14"
      >
        <div>
          <h3 className="landing-subhead mb-4 font-display text-balance">{tab.heading}</h3>
          <p className="mb-8 max-w-xl text-[0.9375rem] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {tab.description}
          </p>

          <div className="grid grid-cols-2 gap-3">
            {tab.stats.map((s) => (
              <div key={s.label} className="landing-tab-stat">
                <p className="font-display mb-1 text-heading-3 tabular-nums tracking-tight" style={{ color: 'var(--accent)' }}>
                  {s.val}
                </p>
                <p className="text-xs leading-snug" style={{ color: 'var(--text-muted)' }}>
                  {s.label}
                </p>
              </div>
            ))}
          </div>
        </div>

        <div className="landing-card !p-6">
          <Eyebrow variant="section" className="mb-5" style={{ color: 'var(--text-muted)' }}>
            Key Capabilities
          </Eyebrow>
          <ul className="space-y-3.5">
            {tab.features.map((f) => (
              <li key={f} className="flex items-start gap-3 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                <span className="landing-check mt-0.5" aria-hidden>
                  ✓
                </span>
                {f}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}
