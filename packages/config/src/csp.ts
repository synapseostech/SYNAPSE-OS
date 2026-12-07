// Content-Security-Policy shared by the web and pharmacy apps.
//
// Shipped as Content-Security-Policy-Report-Only first: browsers report what
// the policy would block to /api/csp-report without blocking it. Once a week of
// reports is clean, switch the header name to Content-Security-Policy (set
// SYNAPSE_CSP_ENFORCE=1) — no code change needed.
//
// 'unsafe-inline' for scripts stays until the inline theme/telemetry bootstraps
// move to nonces; every other directive is already tight.

export function contentSecurityPolicy(): string {
  const supabase = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, '') ?? 'https://*.supabase.co'
  const supabaseWs = supabase.replace(/^https:/, 'wss:')
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'", "'unsafe-inline'", 'https://va.vercel-scripts.com'],
    'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
    'font-src': ["'self'", 'data:', 'https://fonts.gstatic.com'],
    'img-src': ["'self'", 'data:', 'blob:', 'https:'],
    'media-src': ["'self'", 'blob:'],
    'connect-src': ["'self'", supabase, supabaseWs, 'https://*.synapseos.tech', 'https://vitals.vercel-insights.com', 'https://va.vercel-scripts.com'],
    'frame-src': ["'self'", 'https://checkout.flutterwave.com'],
    'frame-ancestors': ["'self'"],
    'form-action': ["'self'", 'https://checkout.flutterwave.com'],
    'base-uri': ["'self'"],
    'object-src': ["'none'"],
    'worker-src': ["'self'", 'blob:'],
    'report-uri': ['/api/csp-report'],
  }
  return Object.entries(directives).map(([k, v]) => `${k} ${v.join(' ')}`).join('; ')
}

export function cspHeader(): { key: string; value: string } {
  const enforce = process.env.SYNAPSE_CSP_ENFORCE === '1'
  return { key: enforce ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only', value: contentSecurityPolicy() }
}

// No `preload`: submitting synapseos.tech to the browser preload list is a
// one-way, every-subdomain commitment that should be a deliberate decision.
export const HSTS_HEADER = { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' }
