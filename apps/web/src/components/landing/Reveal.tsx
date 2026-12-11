import type { CSSProperties, ReactNode } from 'react'

type RevealProps = {
  children: ReactNode
  /** Kept for API compatibility; travel distance is set in CSS. */
  y?: number
  /** Kept for API compatibility; scroll-linked reveals need no delay. */
  delay?: number
  /** Kept for API compatibility. */
  duration?: number
  className?: string
  style?: CSSProperties
  /** Render as a list item, section, etc. Defaults to div. */
  as?: 'div' | 'li' | 'section' | 'article'
}

/**
 * Scroll reveal with no client JavaScript. Browsers that support
 * scroll-driven animations fade the block in as it enters the viewport;
 * everything else (and reduced-motion users) simply sees the content.
 * Content is never hidden while waiting for hydration.
 */
export function Reveal({ children, className, style, as = 'div' }: RevealProps) {
  const Tag = as
  return (
    <Tag className={['landing-reveal', className].filter(Boolean).join(' ')} style={style}>
      {children}
    </Tag>
  )
}
