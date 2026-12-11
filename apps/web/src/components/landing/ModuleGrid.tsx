'use client'

import { useState } from 'react'
import { ChevronDown } from 'lucide-react'

type Module = { abbr: string; name: string; desc: string }

const INITIAL_COUNT = 8

export function ModuleGrid({ modules }: { modules: Module[] }) {
  const [expanded, setExpanded] = useState(false)
  const visible = expanded ? modules : modules.slice(0, INITIAL_COUNT)

  return (
    <div>
      <ul id="landing-module-list" className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-4">
        {visible.map((m) => (
          <li key={m.name} className="landing-card landing-card-quiet landing-module !p-5">
            <span className="landing-module-abbr">{m.abbr}</span>
            <p className="text-[0.9375rem] font-semibold tracking-tight text-primary-color">{m.name}</p>
            <p className="text-xs leading-relaxed text-muted-color">{m.desc}</p>
          </li>
        ))}
      </ul>
      {modules.length > INITIAL_COUNT && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-controls="landing-module-list"
          className="landing-btn-secondary mt-6"
        >
          {expanded ? 'Show fewer modules' : `Show all ${modules.length} modules`}
          <ChevronDown className={`h-4 w-4 transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden />
        </button>
      )}
    </div>
  )
}
