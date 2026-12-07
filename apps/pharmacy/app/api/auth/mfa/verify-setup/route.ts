import { NextRequest, NextResponse } from 'next/server'
import { guardTotpAttempt, attemptRefusal } from '@synapse/auth/attempt-limit'
import { cookies } from 'next/headers'
import { supabaseAdmin } from '@synapse/db/admin'
import { verifyTotp } from '@synapse/auth'
import {
  signPharmMfaSatisfiedToken,
  pharmMfaCookieOptions,
  PHARM_MFA_SATISFIED_COOKIE,
} from '@synapse/auth/mfa'
import { requirePharmacyApiSession } from "@/lib/api-auth"
export async function POST(req: NextRequest) {
  const auth = await requirePharmacyApiSession()
  if (!auth.ok) return auth.response
  const user = { id: auth.session.userId, email: auth.session.email }

  const body = await req.json().catch(() => ({}))
  const code = typeof body.code === 'string' ? body.code.trim() : ''

  if (!code || code.length !== 6) {
    return NextResponse.json({ error: '6-digit code required' }, { status: 400 })
  }

  const db = supabaseAdmin as any
  const { data: enrollment } = await db
    .from('mfa_enrollments')
    .select('id, secret')
    .eq('user_id', user.id)
    .eq('verified', false)
    .maybeSingle()

  if (!enrollment) {
    return NextResponse.json({ error: 'No pending enrollment found. Start setup again.' }, { status: 404 })
  }

  // Five wrong codes per user per 15 minutes, shared across instances.
  const attempt = await guardTotpAttempt(user.id, () => verifyTotp(enrollment.secret as string, code), (ok) => ok)
  if (attempt.locked) {
    const refusal = attemptRefusal(attempt.locked)
    return NextResponse.json(refusal.body, { status: refusal.status, headers: refusal.headers })
  }
  if (!attempt.result) {
    return NextResponse.json({ error: 'Incorrect code. Check your authenticator app.' }, { status: 401 })
  }

  await db
    .from('mfa_enrollments')
    .update({ verified: true, last_used_at: new Date().toISOString() })
    .eq('id', enrollment.id)

  const cookieStore = await cookies()
  const satisfiedToken = await signPharmMfaSatisfiedToken(user.id)
  cookieStore.set(PHARM_MFA_SATISFIED_COOKIE, satisfiedToken, pharmMfaCookieOptions)

  return NextResponse.json({ ok: true })
}
