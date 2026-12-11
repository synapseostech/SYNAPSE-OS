import type { ReactNode } from 'react'
import { Reveal } from './Reveal'
import { Eyebrow, LeadText } from '../typography'
import './landing.css'

type SectionShellProps = {
  id?: string
  label?: string
  title: string
  description?: string
  variant?: 'default' | 'surface' | 'warm' | 'cool'
  /** Reduced block padding for secondary/detail sections, so the primary
   * journey (hero, products, features, modules, pricing, demo, compare)
   * keeps its full spacing while supporting sections take up less room. */
  tight?: boolean
  className?: string
  children: ReactNode
}

const VARIANT_CLASS: Record<NonNullable<SectionShellProps['variant']>, string> = {
  default: '',
  surface: 'landing-section-surface',
  warm: 'landing-section-warm',
  cool: 'landing-section-cool',
}

export function SectionShell({
  id,
  label,
  title,
  description,
  variant = 'default',
  tight = false,
  className = '',
  children,
}: SectionShellProps) {
  const headingId = id ? `${id}-title` : undefined
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className={`landing-section ${VARIANT_CLASS[variant]} ${tight ? 'landing-section-tight' : ''} ${className}`}
    >
      <div className="landing-container">
        <div className="landing-section-head landing-reveal" data-split={description ? 'true' : 'false'}>
          <div>
            {label && <Eyebrow variant="section">{label}</Eyebrow>}
            <h2 id={headingId} className="landing-section-title font-display text-balance">
              {title}
            </h2>
          </div>
          {description && <LeadText className="lg:justify-self-end">{description}</LeadText>}
        </div>
        <Reveal>{children}</Reveal>
      </div>
    </section>
  )
}
