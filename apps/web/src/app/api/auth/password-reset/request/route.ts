import { throttlePublic } from '@/lib/public-throttle'
import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@synapse/db/admin'
import { sendUserPasswordReset } from '@/lib/auth/password-reset.server'

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''

  if (!email) {
    return NextResponse.json({ ok: true })
  }

  // 10 requests per IP per 15 minutes and 3 reset emails per address per hour.
  const throttled = await throttlePublic(req, 'password-reset', {
    perIp: { limit: 10, windowSeconds: 15 * 60 },
    perKey: { key: email, limit: 3, windowSeconds: 60 * 60 },
  })
  if (throttled) return throttled

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('id, email, full_name, first_name')
    .eq('email', email)
    .maybeSingle()

  if (profile?.id && profile.email) {
    // Never build reset links from the request Host header (host-header poisoning).
    const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'https://www.synapseos.tech'
    const name =
      (profile.full_name as string | null) ??
      (profile.first_name as string | null) ??
      'there'

    const result = await sendUserPasswordReset({
      userId: profile.id as string,
      email: profile.email as string,
      name,
      appUrl,
    })

    if (!result.ok) {
      // Never surface delivery failures to the caller: a 500 only for existing
      // accounts is an account-enumeration oracle. Log for operators instead.
      console.error('[auth/password-reset/request] reset delivery failed', { error: result.error })
    }
  }

  return NextResponse.json({ ok: true })
}
